import { goalOf } from "./goals.ts";
import { ownerJson, type Credentials } from "../games/api.ts";
import type { GameRecord } from "../../domain/types.ts";
import type { Evidence } from "./scan.ts";

// Keep PGN parsing and move generation off both the board thread and the bank actor.
export async function history(
  credentials: Credentials,
  progress: (n: number) => void,
  preview: (first: Evidence[]) => void = () => {},
  /** The newest rated game's rating, known before any game is read. */
  onRating: (rating: number) => void = () => {},
) {
  const games: Evidence[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  let shown = false;
  function append(row: Evidence) {
    games.push(row);
    // Loose pieces decide most games at this level, so the first lesson shown is one about them, never a rook on an open file.
    if (!shown && row.insights.some(i => goalOf(i.concept)?.id === "convert")) {
      shown = true;
      preview(games.slice());
    }
    if (games.length % 10 === 0) progress(games.length);
  }
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  const version = 20;
  const prefix = "sense:scan:v" + version + ":" + credentials.player + ":";
  try {
    // Free the space taken by older scan versions; their verdicts were not engine-checked.
    const stale = /^sense:scan:v(\d+):/;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      const v = key && stale.exec(key);
      if (v && +v[1]! < version) localStorage.removeItem(key!);
    }
  } catch {
    /* Optional cache. */
  }
  try {
    for (let offset = 0; ; offset += 100) {
      const page = await ownerJson<{ games: GameRecord[] }>(credentials, "games?limit=100&offset=" + offset);
      const pending: GameRecord[] = [];
      const rated = offset ? undefined : page.games.find(game => game.provider === "chesscom" && game.rated && game.myRating > 0);
      if (rated) onRating(rated.myRating);
      for (const game of page.games) {
        if (game.provider !== "chesscom" || seen.has(game.gameId)) continue;
        seen.add(game.gameId);
        try {
          const cached = localStorage.getItem(prefix + game.color + ":" + game.pgnHash);
          if (cached) {
            const row = JSON.parse(cached);
            if (
              Array.isArray(row.insights) &&
              row.gameId === game.gameId &&
              row.result === game.result &&
              row.rated === game.rated &&
              row.timeClass === game.timeClass
            ) {
              append(row);
              continue;
            }
          }
        } catch {
          /* Optional cache. */
        }
        pending.push(game);
      }
      if (pending.length)
        await new Promise<void>((resolve, reject) => {
          let index = 0;
          worker.onerror = reject;
          worker.onmessage = ({ data }: { data: Evidence | null | "done" }) => {
            if (data === "done") return resolve();
            const source = pending[index++]!;
            if (!data) {
              skipped++;
              return;
            }
            append(data);
            try {
              localStorage.setItem(prefix + source.color + ":" + source.pgnHash, JSON.stringify(data));
            } catch {
              /* Quota or private browsing. */
            }
          };
          worker.postMessage(pending);
        });
      if (page.games.length < 100) break;
    }
    return { games, skipped };
  } finally {
    worker.terminate();
  }
}

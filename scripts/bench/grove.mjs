import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { Repository } from "grove-store";
import { DEFAULT_POSITION } from "chess.js";
import { DEFAULT_NEMESIS_LIMITS, gameReceiptPathFor, migrateNemesisTables } from "../../src/actors/nemesis/actor.ts";
import { computeNemesisUpdate } from "../../src/actors/nemesis/update.ts";
import { parseChessComGame } from "../../src/import/chesscom.ts";

const [snapshotFile, lastArg, layout] = process.argv.slice(2);
const count = Number(lastArg ?? 1_050);
if (!["flat", "sharded"].includes(layout) || !Number.isSafeInteger(count) || count < 1) {
  throw Error("Use grove.mjs SNAPSHOT GAMES flat|sharded");
}
const snapshot = JSON.parse(await readFile(snapshotFile, "utf8"));
const allGames = Object.values(snapshot).flat().map((raw) => parseChessComGame("nonschi", raw)).filter(Boolean);
allGames.sort((a, b) => b.playedAt - a.playedAt);
if (allGames.length === 0) throw Error("No Chess.com games in snapshot");
const flat = layout === "flat";
const db = new DatabaseSync(":memory:");
const sql = {
  async execute(query, ...args) { return db.prepare(query).all(...args); },
  async transaction(run) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = await run(sql);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  },
};
const repo = new Repository(sql, { limits: DEFAULT_NEMESIS_LIMITS });
const profiles = { "weaknesses.json": null, "openings.json": null, "style.json": null, "README.md": null };
const profileVersion = "v1";
const motifs = ["fork", "pin", "hangingPiece", "skewer", "promotion", "trappedPiece", "backRankMate"];
let tip = null;
const start = Date.now();
try {
  await repo.migrate();
  await repo.init({ defaultBranch: "main" });
  await migrateNemesisTables(sql);
  for (let i = 0; i < count; i++) {
    const source = allGames[i % allGames.length];
    const gameId = i < allGames.length ? source.gameId : `chesscom:live/${i.toString().padStart(15, "7")}`;
    const { pgnHash } = source;
    const motif = motifs[i % motifs.length];
    const moment = {
      gameId, kind: "blunder", ply: 2, moveNumber: 2, tags: [motif], motif: [motif],
      patternKey: motif, fen: DEFAULT_POSITION, playedSan: "e4", bestSan: "d4",
      drop: 30, opening: source.opening, color: source.color, result: source.result,
      playedAt: source.playedAt, opponent: source.opponent,
    };
    const update = computeNemesisUpdate({
      playerId: "nonschi", gameId, profileVersion, pgnHash, momentSummaries: [moment],
      gameMeta: source, current: profiles, durableGameReceipts: !flat,
    });
    const path = gameReceiptPathFor(gameId, flat);
    const receipt = JSON.stringify({ gameId, profileVersion, pgnHash });
    const { commit } = await repo.commit({
      branch: "main", expect: tip, message: update.message,
      changes: { ...update.files, [path]: receipt },
      author: { name: "nemesis", email: "nemesis@chess-rivet.local" },
    });
    await sql.execute("INSERT INTO applied_games (gameId, profileVersion, pgnHash, commitHash) VALUES (?, ?, ?, ?)",
      gameId, profileVersion, pgnHash, commit);
    Object.assign(profiles, update.files);
    tip = commit;
    if ([1, 50, 100, 500, 1050, 2500, 5000, 10000, count].includes(i + 1)) {
      const [storage] = await sql.execute(`
        SELECT page_count * page_size AS sqliteBytes,
          (SELECT COUNT(*) FROM objects) AS objects,
          (SELECT COALESCE(SUM(length(z)), 0) FROM objects) AS objectBytes
        FROM pragma_page_count(), pragma_page_size()
      `);
      console.log(JSON.stringify({ layout, commits: i + 1, elapsedMs: Date.now() - start,
        weaknessesBytes: Buffer.byteLength(profiles["weaknesses.json"]), ...storage }));
    }
  }
  if (!(await repo.read(tip, "style.json"))) throw Error("Grove tip could not be read");
} finally {
  db.close();
}

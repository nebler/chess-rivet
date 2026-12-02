// MAIA_WEIGHTS_DIR="$HOME/.local/share/chess-rivet/maia" pnpm exec tsx test/match/play-real.ts
// Set PLAY_REAL_IMPORT_ARCHIVE to a JSON snapshot with account and games to run both matches during import.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Chess } from "chess.js";
import { createClient } from "rivetkit/client";
import { createBotSession, policyRank } from "../../src/bot/index.ts";
import type { BotInput, BotMove, Color, MatchState, MomentSummary } from "../../src/domain/types.ts";
import { createEngineService } from "../../src/engines/service.ts";
import { createChessComImporter, type ChessComRawGame } from "../../src/import/chesscom.ts";
import { createChessRegistry, type ChessRegistry } from "../../src/registry.ts";
import { createLocalRivetHarness } from "../bank/rivet-harness.ts";
import { runEmbeddedTestRegistry } from "../nemesis/runner-lifecycle.ts";

const token = "local-match-demo";
const archivePath = process.env.PLAY_REAL_IMPORT_ARCHIVE;
const archive = archivePath
  ? JSON.parse(await readFile(archivePath, "utf8")) as { account: string; games: ChessComRawGame[] }
  : undefined;
interface Turn {
  event: "reply";
  input: BotInput;
  reply: BotMove;
  ms: number;
}

if (process.env.PLAY_REAL_CHILD === "1") {
  const session = createBotSession();
  const importEngine = archive ? createEngineService() : undefined;
  const monthUrl = "https://api.chess.com/pub/player/benchmark/games/2026/12";
  const registry = createChessRegistry({
    startEngine: true, startServices: false, engineHost: "127.0.0.1",
    enginePort: Number(process.env.TEST_ENGINE_PORT), noWelcome: true,
    shutdown: { disableSignalHandlers: true, gracePeriodMs: 2_000 },
    bank: {
      nemesisAuthToken: token,
      ...(archive && importEngine && {
        engine: importEngine,
        importer: createChessComImporter({
          fetch: async (url) => String(url).endsWith("/archives")
            ? Response.json({ archives: [monthUrl] })
            : Response.json({ games: archive.games }),
        }),
      }),
    },
    match: { choose: async (input) => {
      const start = performance.now();
      const reply = await session.choose(input);
      process.send?.({ event: "reply", input, reply, ms: Math.round(performance.now() - start) } satisfies Turn);
      return reply;
    } },
  });
  await runEmbeddedTestRegistry(registry, async () => {
    await Promise.all([session.close(), importEngine?.close()]);
  });
} else {
  assert(process.env.MAIA_WEIGHTS_DIR, "Set MAIA_WEIGHTS_DIR to play against Maia");
  const harness = await createLocalRivetHarness(fileURLToPath(import.meta.url));
  let client: ReturnType<typeof createClient<ChessRegistry>>;
  let audit: ReturnType<typeof createEngineService>;
  let cleanup: Promise<void> | undefined;
  function close() {
    return cleanup ??= Promise.all([audit?.close(), client?.dispose(), harness.close()]).then(() => {});
  }
  function interrupted(code: number) {
    void close().then(() => process.exit(code), (error) => { console.error(error); process.exit(1); });
  }
  process.once("SIGINT", () => interrupted(130));
  process.once("SIGTERM", () => interrupted(143));

  async function play(ownerColor: Color, gameNumber: number) {
    const playerId = `practice-${gameNumber}`;
    const matchId = `real-game-${gameNumber}`;
    const match = client.match.getOrCreate([matchId]);
    const profile = client.nemesis.getOrCreate([playerId]);
    const archive = ownerColor === "white" ? "1. e4 c5 2. Nf3 Nc6 0-1" : "1. d4 d5 2. c4 e6 1-0";
    const opening = ownerColor === "white" ? "Sicilian Defense" : "Queen's Gambit";
    const preferred = ownerColor === "white"
      ? ["e4", "Nf3", "Bc4", "d3", "Nc3", "O-O", "Be3", "Qe2", "Rad1", "h3"]
      : ["d5", "e6", "Nf6", "Be7", "O-O", "Nc6", "h6", "b6", "Bb7", "Qd7"];

    for (const i of [1, 2]) {
      const gameId = `archive-${gameNumber}-${i}`;
      const lesson: MomentSummary = {
        momentId: gameId, gameId, ply: 15, moveNumber: 8, kind: "blunder", tags: ["blunder"],
        patternKey: "win-drop:blunder", beforeWin: 50, afterWin: 15, drop: 35, fen: new Chess().fen(),
        playedUci: "g1h3", playedSan: "Nh3", bestUci: "e2e4", bestSan: "e4",
        opening, color: ownerColor, result: "loss", playedAt: i, opponent: "archive rival",
      };
      await profile.applyGame(gameId, "demo", [lesson], {
        authToken: token, pgn: archive, color: ownerColor, opening, result: "loss", playedAt: i,
        insights: gameNumber === 2 ? [{ kind: "time-pressure", explanation: "Lost material with seconds left." }] : [],
      });
    }

    async function waitForReply(state: MatchState) {
      const deadline = Date.now() + 25_000;
      while (state.botThinking && Date.now() < deadline) {
        await delay(50);
        state = await match.get({ matchId });
      }
      assert(!state.botThinking, "Match did not persist the bot move");
      return state;
    }

    let state = await waitForReply(await match.start({ playerId, ownerColor }));
    assert(state.nemesisCommit);
    for (let turn = 0; state.status === "ongoing" && turn < 10; turn++) {
      const moves = new Chess(state.fen).moves({ verbose: true });
      const move = moves.find(({ san }) => san === preferred[turn]) ??
        moves.find(({ captured }) => captured) ?? moves.find(({ piece }) => piece !== "k") ?? moves[0]!;
      state = await waitForReply(await match.move({
        matchId, ply: state.history.length, uci: move.lan, clientMoveId: `${matchId}:${turn}`,
      }));
    }
    if (state.status === "ongoing") state = await match.resign({ matchId });
    const decisions = harness.events.filter((entry) => entry.event === "reply" &&
      (entry.input as BotInput).seed.startsWith(`${matchId}:`)) as unknown as Turn[];
    assert(decisions.length >= 2 && decisions.every(({ reply }) => reply.source === "maia"));
    console.log(JSON.stringify({
      matchId, ownerColor, result: state.result, status: state.status, targetElo: decisions[0]?.input.targetElo,
      moves: state.history.map(({ san }) => san).join(" "),
    }));
    return decisions;
  }

  async function auditTurns(decisions: Turn[]) {
    let changed = 0;
    let worstLossCp = 0;
    for (const { input, reply } of decisions) {
      const neutral = reply.candidates.slice().sort((a, b) =>
        policyRank(input.seed, b) - policyRank(input.seed, a) || a.uci.localeCompare(b.uci))[0]!;
      if (neutral.uci !== reply.uci) {
        changed++;
        console.log(JSON.stringify({ ply: Number(input.seed.split(":").at(-1)),
          neutral: new Chess(input.fen).move(neutral.uci).san, chosen: reply.san, reason: reply.reason,
          scores: reply.candidates.filter(({ uci }) => uci === neutral.uci || uci === reply.uci) }));
      }
      assert(reply.candidates.some(({ uci }) => uci === reply.uci));
      const position = { fen: "startpos", history: input.history, lane: "judge" as const };
      const best = await audit.evaluate(position);
      if (best.pv[0] !== reply.uci) {
        const played = await audit.evaluate({ ...position, searchMove: reply.uci });
        assert(best.cp <= -9_000 || played.cp > -9_000, `Missed a defense against mate before ${reply.san}`);
        if (Math.abs(best.cp) < 9_000) {
          const loss = best.cp - played.cp;
          assert(loss < 150, `100k-node audit found a ${loss} cp loss before ${reply.san}`);
          worstLossCp = Math.max(worstLossCp, loss);
        }
      }
    }
    return { changed, worstLossCp, ms: decisions.map(({ ms }) => ms) };
  }

  try {
    await harness.start({ PLAY_REAL_CHILD: "1" });
    client = createClient<ChessRegistry>({ endpoint: harness.endpoint });
    audit = createEngineService();
    let turns;
    let importProgress;
    if (archive) {
      const bank = client.mistakeBank.getOrCreate(["benchmark-import"]);
      await bank.configure({ account: archive.account, autoReview: true, nextPollAt: Date.now() + 60_000 });
      await bank.pollArchives({ force: true });
      const before = await bank.getImportProgress();
      assert(before.gamesFound > 0 && before.gamesReviewed + before.gamesFailed < before.gamesFound);
      turns = await Promise.all([play("white", 1), play("black", 2)]);
      importProgress = { ...await bank.getImportProgress(), evaluations: (await bank.getStorageStats()).evaluations };
      assert(importProgress.gamesReviewed + importProgress.gamesFailed < importProgress.gamesFound,
        "Import finished before both matches ended");
      assert(importProgress.evaluations > 0, "Import did not evaluate any positions during the run");
    } else {
      turns = [await play("white", 1), await play("black", 2)];
    }
    const games = [await auditTurns(turns[0]!), await auditTurns(turns[1]!)];
    const ms = games.flatMap((game) => game.ms).sort((a, b) => a - b);
    console.log(JSON.stringify({ measured: ms.length, changed: games.map((game) => game.changed),
      worstLossCp: games.map((game) => game.worstLossCp), medianMs: (ms[Math.floor((ms.length - 1) / 2)]! + ms[Math.floor(ms.length / 2)]!) / 2,
      p95Ms: ms[Math.ceil(0.95 * ms.length) - 1], rangeMs: [ms[0], ms.at(-1)], importProgress }));
  } finally {
    await close();
  }
}

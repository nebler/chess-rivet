import { Chess } from "chess.js";
import type { Client } from "rivetkit";
import { join } from "node:path";
import { DrillStore } from "../../src/actors/bank/drills.ts";
import { moveUci, type DrillPosition, type Judgment, type Submission } from "../../src/drill/judge.ts";
import type { MatchState } from "../../src/domain/types.ts";
import { getImportProgress } from "../../src/progress/import.ts";
import { getPlayerProgress } from "../../src/progress/query.ts";
import type { ChessRegistry } from "../../src/registry.ts";
import type { ImportProgress } from "../../src/web/games/api.ts";
import { asStep, profile, seed } from "./seed.ts";

export const profiles = { rapid30: 30, rapid1000: 1_000 } as const;
export const importProfiles = {
  "import-not-started": "not_started",
  "import-discovering": "discovering",
  "import-index-error": "index_error",
  "import-empty": "empty",
} as const satisfies Record<string, ImportProgress["discoveryStatus"]>;

export async function makeFixtureClient(directory: string) {
  const close: Array<() => Promise<void>> = [];
  const fixtures = new Map<string, Awaited<ReturnType<typeof seed>>>();
  try {
    for (const [player, count] of Object.entries(profiles)) {
      const fixture = await seed(join(directory, `${player}.sqlite`), player, count);
      close.push(() => fixture.sql.close());
      fixtures.set(player, fixture);
    }
    const empty = await seed(join(directory, "empty.sqlite"), "new-player", 0);
    close.push(() => empty.sql.close());
    const matchStates = new Map<string, MatchState>();
    const retryAt = Date.now() + 5 * 60_000;
    const forPlayer = (player: string) => fixtures.get(player) ?? empty;
    const bank = ([player]: string[]) => {
      const playerId = player!;
      const { bank, sql } = forPlayer(playerId);
      const drills = new DrillStore(sql);
      const progress = (starting: boolean): Promise<ImportProgress> => {
        const status = fixtures.has(playerId) ? "complete"
          : importProfiles[playerId as keyof typeof importProfiles] ?? "not_started";
        return getImportProgress(sql, {
          playerId, profileId: profile.profileId,
          archivesFound: status === "complete" ? 3 : status === "empty" ? 0 : null,
          discoveryStarted: starting || status !== "not_started",
          indexFailure: status === "index_error" ? { message: "Chess.com returned HTTP 503.", retryAt } : null,
          backfillPending: status === "discovering" || starting && status !== "empty",
          autoReview: false,
        });
      };
      return {
        startImport: () => progress(true),
        getImportProgress: () => progress(false),
        getStatus: async () => ({ playerId, config: await bank.getConfig(), counts: await bank.getCounts() }),
        listGames: async (options?: Parameters<typeof bank.listGames>[0]) => {
          const games = await bank.listGames(options);
          return { playerId, count: games.length, games };
        },
        getProgress: async (options?: { games?: number; weeks?: number }) =>
          getPlayerProgress(sql, { playerId, profileId: profile.profileId, games: options?.games ?? 30,
            weeks: options?.weeks ?? 12, now: Date.now() }),
        getReview: async ({ gameId, profileId }: { gameId: string; profileId?: string }) => {
          const game = await bank.getGame(gameId);
          if (!game) return null;
          const review = await bank.getReviewForGame(gameId, profileId);
          const moments = review ? await bank.getMomentsForReview(gameId, review.pgnHash, review.profileId) : [];
          const insights = review ? await bank.getReviewInsights(gameId, review.pgnHash, review.profileId) : [];
          return { game, review, moments, insights, evaluationCount: 0, timeline: await bank.listTimeline({ gameId }) };
        },
        getTimeline: (options?: Parameters<typeof bank.listTimeline>[0]) => bank.listTimeline(options),
        nextDrill: (input?: { momentId?: string }) => input?.momentId
          ? drills.forMoment(Date.now(), profile.profileId, input.momentId)
          : drills.next(Date.now(), profile.profileId),
        submitAttempt: (input: Parameters<typeof drills.submit>[0]) =>
          drills.submit(input, Date.now, async (position) => {
            if ("defer" in input) throw new Error("Deferral must skip judging");
            return fixtureVerdict(position, input);
          }),
      };
    };
    const nemesis = ([player]: string[]) => {
      const { history } = forPlayer(player!);
      return {
        log: async (limit: number) => history.slice(0, limit),
        readFile: async (path: keyof typeof history[number]["files"], oid: string) =>
          history.find((row) => row.oid === oid)?.files[path] ?? null,
        diff: async (parent: string, oid: string) => {
          const before = history.find((row) => row.oid === parent)?.files;
          const after = history.find((row) => row.oid === oid)?.files;
          return Object.keys(after ?? {}).flatMap((key) => {
            const path = key as keyof NonNullable<typeof after>;
            return before?.[path] === after?.[path] ? [] : [{ path, status: before?.[path] ? "modified" : "added" }];
          });
        },
      };
    };
    const match = ([matchId]: string[]) => ({
      start: async ({ playerId, ownerColor, initialFen }: {
        playerId: string; ownerColor: "white" | "black" | "random"; initialFen?: string;
      }) => {
        const board = new Chess(initialFen);
        const color = ownerColor === "random" ? "white" : ownerColor;
        const state: MatchState = {
          matchId: matchId!, playerId, ownerColor: color, fen: board.fen(), history: [],
          status: "ongoing", botThinking: false, nemesisCommit: forPlayer(playerId).history[0]?.oid ?? null,
        };
        matchStates.set(matchId!, state);
        return state;
      },
      get: async () => matchStates.get(matchId!),
      // The HTTP router sends the initial state immediately. Local fixtures do
      // not run an opponent, so they have no actor events to forward.
      connect: () => ({ on() {}, onOpen() {}, onClose() {}, onError() {}, async dispose() {} }),
    });
    const client = {
      mistakeBank: { get: bank, getOrCreate: bank },
      nemesis: { get: nemesis },
      match: { get: match, getOrCreate: match },
    } as unknown as Client<ChessRegistry>;
    return { client, close: async () => { await Promise.all(close.map((dispose) => dispose())); } };
  } catch (error) {
    await Promise.all(close.map((dispose) => dispose()));
    throw error;
  }
}

function fixtureVerdict(position: DrillPosition, input: Submission): Judgment {
  const { fen, pgn, ply, evidence } = position;
  const source = new Chess();
  source.loadPgn(pgn);
  try {
    const candidate = asStep(moveUci(new Chess(fen), input.move));
    const threat = evidence.threat?.square ?? null;
    const movePassed = evidence.bestLine[0]?.uci === candidate.uci;
    const original = source.history({ verbose: true })[ply];
    const continuation = new Chess(original?.after ?? fen);
    const punishLine = original
      ? [asStep(original), ...evidence.punishLine.map((step) => asStep(moveUci(continuation, step.uci)))]
      : [];
    return { status: "graded", movePassed, squarePassed: threat ? threat === input.square : null,
      threatenedSquare: threat, drop: movePassed ? 0 : 25, candidateLine: [candidate],
      bestLine: evidence.bestLine, punishLine, explanation: evidence.explanation ?? [] };
  } catch {
    return { status: "illegal" } as const;
  }
}

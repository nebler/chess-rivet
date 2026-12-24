import { Chess, type Move } from "chess.js";
import { CONFIRM_NODES, passPosition, winPercentOfCp } from "../domain/threats.ts";
import type { EngineEvalRequest, EngineService } from "../domain/types.ts";
import { continuation } from "./continuation.ts";
import { judgeMove, type DrillPosition } from "./judge.ts";

/** Four in five answers are among these. The next twelve cost ten more seconds of computing for one in eight. */
const MAX_MOVES = 12;
/** More boards than this for each worker, and no board gets far before its answer. */
const BOARDS_PER_WORKER = 2;
const RANK_NODES = 60_000;

type Search = (request: EngineEvalRequest) => ReturnType<EngineService["evaluate"]>;
type Step = () => Promise<unknown>;
interface Job { readonly player: string; readonly id: string; readonly steps: AsyncGenerator<Step>; done: number }

/** Moves worth checking first: strong ones, then captures, checks and pieces under attack.
 * Of the moves played in the owner's own games, 75% rank in the first eight. */
async function likelyMoves(search: Search, fen: string): Promise<string[]> {
  const board = new Chess(fen);
  const moves = board.moves({ verbose: true });
  const ranked = await search({ fen, lane: "judge", requestKey: "ahead", multiPv: Math.min(256, moves.length), searchNodes: RANK_NODES, deadlineMs: 30_000 });
  const win = new Map(ranked.variations?.map(line => [line.pv[0], winPercentOfCp(line.cp)]));
  const threatened = new Set(passPosition(board)?.moves({ verbose: true }).flatMap(m => m.captured ? [m.to] : []));
  const appeal = (m: Move) => (win.get(m.lan) ?? 0) + (m.promotion && m.promotion !== "q" ? -60 : 0) +
    12 * (Number(Boolean(m.captured)) + Number(/[+#]/.test(m.san)) + Number(m.promotion === "q")) + 6 * Number(threatened.has(m.from));
  return moves.map(m => ({ move: m.lan, value: appeal(m) })).sort((a, b) => b.value - a.value).map(m => m.move);
}

/** Judge the likely answers with the judge's own searches. Nothing is graded here: the results
 * only wait in the engine's cache, where a real attempt asks for exactly the same searches. */
async function* answers(engine: EngineService, position: DrillPosition): AsyncGenerator<Step> {
  const { evidence, kind, fen } = position;
  if (kind === "thrown-win" && evidence.conversion?.source === "tablebase") return;
  const moves = await likelyMoves(engine.evaluate, fen);
  const end = evidence.bestLine.at(-1);
  for (const [i, move] of moves.slice(0, MAX_MOVES).entries()) {
    yield () => judgeMove(position, { assignmentId: "ahead", attemptId: "ahead", move, square: evidence.threat?.square ?? null }, engine);
    // The saved move needs no search, but the line after it does.
    if (i === 1 && end) yield () => continuation(engine, end.fen);
  }
}

/** Uses the player's thinking time, and only processors nobody else needs. All players share it:
 * each has one board on screen, and boards take turns. When it is busy, a new board goes without. */
export class SearchAhead {
  readonly #engine: EngineService | undefined;
  readonly #boards: number;
  readonly #jobs: Job[] = [];
  readonly #waiting: (() => void)[] = [];
  #free: number;
  #idle: number;

  constructor(engine: EngineService | undefined) {
    this.#engine = engine?.evaluateAhead && engine;
    this.#free = this.#idle = Math.max(1, engine?.aheadConcurrency ?? 1);
    this.#boards = BOARDS_PER_WORKER * this.#idle;
  }

  /** Only as many searches as there are workers. A real answer can then join any search that has
   * been asked for, because it is running and not waiting behind another one. */
  #spare(engine: EngineService, wanted: () => boolean): EngineService {
    return {
      ...(engine.defaultProfileFingerprint !== undefined && { defaultProfileFingerprint: engine.defaultProfileFingerprint }),
      evaluate: async (request) => {
        if (this.#free) this.#free--;
        else await new Promise<void>(resolve => this.#waiting.push(resolve));
        try {
          while (wanted() && engine.hasRoom?.() === false) await new Promise(resolve => setTimeout(resolve, 100));
          if (!wanted()) throw new Error("The player already answered");
          return await engine.evaluateAhead!(request);
        } finally {
          const next = this.#waiting.shift();
          if (next) next();
          else this.#free++;
        }
      },
    };
  }

  add(player: string, id: string, position: DrillPosition) {
    if (!this.#engine || this.#jobs.some(job => job.id === id)) return;
    // The player moved on without answering.
    const left = this.#jobs.find(job => job.player === player);
    if (left) this.drop(left.id);
    if (this.#jobs.length >= this.#boards) return;
    const spare = this.#spare(this.#engine, () => this.#jobs.includes(job));
    const job: Job = { player, id, done: 0, steps: answers(spare, position) };
    this.#jobs.push(job);
    while (this.#idle) void this.#run();
  }

  /** The player answered, so the other moves no longer matter. Only a search under way still ends. */
  drop(id: string) {
    const index = this.#jobs.findIndex(job => job.id === id);
    if (index >= 0) this.#jobs.splice(index, 1);
  }

  /** The move was good. Look up how the line goes on while the board plays it. */
  follow(line: ReadonlyArray<{ readonly fen: string }>) {
    const engine = this.#engine, end = line.at(-1);
    // The board asks for it itself in a moment, so it is not worth waiting for a processor.
    if (engine && end) void continuation(this.#spare(engine, () => engine.hasRoom?.() !== false), end.fen).catch(() => undefined);
  }

  async #run() {
    this.#idle--;
    // Starting the engine's processes blocks this thread for some 30 ms. The board goes out first.
    await new Promise(resolve => setTimeout(resolve, 50));
    try {
      while (this.#jobs.length) {
        const job = this.#jobs.reduce((least, next) => next.done < least.done ? next : least);
        job.done++;
        const step = await job.steps.next().catch(() => null);
        // A failed search ends the head start for this board.
        const done = !step || step.done || !await step.value().then(() => true, () => false);
        if (done) this.drop(job.id);
      }
    } finally {
      this.#idle++;
    }
  }
}

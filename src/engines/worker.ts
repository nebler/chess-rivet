import { type ChildProcessByStdio, spawn } from "node:child_process";
import { createInterface, type Interface as ReadlineInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { PositionEvaluation } from "../domain/types.ts";
import {
  EngineClosedError,
  EngineCrashError,
  EngineProtocolError,
  EngineTimeoutError,
} from "./errors.ts";
import { type EngineProfile, computeProfileHash } from "./profile.ts";

export interface EngineEvaluation extends PositionEvaluation {
  /** Centipawns from the side to move; mates mapped to +-10000 -/+ distance. */
  readonly cp: number;
  readonly mate: boolean;
  /** Signed mate distance from side-to-move POV (+N mates in N, -N mated in N, 0 checkmated). */
  readonly mateIn: number | null;
  readonly pv: ReadonlyArray<string>;
  readonly nodes: number;
  readonly depth: number;
  readonly profileHash: string;
}

export interface WorkerEvalRequest {
  readonly fen: string;
  readonly history?: ReadonlyArray<string> | undefined;
  readonly profile: EngineProfile;
  readonly deadlineAt: number;
}

export interface UciWorkerOptions {
  readonly binaryPath: string;
  readonly args?: ReadonlyArray<string> | undefined;
  readonly handshakeTimeoutMs?: number | undefined;
  readonly maxCrashRetries?: number | undefined;
}

type WaiterEvent =
  | { readonly kind: "line"; readonly line: string }
  | {
      readonly kind: "exit";
      readonly code: number | null;
      readonly signal: NodeJS.Signals | null;
    };

const CONTROL_CHARS = /[\r\n\0]/;
const SCORE_RE = /\bscore (cp|mate) (-?\d+)\b/;
const DEPTH_RE = /\bdepth (\d+)\b/;
const NODES_RE = /\bnodes (\d+)\b/;

function validateUciToken(label: string, value: string): void {
  if (value.trim().length === 0 || CONTROL_CHARS.test(value)) {
    throw new EngineProtocolError(`Invalid UCI ${label}: ${JSON.stringify(value)}`);
  }
}

function buildPositionCommand(
  fen: string,
  history?: ReadonlyArray<string>,
): string {
  validateUciToken("fen", fen);
  const trimmedFen = fen.trim();
  const base =
    trimmedFen === "startpos" ? "position startpos" : `position fen ${trimmedFen}`;

  if (!history || history.length === 0) return base;

  const moves: string[] = [];
  for (const move of history) {
    validateUciToken("history move", move);
    moves.push(move.trim());
  }
  return `${base} moves ${moves.join(" ")}`;
}

function buildGoCommand(profile: EngineProfile): string {
  const parts = ["go"];
  if (profile.depth !== undefined) {
    if (!Number.isInteger(profile.depth) || profile.depth < 0) {
      throw new EngineProtocolError(`Invalid depth: ${profile.depth}`);
    }
    parts.push("depth", String(profile.depth));
  }
  if (profile.nodes !== undefined) {
    if (!Number.isInteger(profile.nodes) || profile.nodes <= 0) {
      throw new EngineProtocolError(`Invalid nodes budget: ${profile.nodes}`);
    }
    parts.push("nodes", String(profile.nodes));
  }
  if (parts.length === 1) {
    parts.push("nodes", "100000");
  }
  return parts.join(" ");
}

function optionKeyOf(profile: EngineProfile): string {
  return `${profile.threads}:${profile.hashMb}:${profile.multiPv}`;
}

export class UciWorker {
  readonly #binaryPath: string;
  readonly #args: ReadonlyArray<string>;
  readonly #handshakeTimeoutMs: number;
  readonly #maxCrashRetries: number;

  #proc: ChildProcessByStdio<Writable, Readable, Readable> | null = null;
  #rl: ReadlineInterface | null = null;
  #waiter: ((event: WaiterEvent) => void) | null = null;
  #configuredKey: string | null = null;
  #stderrTail = "";
  #engineIdName: string | null = null;
  #restarts = 0;
  #closed = false;

  constructor(options: UciWorkerOptions) {
    this.#binaryPath = options.binaryPath;
    this.#args = options.args ?? [];
    this.#handshakeTimeoutMs = options.handshakeTimeoutMs ?? 10_000;
    this.#maxCrashRetries = options.maxCrashRetries ?? 1;
  }

  get pid(): number | null {
    return this.#proc?.pid ?? null;
  }

  get engineIdName(): string | null {
    return this.#engineIdName;
  }

  get restarts(): number {
    return this.#restarts;
  }

  #send(cmd: string): void {
    if (!this.#proc || this.#proc.killed || !this.#proc.stdin.writable) {
      throw new EngineCrashError(null, null, "stdin is not writable");
    }
    this.#proc.stdin.write(`${cmd}\n`);
  }

  #discardProcess(): void {
    const proc = this.#proc;
    const rl = this.#rl;
    this.#proc = null;
    this.#rl = null;
    this.#configuredKey = null;
    this.#waiter = null;

    rl?.close();
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // Process already exited.
      }
    }
  }

  #waitUntil(
    pred: (line: string) => boolean,
    deadlineAt: number,
    onLine?: (line: string) => void,
  ): Promise<string> {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      this.#discardProcess();
      return Promise.reject(new EngineTimeoutError());
    }

    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.#waiter === handler) this.#waiter = null;
        this.#discardProcess();
        reject(new EngineTimeoutError());
      }, remainingMs);

      const handler = (event: WaiterEvent) => {
        if (event.kind === "exit") {
          clearTimeout(timer);
          if (this.#waiter === handler) this.#waiter = null;
          reject(new EngineCrashError(event.code, event.signal, this.#stderrTail));
          return;
        }
        onLine?.(event.line);
        if (pred(event.line)) {
          clearTimeout(timer);
          if (this.#waiter === handler) this.#waiter = null;
          resolve(event.line);
        }
      };

      this.#waiter = handler;
    });
  }

  async #spawnAndHandshake(
    profile: EngineProfile,
    deadlineAt: number,
  ): Promise<void> {
    if (this.#closed) throw new EngineClosedError();

    this.#stderrTail = "";
    const p = spawn(this.#binaryPath, [...this.#args], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.#proc = p;
    this.#configuredKey = null;

    p.stdin.on("error", () => {});
    p.stderr.on("data", (chunk: Buffer) => {
      this.#stderrTail = (this.#stderrTail + chunk.toString("utf8")).slice(-2048);
    });

    const rl = createInterface({ input: p.stdout });
    this.#rl = rl;
    rl.on("line", (line) => {
      if (this.#proc !== p) return;
      this.#waiter?.({ kind: "line", line });
    });

    const onTermination = (
      code: number | null,
      signal: NodeJS.Signals | null,
    ) => {
      rl.close();
      if (this.#proc !== p) return;
      this.#proc = null;
      this.#rl = null;
      this.#configuredKey = null;
      this.#waiter?.({ kind: "exit", code, signal });
    };

    p.once("error", (err) => {
      this.#stderrTail = (this.#stderrTail + `\n${err.message}`).slice(-2048);
      onTermination(null, null);
    });
    p.once("exit", (code, signal) => {
      onTermination(code, signal);
    });

    const handshakeDeadline = Math.min(
      deadlineAt,
      Date.now() + this.#handshakeTimeoutMs,
    );

    this.#send("uci");
    await this.#waitUntil(
      (line) => line === "uciok",
      handshakeDeadline,
      (line) => {
        if (line.startsWith("id name ")) {
          this.#engineIdName = line.slice("id name ".length).trim();
        }
      },
    );

    await this.#configureOptions(profile, handshakeDeadline);
  }

  async #configureOptions(
    profile: EngineProfile,
    deadlineAt: number,
  ): Promise<void> {
    const key = optionKeyOf(profile);
    if (this.#configuredKey === key) return;

    this.#send(`setoption name Threads value ${profile.threads}`);
    this.#send(`setoption name Hash value ${profile.hashMb}`);
    if (profile.multiPv !== 1) {
      this.#send(`setoption name MultiPV value ${profile.multiPv}`);
    }
    this.#send("isready");
    await this.#waitUntil((line) => line === "readyok", deadlineAt);
    this.#configuredKey = key;
  }

  async #runOnce(req: WorkerEvalRequest): Promise<EngineEvaluation> {
    if (this.#closed) throw new EngineClosedError();
    if (Date.now() >= req.deadlineAt) throw new EngineTimeoutError();

    const posCmd = buildPositionCommand(req.fen, req.history);
    const goCmd = buildGoCommand(req.profile);
    const profileHash = computeProfileHash(req.profile);

    if (this.#proc === null) {
      await this.#spawnAndHandshake(req.profile, req.deadlineAt);
    } else {
      await this.#configureOptions(req.profile, req.deadlineAt);
    }

    if (req.profile.resetHashPerEval) {
      this.#send("ucinewgame");
      this.#send("isready");
      await this.#waitUntil((line) => line === "readyok", req.deadlineAt);
    }

    let cp = 0;
    let mate = false;
    let mateIn: number | null = null;
    let pv: string[] = [];
    let nodes = 0;
    let depth = 0;
    let hasPvScore = false;

    this.#send(posCmd);
    this.#send(goCmd);

    const bestmoveLine = await this.#waitUntil(
      (line) => line.startsWith("bestmove"),
      req.deadlineAt,
      (line) => {
        if (!line.startsWith("info ")) return;

        const depthMatch = DEPTH_RE.exec(line);
        const lineDepth = depthMatch ? Number(depthMatch[1]) : undefined;
        const nodesMatch = NODES_RE.exec(line);
        const lineNodes = nodesMatch ? Number(nodesMatch[1]) : undefined;

        if (lineNodes !== undefined) nodes = Math.max(nodes, lineNodes);
        if (lineDepth !== undefined) depth = Math.max(depth, lineDepth);

        if (line.includes("upperbound") || line.includes("lowerbound")) return;

        const scoreMatch = SCORE_RE.exec(line);
        if (!scoreMatch) return;

        const pvIdx = line.indexOf(" pv ");
        const linePv =
          pvIdx >= 0
            ? line
                .slice(pvIdx + 4)
                .trim()
                .split(/\s+/)
                .filter((token) => token.length > 0)
            : [];

        if (linePv.length === 0 && hasPvScore) return;

        const kind = scoreMatch[1];
        const raw = Number(scoreMatch[2]);
        if (kind === "mate") {
          mate = true;
          mateIn = raw;
          cp = raw > 0 ? 10000 - raw : raw < 0 ? -10000 - raw : -10000;
        } else {
          mate = false;
          mateIn = null;
          cp = raw;
        }

        if (linePv.length > 0) {
          pv = linePv;
          hasPvScore = true;
        }
        if (lineDepth !== undefined) depth = lineDepth;
        if (lineNodes !== undefined) nodes = lineNodes;
      },
    );

    const bestmoveToken = bestmoveLine.trim().split(/\s+/)[1];
    if (pv.length === 0 && bestmoveToken && bestmoveToken !== "(none)") {
      pv = [bestmoveToken];
    }

    return {
      cp,
      mate,
      mateIn,
      pv,
      nodes,
      depth,
      profileHash,
    };
  }

  async evaluate(req: WorkerEvalRequest): Promise<EngineEvaluation> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#runOnce(req);
      } catch (error) {
        if (this.#closed) throw new EngineClosedError();
        if (
          error instanceof EngineCrashError &&
          attempt < this.#maxCrashRetries &&
          Date.now() < req.deadlineAt
        ) {
          this.#restarts += 1;
          this.#discardProcess();
          continue;
        }
        throw error;
      }
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    const proc = this.#proc;
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      try {
        proc.stdin.write("quit\n");
      } catch {
        // Ignore write errors during shutdown.
      }
    }
    this.#discardProcess();
  }
}

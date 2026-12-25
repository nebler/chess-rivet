import { type ChildProcessByStdio, spawn } from "node:child_process";
import { createInterface, type Interface as ReadlineInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { PositionEvaluation } from "../domain/types.ts";
import {
  EngineClosedError,
  EngineCrashError,
  EngineProtocolError,
  EngineProvenanceError,
  EngineTimeoutError,
} from "./errors.ts";
import { trackEngineProcess } from "./processes.ts";
import {
  type EngineProfile,
  type EngineProvenance,
  assertProfileFingerprintMatch,
  computeProfileFingerprint,
  computeProfileHash,
  resolvePinnedBinaryPath,
} from "./profile.ts";

export interface EngineVariation {
  readonly cp: number;
  /** Signed mate distance from the side to move. */
  readonly mate?: number;
  readonly pv: ReadonlyArray<string>;
}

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
  readonly profileFingerprint: string;
  readonly provenance: EngineProvenance;
  readonly variations?: ReadonlyArray<EngineVariation>;
}

export interface WorkerEvalRequest {
  readonly fen: string;
  readonly history?: ReadonlyArray<string> | undefined;
  readonly searchMove?: string | undefined;
  readonly searchMoves?: ReadonlyArray<string> | undefined;
  readonly searchNodes?: number | undefined;
  readonly profile: EngineProfile;
  readonly deadlineAt: number;
  readonly expectedProfileFingerprint?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Goes before everything that waits without this. */
  readonly first?: boolean | undefined;
}

export interface UciWorkerOptions {
  readonly binaryPath: string;
  readonly args?: ReadonlyArray<string> | undefined;
  readonly handshakeTimeoutMs?: number | undefined;
  readonly maxCrashRetries?: number | undefined;
  /** Verify UCI `id name` and NNUE `EvalFile` against profile on handshake (default: true). */
  readonly verifyProvenance?: boolean | undefined;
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
const MULTIPV_RE = /\bmultipv (\d+)\b/;
const ROOT_MOVE_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const DEPTH_RE = /\bdepth (\d+)\b/;
const NODES_RE = /\bnodes (\d+)\b/;
const EVAL_FILE_OPT_RE = /^option name EvalFile type string default (.+)$/;
const EVAL_FILE_SMALL_OPT_RE = /^option name EvalFileSmall type string default (.+)$/;
const NNUE_RUNTIME_RE = /^info string NNUE evaluation using ([^\s(]+)/;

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

export class UciWorker {
  readonly #binaryPath: string;
  readonly #args: ReadonlyArray<string>;
  readonly #handshakeTimeoutMs: number;
  readonly #maxCrashRetries: number;
  readonly #verifyProvenance: boolean;

  #proc: ChildProcessByStdio<Writable, Readable, Readable> | null = null;
  #rl: ReadlineInterface | null = null;
  #waiter: ((event: WaiterEvent) => void) | null = null;
  #configuredProfile: EngineProfile | null = null;
  #stderrTail = "";
  #engineIdName: string | null = null;
  #evalFile: string | null = null;
  #evalFileSmall: string | null = null;
  #restarts = 0;
  #closed = false;

  constructor(options: UciWorkerOptions) {
    this.#binaryPath = options.binaryPath;
    this.#args = options.args ?? [];
    this.#handshakeTimeoutMs = options.handshakeTimeoutMs ?? 10_000;
    this.#maxCrashRetries = options.maxCrashRetries ?? 1;
    this.#verifyProvenance = options.verifyProvenance ?? true;
  }

  get pid(): number | null {
    return this.#proc?.pid ?? null;
  }

  get engineIdName(): string | null {
    return this.#engineIdName;
  }

  get evalFile(): string | null {
    return this.#evalFile;
  }

  get provenance(): EngineProvenance | null {
    if (this.#engineIdName === null) return null;
    return {
      binaryPath: this.#binaryPath,
      engineName: this.#engineIdName,
      evalFile: this.#evalFile,
      ...(this.#evalFileSmall !== null ? { evalFileSmall: this.#evalFileSmall } : {}),
    };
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
    this.#configuredProfile = null;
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
    signal?: AbortSignal,
  ): Promise<string> {
    if (signal?.aborted) {
      this.#discardProcess();
      return Promise.reject(new EngineTimeoutError("Engine evaluation aborted"));
    }

    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      this.#discardProcess();
      return Promise.reject(new EngineTimeoutError());
    }

    return new Promise<string>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (this.#waiter === handler) this.#waiter = null;
      };

      const onAbort = () => {
        cleanup();
        this.#discardProcess();
        reject(new EngineTimeoutError("Engine evaluation aborted"));
      };

      const timer = setTimeout(() => {
        cleanup();
        this.#discardProcess();
        reject(new EngineTimeoutError());
      }, remainingMs);

      signal?.addEventListener("abort", onAbort, { once: true });

      const handler = (event: WaiterEvent) => {
        if (event.kind === "exit") {
          cleanup();
          reject(new EngineCrashError(event.code, event.signal, this.#stderrTail));
          return;
        }
        onLine?.(event.line);
        if (pred(event.line)) {
          cleanup();
          resolve(event.line);
        }
      };

      this.#waiter = handler;
    });
  }

  #verifyProfileProvenance(profile: EngineProfile): EngineProvenance {
    if (profile.binaryPath !== undefined) {
      const expectedPath = resolvePinnedBinaryPath(profile.binaryPath);
      if (expectedPath !== this.#binaryPath) {
        this.#discardProcess();
        throw new EngineProvenanceError(
          `Engine binary mismatch: profile pins ${expectedPath}, worker runs ${this.#binaryPath}`,
        );
      }
    }

    const observedName = this.#engineIdName;
    if (this.#verifyProvenance) {
      if (!observedName || observedName !== profile.engineName) {
        this.#discardProcess();
        throw new EngineProvenanceError(
          `Engine id mismatch: expected "${profile.engineName}", got "${observedName ?? "<missing>"}" (binary ${this.#binaryPath})`,
        );
      }
      if (profile.evalFile !== undefined && this.#evalFile !== profile.evalFile) {
        this.#discardProcess();
        throw new EngineProvenanceError(
          `Engine NNUE EvalFile mismatch: expected "${profile.evalFile}", got "${this.#evalFile ?? "<missing>"}" (binary ${this.#binaryPath})`,
        );
      }
      if (
        profile.evalFileSmall !== undefined &&
        this.#evalFileSmall !== profile.evalFileSmall
      ) {
        this.#discardProcess();
        throw new EngineProvenanceError(
          `Engine NNUE EvalFileSmall mismatch: expected "${profile.evalFileSmall}", got "${this.#evalFileSmall ?? "<missing>"}" (binary ${this.#binaryPath})`,
        );
      }
    }

    return {
      binaryPath: this.#binaryPath,
      engineName: observedName ?? profile.engineName,
      evalFile: this.#evalFile,
      ...(this.#evalFileSmall !== null ? { evalFileSmall: this.#evalFileSmall } : {}),
    };
  }

  async #spawnAndHandshake(
    profile: EngineProfile,
    deadlineAt: number,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.#closed) throw new EngineClosedError();

    this.#stderrTail = "";
    this.#engineIdName = null;
    this.#evalFile = null;
    this.#evalFileSmall = null;

    const p = spawn(this.#binaryPath, [...this.#args], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    trackEngineProcess(p);
    this.#proc = p;
    this.#configuredProfile = null;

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
      signalCode: NodeJS.Signals | null,
    ) => {
      rl.close();
      if (this.#proc !== p) return;
      this.#proc = null;
      this.#rl = null;
      this.#configuredProfile = null;
      this.#waiter?.({ kind: "exit", code, signal: signalCode });
    };

    p.once("error", (err) => {
      this.#stderrTail = (this.#stderrTail + `\n${err.message}`).slice(-2048);
      onTermination(null, null);
    });
    p.once("exit", (code, signalCode) => {
      onTermination(code, signalCode);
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
          return;
        }
        const evalMatch = EVAL_FILE_OPT_RE.exec(line);
        if (evalMatch?.[1]) {
          this.#evalFile = evalMatch[1].trim();
          return;
        }
        const evalSmallMatch = EVAL_FILE_SMALL_OPT_RE.exec(line);
        if (evalSmallMatch?.[1]) {
          this.#evalFileSmall = evalSmallMatch[1].trim();
        }
      },
      signal,
    );

    this.#verifyProfileProvenance(profile);
    await this.#configureOptions(profile, handshakeDeadline, signal);
  }

  async #configureOptions(
    profile: EngineProfile,
    deadlineAt: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const previous = this.#configuredProfile;
    if (previous?.threads === profile.threads && previous.hashMb === profile.hashMb &&
      previous.multiPv === profile.multiPv) return;

    if (previous?.threads !== profile.threads) this.#send(`setoption name Threads value ${profile.threads}`);
    if (previous?.hashMb !== profile.hashMb) this.#send(`setoption name Hash value ${profile.hashMb}`);
    if (previous?.multiPv !== profile.multiPv) this.#send(`setoption name MultiPV value ${profile.multiPv}`);
    this.#send("isready");
    await this.#waitUntil((line) => line === "readyok", deadlineAt, undefined, signal);
    this.#configuredProfile = profile;
  }

  async probeProvenance(
    profile: EngineProfile,
    deadlineAt: number,
  ): Promise<EngineProvenance> {
    if (this.#closed) throw new EngineClosedError();
    if (this.#proc === null) {
      await this.#spawnAndHandshake(profile, deadlineAt);
    }
    return this.#verifyProfileProvenance(profile);
  }

  async #runOnce(req: WorkerEvalRequest): Promise<EngineEvaluation> {
    if (this.#closed) throw new EngineClosedError();
    if (req.signal?.aborted) throw new EngineTimeoutError("Engine evaluation aborted");
    if (Date.now() >= req.deadlineAt) throw new EngineTimeoutError();

    const posCmd = buildPositionCommand(req.fen, req.history);
    if (req.searchMove !== undefined && req.searchMoves !== undefined) {
      throw new EngineProtocolError("Specify either searchMove or searchMoves");
    }
    const rootMoves = req.searchMoves ?? (req.searchMove === undefined ? undefined : [req.searchMove]);
    if (rootMoves && (rootMoves.length === 0 || rootMoves.length > 256 || !rootMoves.every((move) => ROOT_MOVE_RE.test(move)))) {
      throw new EngineProtocolError("Invalid UCI root moves");
    }
    if (!Number.isInteger(req.profile.multiPv) || req.profile.multiPv < 1 || req.profile.multiPv > 256) {
      throw new EngineProtocolError(`Invalid MultiPV: ${req.profile.multiPv}`);
    }
    const searchProfile = req.searchNodes === undefined ? req.profile
      : { ...req.profile, depth: undefined, nodes: req.searchNodes };
    const goCmd = buildGoCommand(searchProfile) +
      (rootMoves === undefined ? "" : ` searchmoves ${rootMoves.join(" ")}`);
    const profileHash = computeProfileHash(req.profile);

    if (this.#proc === null) {
      await this.#spawnAndHandshake(req.profile, req.deadlineAt, req.signal);
    } else {
      await this.#configureOptions(req.profile, req.deadlineAt, req.signal);
    }

    const provenance = this.#verifyProfileProvenance(req.profile);
    const profileFingerprint = computeProfileFingerprint(req.profile, provenance);
    if (req.expectedProfileFingerprint !== undefined) {
      assertProfileFingerprintMatch(
        req.expectedProfileFingerprint,
        profileFingerprint,
        "engine evaluation",
      );
    }

    if (req.profile.resetHashPerEval) {
      this.#send("ucinewgame");
      this.#send("isready");
      await this.#waitUntil(
        (line) => line === "readyok",
        req.deadlineAt,
        undefined,
        req.signal,
      );
    }

    let cp = 0;
    let mate = false;
    let mateIn: number | null = null;
    let pv: string[] = [];
    let nodes = 0;
    let depth = 0;
    let hasPvScore = false;
    let hasExactScore = false;
    const variations = new Map<number, EngineVariation>();
    const exactByRoot = new Map<string, EngineVariation>();
    let runtimeEvalFileMismatch: string | null = null;

    this.#send(posCmd);
    this.#send(goCmd);

    const bestmoveLine = await this.#waitUntil(
      (line) => line.startsWith("bestmove"),
      req.deadlineAt,
      (line) => {
        if (!line.startsWith("info ")) return;

        if (this.#verifyProvenance && req.profile.evalFile !== undefined) {
          const nnueMatch = NNUE_RUNTIME_RE.exec(line);
          if (nnueMatch?.[1] && nnueMatch[1].trim() !== req.profile.evalFile) {
            runtimeEvalFileMismatch = nnueMatch[1].trim();
          }
        }

        const depthMatch = DEPTH_RE.exec(line);
        const lineDepth = depthMatch ? Number(depthMatch[1]) : undefined;
        const nodesMatch = NODES_RE.exec(line);
        const lineNodes = nodesMatch ? Number(nodesMatch[1]) : undefined;

        if (lineNodes !== undefined) nodes = Math.max(nodes, lineNodes);
        if (lineDepth !== undefined) depth = Math.max(depth, lineDepth);

        if (line.includes("upperbound") || line.includes("lowerbound")) return;

        const scoreMatch = SCORE_RE.exec(line);
        if (!scoreMatch) return;

        const kind = scoreMatch[1];
        const raw = Number(scoreMatch[2]);
        if (!Number.isFinite(raw)) return;

        const pvIdx = line.indexOf(" pv ");
        const linePv =
          pvIdx >= 0
            ? line
                .slice(pvIdx + 4)
                .trim()
                .split(/\s+/)
                .filter((token) => token.length > 0)
            : [];

        const score = kind === "mate"
          ? (raw > 0 ? 10000 - raw : raw < 0 ? -10000 - raw : -10000)
          : raw;
        const rank = Number(MULTIPV_RE.exec(line)?.[1] ?? 1);
        if (req.profile.multiPv > 1 && linePv.length > 0) {
          const variation = { cp: score, ...(kind === "mate" && { mate: raw }), pv: linePv };
          variations.set(rank, variation);
          if (rootMoves !== undefined) exactByRoot.set(linePv[0]!, variation);
        }
        if (rank !== 1 || linePv.length === 0 && hasPvScore) return;

        mate = kind === "mate";
        mateIn = mate ? raw : null;
        cp = score;
        hasExactScore = true;

        if (linePv.length > 0) {
          pv = linePv;
          hasPvScore = true;
        }
        if (lineDepth !== undefined) depth = lineDepth;
        if (lineNodes !== undefined) nodes = lineNodes;
      },
      req.signal,
    );

    if (runtimeEvalFileMismatch !== null) {
      this.#discardProcess();
      throw new EngineProvenanceError(
        `Engine runtime NNUE mismatch: expected "${req.profile.evalFile}", observed "${runtimeEvalFileMismatch}"`,
      );
    }

    if (!hasExactScore) {
      this.#discardProcess();
      throw new EngineProtocolError(
        `Engine emitted "${bestmoveLine.trim()}" without a valid exact score`,
      );
    }

    const bestmoveToken = bestmoveLine.trim().split(/\s+/)[1];
    if (pv.length === 0 && bestmoveToken && bestmoveToken !== "(none)") {
      pv = [bestmoveToken];
    }

    const variationRoots = new Set<string>();
    const ranked = [...variations.entries()].sort(([a], [b]) => a - b).flatMap(([, variation]) => {
      const root = variation.pv[0]!;
      if (variationRoots.has(root)) return [];
      variationRoots.add(root);
      return [variation];
    });

    // A node budget can stop between ranks. Keep the last exact line for a
    // restricted root even if a partial iteration moved it to another rank.
    for (const root of rootMoves ?? []) {
      const variation = exactByRoot.get(root);
      if (variation && !variationRoots.has(root) && ranked.length < req.profile.multiPv) {
        variationRoots.add(root);
        ranked.push(variation);
      }
    }

    return {
      cp,
      mate,
      mateIn,
      pv,
      nodes,
      depth,
      profileHash,
      profileFingerprint,
      provenance,
      ...(req.profile.multiPv > 1 && { variations: ranked }),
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
          Date.now() < req.deadlineAt &&
          !req.signal?.aborted
        ) {
          this.#restarts += 1;
          this.#discardProcess();
          continue;
        }
        throw error;
      }
    }
  }

  /** Stop the process between searches. Nothing is lost: every search starts from an empty table. */
  rest(): void {
    this.#discardProcess();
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

import { availableParallelism } from "node:os";
import { DEFAULT_POSITION } from "chess.js";
import type {
  AnalysisProfile,
  EngineService as DomainEngineService,
} from "../domain/types.ts";
import { EngineClosedError, EngineTimeoutError, type EngineLane } from "./errors.ts";
import { EngineLanePool, type LaneConfig, type LaneStats } from "./lane.ts";
import {
  DEFAULT_PINNED_PROFILE,
  type EngineProfile,
  type EngineProvenance,
  assertProfileFingerprintMatch,
  computeProfileFingerprint,
  computeProfileHash,
  resolveEffectiveProfile,
  resolvePinnedBinaryPath,
} from "./profile.ts";
import type { EngineEvaluation } from "./worker.ts";

export interface EvaluateRequest {
  readonly fen: string;
  /** Optional UCI move list played from `fen` (or from `startpos`). */
  readonly history?: ReadonlyArray<string> | undefined;
  readonly searchMove?: string | undefined;
  readonly searchMoves?: ReadonlyArray<string> | undefined;
  readonly multiPv?: number | undefined;
  readonly searchNodes?: number | undefined;
  /** Pinned engine profile; defaults to the service's default pinned profile. */
  readonly profile?: EngineProfile | undefined;
  /** Absolute epoch ms timestamp or Date deadline. */
  readonly deadline?: number | Date | undefined;
  /** Relative deadline in ms (compatible with EngineEvalRequest). */
  readonly deadlineMs?: number | undefined;
  /** Execution lane ("judge" for interactive drills, "background" for reviews). */
  readonly lane?: EngineLane | undefined;
  /** Optional diagnostic / idempotency request key. */
  readonly requestKey?: string | undefined;
  /** Optional depth cap (compatible with EngineEvalRequest). */
  readonly depth?: number | undefined;
  /** Optional node budget override (compatible with EngineEvalRequest). */
  readonly nodes?: number | undefined;
  /** Optional persisted fingerprint to validate before resuming a review. */
  readonly expectedProfileFingerprint?: string | undefined;
  /** Optional cancellation signal propagated to queue and search waits. */
  readonly signal?: AbortSignal | undefined;
  /** Goes before everything in its lane that waits without this. */
  readonly first?: boolean | undefined;
}

export interface EngineService extends DomainEngineService {
  readonly evaluate: (request: EvaluateRequest) => Promise<EngineEvaluation>;
}

export interface EngineServiceOptions {
  /** Path to the Stockfish binary (resolved and pinned to realpath; defaults to STOCKFISH_PATH or "stockfish"). */
  readonly binaryPath?: string | undefined;
  readonly args?: ReadonlyArray<string> | undefined;
  readonly defaultProfile?: EngineProfile | undefined;
  readonly defaultTimeoutMs?: number | undefined;
  readonly handshakeTimeoutMs?: number | undefined;
  readonly maxCrashRetries?: number | undefined;
  /** Verify UCI `id name` and NNUE `EvalFile` against profile on handshake (default: true). */
  readonly verifyProvenance?: boolean | undefined;
  readonly lanes?: {
    readonly judge?: LaneConfig | undefined;
    readonly background?: LaneConfig | undefined;
  };
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BACKGROUND_WORKERS = 4;
const MAX_CACHED_EVALUATIONS = 8_192;

/** Preserve the rule-50 clock and EP/castling rights. The fullmove counter is notation. */
function normalizeFen(fen: string): string | null {
  if (/[\r\n\0]/.test(fen)) return null;
  if (fen.trim() === "startpos") return DEFAULT_POSITION;
  const fields = fen.trim().split(/\s+/);
  if (fields.length !== 6 || !/^\d+$/.test(fields[5]!)) return null;
  fields[5] = "1";
  return fields.join(" ");
}

function computeDeadlineAt(
  request: EvaluateRequest,
  defaultTimeoutMs: number,
): number {
  const now = Date.now();
  if (request.deadline instanceof Date) {
    return request.deadline.getTime();
  }
  if (typeof request.deadline === "number") {
    return request.deadline;
  }
  if (typeof request.deadlineMs === "number") {
    return now + request.deadlineMs;
  }
  return now + defaultTimeoutMs;
}

/** The shared result, or null if that search failed. The caller keeps its own deadline. */
async function within(search: Promise<EngineEvaluation>, deadlineAt: number): Promise<EngineEvaluation | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      search.catch(() => null),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new EngineTimeoutError()), deadlineAt - Date.now());
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export class SupervisedEngineService implements EngineService {
  /** Pinned absolute realpath of the engine executable. */
  readonly binaryPath: string;
  readonly defaultProfile: EngineProfile;
  readonly defaultProfileHash: string;
  readonly defaultProfileFingerprint: string;
  readonly #defaultTimeoutMs: number;
  readonly #lanes: Record<EngineLane, EngineLanePool>;
  readonly backgroundConcurrency: number;
  readonly aheadConcurrency: number;
  /** Works ahead of the player. Separate processes, so they never hold up a judge search. */
  readonly #ahead: EngineLanePool;
  readonly #evaluationCache = new Map<string, EngineEvaluation>();
  readonly #running = new Map<string, Promise<EngineEvaluation>>();
  #cacheHits = 0;
  #searches = 0;
  #closed = false;
  #verifiedProvenance: EngineProvenance | null = null;

  constructor(options: EngineServiceOptions = {}) {
    this.defaultProfile = options.defaultProfile ?? DEFAULT_PINNED_PROFILE;
    this.binaryPath = resolvePinnedBinaryPath(
      options.binaryPath ?? this.defaultProfile.binaryPath,
    );
    this.defaultProfileHash = computeProfileHash(this.defaultProfile);
    this.defaultProfileFingerprint = this.fingerprintFor();
    this.#defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;

    const workerOptions = {
      binaryPath: this.binaryPath,
      args: options.args,
      handshakeTimeoutMs: options.handshakeTimeoutMs,
      maxCrashRetries: options.maxCrashRetries,
      verifyProvenance: options.verifyProvenance,
    };

    this.backgroundConcurrency = options.lanes?.background?.concurrency ??
      Math.max(1, Math.min(MAX_BACKGROUND_WORKERS, availableParallelism() - 1));
    this.#lanes = {
      judge: new EngineLanePool("judge", workerOptions, options.lanes?.judge),
      background: new EngineLanePool(
        "background",
        workerOptions,
        { ...options.lanes?.background, concurrency: this.backgroundConcurrency },
      ),
    };
    this.aheadConcurrency = availableParallelism() >= 8 ? 2 : 1;
    this.#ahead = new EngineLanePool("judge", workerOptions, { concurrency: this.aheadConcurrency });
  }

  /**
   * Compute the effective provenance-pinned fingerprint for a given profile/option override.
   * Callers (e.g. bank/resumable review) can persist this fingerprint at review start and
   * validate it before resuming any subsequent slice.
   */
  fingerprintFor(
    overrides: {
      readonly profile?: EngineProfile | undefined;
      readonly depth?: number | undefined;
      readonly nodes?: number | undefined;
      readonly multiPv?: number | undefined;
    } = {},
  ): string {
    const effective = resolveEffectiveProfile(this.defaultProfile, overrides);
    return computeProfileFingerprint(effective, {
      binaryPath: this.binaryPath,
      engineName: this.#verifiedProvenance?.engineName ?? effective.engineName,
      evalFile:
        this.#verifiedProvenance !== null
          ? this.#verifiedProvenance.evalFile
          : (effective.evalFile ?? null),
      ...(this.#verifiedProvenance?.evalFileSmall !== undefined
        ? { evalFileSmall: this.#verifiedProvenance.evalFileSmall }
        : {}),
    });
  }

  /**
   * Validate a persisted review fingerprint against this service's effective profile + binary provenance.
   * Throws non-retryable EngineProvenanceError if the engine, NNUE network, binary path, or options drifted.
   */
  validateFingerprint(
    expectedFingerprint: string,
    overrides: {
      readonly profile?: EngineProfile | undefined;
      readonly depth?: number | undefined;
      readonly nodes?: number | undefined;
      readonly multiPv?: number | undefined;
    } = {},
    context = "review resume",
  ): void {
    const actual = this.fingerprintFor(overrides);
    assertProfileFingerprintMatch(expectedFingerprint, actual, context);
  }

  /**
   * Build an AnalysisProfile (shared domain type) whose `profileFingerprint` is
   * computed from this service's pinned binary + effective UCI/search options.
   */
  toAnalysisProfile(
    overrides: {
      readonly depth?: number | undefined;
      readonly nodes?: number | undefined;
      readonly multiPv?: number | undefined;
    } = {},
  ): AnalysisProfile {
    const effective = resolveEffectiveProfile(this.defaultProfile, overrides);
    return {
      profileId: effective.id,
      profileVersion: effective.profileVersion,
      ...(effective.depth !== undefined ? { depth: effective.depth } : {}),
      ...(effective.nodes !== undefined ? { nodes: effective.nodes } : {}),
      profileFingerprint: this.fingerprintFor(overrides),
    };
  }

  /**
   * Probe and verify the engine's UCI identity and NNUE network (spawning a worker if idle).
   */
  async getProvenance(deadlineMs?: number): Promise<EngineProvenance> {
    if (this.#verifiedProvenance) return this.#verifiedProvenance;
    const deadlineAt = Date.now() + (deadlineMs ?? this.#defaultTimeoutMs);
    const provenance = await this.#lanes.background.probeProvenance(
      this.defaultProfile,
      deadlineAt,
    );
    this.#verifiedProvenance = provenance;
    return provenance;
  }

  evaluate = (request: EvaluateRequest): Promise<EngineEvaluation> =>
    this.#evaluate(request, this.#lanes[request.lane ?? "background"]);

  evaluateAhead = (request: EvaluateRequest): Promise<EngineEvaluation> => {
    // The player's answer follows, with two searches at once. Have their workers up by then.
    if (!this.#closed) void this.#lanes.judge.prepare(2, this.defaultProfile, Date.now() + this.#defaultTimeoutMs);
    return this.#evaluate({ ...request, lane: "judge" }, this.#ahead);
  };

  hasRoom = (): boolean =>
    [this.#lanes.judge, this.#lanes.background, this.#ahead].reduce((busy, pool) => busy + pool.stats().busy, 0) < availableParallelism();

  #evaluate = async (request: EvaluateRequest, pool: EngineLanePool): Promise<EngineEvaluation> => {
    if (this.#closed) throw new EngineClosedError();
    const lane = pool.lane;
    const profile = resolveEffectiveProfile(this.defaultProfile, request);
    const deadlineAt = computeDeadlineAt(request, this.#defaultTimeoutMs);

    if (request.expectedProfileFingerprint !== undefined) {
      this.validateFingerprint(
        request.expectedProfileFingerprint,
        request,
        "engine evaluation",
      );
    }

    if (request.signal?.aborted || deadlineAt <= Date.now()) {
      throw new EngineTimeoutError();
    }

    // Background scans may share normalized positions. For a fixed-budget
    // interactive retry, require the exact FEN, repetition history and root move.
    const normalized = lane === "background" && !request.history?.length &&
      request.searchMove === undefined && request.searchMoves === undefined && profile.resetHashPerEval && profile.threads === 1
      ? normalizeFen(request.fen) : null;
    const retry = lane === "judge" && profile.resetHashPerEval && profile.threads === 1
      && request.searchNodes !== undefined && request.searchMoves === undefined;
    const cacheKey = retry ? JSON.stringify([
      "judge", request.fen, request.history ?? [], request.searchMove ?? null,
      computeProfileHash(profile), request.searchNodes,
    ]) : normalized === null ? null : JSON.stringify([
      normalized,
      computeProfileHash(profile),
      request.searchNodes ?? null,
    ]);
    if (cacheKey !== null) {
      const cached = this.#evaluationCache.get(cacheKey);
      if (cached) {
        this.#cacheHits++;
        this.#evaluationCache.delete(cacheKey);
        this.#evaluationCache.set(cacheKey, cached);
        return cached;
      }
      // Two identical judge searches give one answer. If the first fails on its own
      // deadline or crash, this request still gets its own search.
      const running = retry && !request.signal ? this.#running.get(cacheKey) : undefined;
      if (running) {
        const shared = await within(running, deadlineAt);
        if (shared) {
          this.#cacheHits++;
          return shared;
        }
        if (this.#closed) throw new EngineClosedError();
      }
    }

    this.#searches++;
    const search = pool.submit({
      fen: normalized ?? request.fen,
      history: request.history,
      searchMove: request.searchMove,
      searchMoves: request.searchMoves,
      searchNodes: request.searchNodes,
      profile,
      deadlineAt,
      expectedProfileFingerprint: request.expectedProfileFingerprint,
      signal: request.signal,
      first: request.first,
    });
    if (retry && cacheKey !== null) {
      this.#running.set(cacheKey, search);
      const done = () => {
        if (this.#running.get(cacheKey) === search) this.#running.delete(cacheKey);
      };
      search.then(done, done);
    }
    const result = await search;
    this.#verifiedProvenance ??= result.provenance;
    if (cacheKey !== null && !this.#closed) {
      this.#evaluationCache.set(cacheKey, result);
      if (this.#evaluationCache.size > MAX_CACHED_EVALUATIONS) {
        this.#evaluationCache.delete(this.#evaluationCache.keys().next().value!);
      }
    }
    return result;
  };

  stats(): Record<EngineLane, LaneStats> {
    return {
      judge: this.#lanes.judge.stats(),
      background: this.#lanes.background.stats(),
    };
  }

  evaluationStats() {
    return { cached: this.#evaluationCache.size, hits: this.#cacheHits, submitted: this.#searches };
  }

  getWorkerPids(lane?: EngineLane): number[] {
    if (lane) return this.#lanes[lane].workerPids();
    return [
      ...this.#lanes.judge.workerPids(),
      ...this.#lanes.background.workerPids(),
      ...this.#ahead.workerPids(),
    ];
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#evaluationCache.clear();
    await Promise.all([this.#lanes.judge.close(), this.#lanes.background.close(), this.#ahead.close()]);
  }
}

export function createEngineService(
  options: EngineServiceOptions = {},
): SupervisedEngineService {
  return new SupervisedEngineService(options);
}

import type { EngineService as DomainEngineService } from "../domain/types.ts";
import type { EngineLane } from "./errors.ts";
import { EngineLanePool, type LaneConfig, type LaneStats } from "./lane.ts";
import {
  DEFAULT_PINNED_PROFILE,
  type EngineProfile,
  computeProfileHash,
  resolveEffectiveProfile,
} from "./profile.ts";
import type { EngineEvaluation } from "./worker.ts";

export interface EvaluateRequest {
  readonly fen: string;
  /** Optional UCI move list played from `fen` (or from `startpos`). */
  readonly history?: ReadonlyArray<string> | undefined;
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
}

export interface EngineService extends DomainEngineService {
  readonly evaluate: (request: EvaluateRequest) => Promise<EngineEvaluation>;
}

export interface EngineServiceOptions {
  /** Path to the Stockfish binary (defaults to STOCKFISH_PATH or "stockfish"). */
  readonly binaryPath?: string | undefined;
  readonly args?: ReadonlyArray<string> | undefined;
  readonly defaultProfile?: EngineProfile | undefined;
  readonly defaultTimeoutMs?: number | undefined;
  readonly handshakeTimeoutMs?: number | undefined;
  readonly maxCrashRetries?: number | undefined;
  readonly lanes?: {
    readonly judge?: LaneConfig | undefined;
    readonly background?: LaneConfig | undefined;
  };
}

const DEFAULT_TIMEOUT_MS = 30_000;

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

export class SupervisedEngineService implements EngineService {
  readonly defaultProfile: EngineProfile;
  readonly defaultProfileHash: string;
  readonly #defaultTimeoutMs: number;
  readonly #lanes: Record<EngineLane, EngineLanePool>;

  constructor(options: EngineServiceOptions = {}) {
    const binaryPath =
      options.binaryPath ?? process.env.STOCKFISH_PATH ?? "stockfish";
    this.defaultProfile = options.defaultProfile ?? DEFAULT_PINNED_PROFILE;
    this.defaultProfileHash = computeProfileHash(this.defaultProfile);
    this.#defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;

    const workerOptions = {
      binaryPath,
      args: options.args,
      handshakeTimeoutMs: options.handshakeTimeoutMs,
      maxCrashRetries: options.maxCrashRetries,
    };

    this.#lanes = {
      judge: new EngineLanePool("judge", workerOptions, options.lanes?.judge),
      background: new EngineLanePool(
        "background",
        workerOptions,
        options.lanes?.background,
      ),
    };
  }

  evaluate = (request: EvaluateRequest): Promise<EngineEvaluation> => {
    const lane = request.lane ?? "background";
    const profile = resolveEffectiveProfile(this.defaultProfile, request);
    const deadlineAt = computeDeadlineAt(request, this.#defaultTimeoutMs);

    return this.#lanes[lane].submit({
      fen: request.fen,
      history: request.history,
      profile,
      deadlineAt,
    });
  };

  stats(): Record<EngineLane, LaneStats> {
    return {
      judge: this.#lanes.judge.stats(),
      background: this.#lanes.background.stats(),
    };
  }

  getWorkerPids(lane?: EngineLane): number[] {
    if (lane) return this.#lanes[lane].workerPids();
    return [
      ...this.#lanes.judge.workerPids(),
      ...this.#lanes.background.workerPids(),
    ];
  }

  async close(): Promise<void> {
    await Promise.all([this.#lanes.judge.close(), this.#lanes.background.close()]);
  }
}

export function createEngineService(
  options: EngineServiceOptions = {},
): SupervisedEngineService {
  return new SupervisedEngineService(options);
}

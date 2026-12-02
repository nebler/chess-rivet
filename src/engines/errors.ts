export type EngineLane = "judge" | "background";

export abstract class EngineError extends Error {
  abstract readonly code: string;
  abstract readonly retryable: boolean;
}

export class EngineBusyError extends EngineError {
  readonly code = "ENGINE_BUSY";
  readonly retryable = true;
  readonly lane: EngineLane;
  readonly queueDepth: number;
  readonly maxQueue: number;

  constructor(lane: EngineLane, queueDepth: number, maxQueue: number) {
    super(
      `Engine lane "${lane}" is busy (queued ${queueDepth}/${maxQueue}); retry later`,
    );
    this.name = "EngineBusyError";
    this.lane = lane;
    this.queueDepth = queueDepth;
    this.maxQueue = maxQueue;
  }
}

export class EngineTimeoutError extends EngineError {
  readonly code = "ENGINE_TIMEOUT";
  readonly retryable = true;

  constructor(message = "Engine evaluation deadline exceeded") {
    super(message);
    this.name = "EngineTimeoutError";
  }
}

export class EngineQueueTimeoutError extends EngineTimeoutError {
  constructor() {
    super("Engine request timed out in queue");
    this.name = "EngineQueueTimeoutError";
  }
}

export class EngineCrashError extends EngineError {
  readonly code = "ENGINE_CRASH";
  readonly retryable = true;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;

  constructor(
    exitCode: number | null,
    signal: NodeJS.Signals | null,
    stderrTail?: string,
  ) {
    const detail = stderrTail ? `: ${stderrTail.trim()}` : "";
    super(
      `Stockfish exited unexpectedly (code=${exitCode}, signal=${signal})${detail}`,
    );
    this.name = "EngineCrashError";
    this.exitCode = exitCode;
    this.signal = signal;
  }
}

export class EngineProtocolError extends EngineError {
  readonly code = "ENGINE_PROTOCOL";
  readonly retryable = true;

  constructor(message: string) {
    super(message);
    this.name = "EngineProtocolError";
  }
}

export class EngineClosedError extends EngineError {
  readonly code = "ENGINE_CLOSED";
  readonly retryable = false;

  constructor(message = "Engine service has been closed") {
    super(message);
    this.name = "EngineClosedError";
  }
}

export class EngineProvenanceError extends EngineError {
  readonly code = "ENGINE_PROVENANCE";
  readonly retryable = false;

  constructor(message: string) {
    super(message);
    this.name = "EngineProvenanceError";
  }
}

export function isRetryableEngineError(error: unknown): boolean {
  return error instanceof EngineError && error.retryable;
}

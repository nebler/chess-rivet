import {
  EngineBusyError,
  EngineClosedError,
  type EngineLane,
  EngineTimeoutError,
  EngineQueueTimeoutError,
} from "./errors.ts";
import type { EngineProfile, EngineProvenance } from "./profile.ts";
import {
  type EngineEvaluation,
  UciWorker,
  type UciWorkerOptions,
  type WorkerEvalRequest,
} from "./worker.ts";

export interface LaneConfig {
  readonly concurrency?: number | undefined;
  readonly maxQueue?: number | undefined;
  /** Stop the lane's processes after this long without work. */
  readonly idleMs?: number | undefined;
}

/** Each process holds about 160 MB, and a new one is ready in about 0.1 s. Longer than a long think. */
const IDLE_MS = 5 * 60_000;

export interface LaneStats {
  readonly lane: EngineLane;
  readonly concurrency: number;
  readonly busy: number;
  readonly queued: number;
  readonly maxQueue: number;
  readonly workerPids: ReadonlyArray<number>;
  readonly restarts: number;
}

interface QueuedRequest {
  readonly req: WorkerEvalRequest;
  readonly resolve: (value: EngineEvaluation) => void;
  readonly reject: (error: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly cleanupSignal?: (() => void) | undefined;
}

interface WorkerSlot {
  readonly worker: UciWorker;
  busy: boolean;
}

let interactiveTurns = 0;
const pausedBackgroundLanes = new Set<() => void>();

/** Hold queued background searches across services while a match turn is active. */
export function prioritizeInteractiveEngineTurn(deadlineAt: number): () => void {
  const remaining = deadlineAt - Date.now();
  if (!Number.isFinite(remaining) || remaining <= 0) return () => {};
  interactiveTurns++;
  let active = true;
  const release = () => {
    if (!active) return;
    active = false;
    clearTimeout(timer);
    if (--interactiveTurns === 0) {
      for (const resume of pausedBackgroundLanes) {
        pausedBackgroundLanes.delete(resume);
        resume();
      }
    }
  };
  const timer = setTimeout(release, remaining);
  timer.unref();
  return release;
}

export class EngineLanePool {
  readonly lane: EngineLane;
  readonly maxQueue: number;
  readonly #slots: WorkerSlot[];
  readonly #queue: QueuedRequest[] = [];
  readonly #idleMs: number;
  #idle: ReturnType<typeof setTimeout> | undefined;
  #closed = false;

  #isPaused(): boolean {
    return this.lane === "background" && interactiveTurns > 0;
  }

  #resume = () => {
    for (const slot of this.#slots) {
      if (!slot.busy) this.#release(slot);
    }
  };

  constructor(
    lane: EngineLane,
    workerOptions: UciWorkerOptions,
    config: LaneConfig = {},
  ) {
    const concurrency = config.concurrency ?? 1;
    const maxQueue = config.maxQueue ?? (lane === "judge" ? 64 : 16);

    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new RangeError(`Lane "${lane}" concurrency must be >= 1`);
    }
    if (!Number.isInteger(maxQueue) || maxQueue < 0) {
      throw new RangeError(`Lane "${lane}" maxQueue must be >= 0`);
    }

    this.lane = lane;
    this.maxQueue = maxQueue;
    this.#idleMs = config.idleMs ?? IDLE_MS;
    this.#slots = Array.from({ length: concurrency }, () => ({
      worker: new UciWorker(workerOptions),
      busy: false,
    }));
  }

  /** Give the memory back once nothing has been asked for a while. The next search starts a process again. */
  #restLater(): void {
    clearTimeout(this.#idle);
    this.#idle = setTimeout(() => {
      if (this.#slots.some((slot) => slot.busy)) return this.#restLater();
      for (const slot of this.#slots) slot.worker.rest();
    }, this.#idleMs);
    this.#idle.unref();
  }

  submit(req: WorkerEvalRequest): Promise<EngineEvaluation> {
    if (this.#closed) return Promise.reject(new EngineClosedError());
    this.#restLater();
    if (req.signal?.aborted) {
      return Promise.reject(new EngineTimeoutError("Engine evaluation aborted"));
    }

    const remainingMs = req.deadlineAt - Date.now();
    if (remainingMs <= 0) return Promise.reject(new EngineTimeoutError());

    const freeSlot = this.#slots.find((slot) => !slot.busy);
    if (freeSlot && !this.#isPaused()) {
      return this.#dispatch(freeSlot, req);
    }

    // A full line of other people's old games doesn't turn away somebody's first one.
    if (this.#queue.length >= (req.first ? 2 * this.maxQueue : this.maxQueue)) {
      return Promise.reject(
        new EngineBusyError(this.lane, this.#queue.length, this.maxQueue),
      );
    }

    return new Promise<EngineEvaluation>((resolve, reject) => {
      const onAbort = () => {
        const idx = this.#queue.indexOf(entry);
        if (idx >= 0) this.#queue.splice(idx, 1);
        clearTimeout(entry.timer);
        reject(new EngineTimeoutError("Engine evaluation aborted in queue"));
      };

      const entry: QueuedRequest = {
        req,
        resolve,
        reject,
        timer: setTimeout(() => {
          const idx = this.#queue.indexOf(entry);
          if (idx >= 0) this.#queue.splice(idx, 1);
          entry.cleanupSignal?.();
          reject(new EngineQueueTimeoutError());
        }, remainingMs),
        cleanupSignal: req.signal
          ? () => req.signal?.removeEventListener("abort", onAbort)
          : undefined,
      };
      req.signal?.addEventListener("abort", onAbort, { once: true });
      const behind = req.first ? this.#queue.findIndex((waiting) => !waiting.req.first) : -1;
      this.#queue.splice(behind < 0 ? this.#queue.length : behind, 0, entry);
      if (this.#isPaused()) pausedBackgroundLanes.add(this.#resume);
    });
  }

  async probeProvenance(
    profile: EngineProfile,
    deadlineAt: number,
  ): Promise<EngineProvenance> {
    if (this.#closed) throw new EngineClosedError();
    this.#restLater();
    const existing = this.#slots
      .map((s) => s.worker.provenance)
      .find((p): p is EngineProvenance => p !== null);
    if (existing) return existing;

    const freeSlot = this.#slots.find((slot) => !slot.busy);
    if (!freeSlot) {
      throw new EngineBusyError(this.lane, this.#queue.length, this.maxQueue);
    }
    freeSlot.busy = true;
    try {
      return await freeSlot.worker.probeProvenance(profile, deadlineAt);
    } finally {
      this.#release(freeSlot);
    }
  }

  /** Have the first `count` processes running, so the next answer doesn't wait for one. */
  async prepare(count: number, profile: EngineProfile, deadlineAt: number): Promise<void> {
    if (this.#closed) return;
    this.#restLater();
    await Promise.all(this.#slots.slice(0, count).filter((slot) => !slot.busy && slot.worker.pid === null).map(async (slot) => {
      slot.busy = true;
      try {
        await slot.worker.probeProvenance(profile, deadlineAt);
      } catch {
        // The next search starts the worker again and reports the reason.
      } finally {
        this.#release(slot);
      }
    }));
  }

  #dispatch(slot: WorkerSlot, req: WorkerEvalRequest): Promise<EngineEvaluation> {
    slot.busy = true;
    return slot.worker.evaluate(req).finally(() => {
      this.#release(slot);
    });
  }

  #release(slot: WorkerSlot): void {
    if (this.#isPaused()) {
      slot.busy = false;
      if (this.#queue.length > 0) pausedBackgroundLanes.add(this.#resume);
      return;
    }
    while (this.#queue.length > 0) {
      const next = this.#queue.shift()!;
      clearTimeout(next.timer);
      next.cleanupSignal?.();
      if (this.#closed) {
        next.reject(new EngineClosedError());
        continue;
      }
      if (next.req.signal?.aborted) {
        next.reject(new EngineTimeoutError("Engine evaluation aborted in queue"));
        continue;
      }
      if (Date.now() >= next.req.deadlineAt) {
        next.reject(new EngineQueueTimeoutError());
        continue;
      }
      slot.busy = true;
      slot.worker.evaluate(next.req).then(
        (res) => {
          next.resolve(res);
          this.#release(slot);
        },
        (err) => {
          next.reject(err);
          this.#release(slot);
        },
      );
      return;
    }
    slot.busy = false;
  }

  workerPids(): number[] {
    return this.#slots
      .map((s) => s.worker.pid)
      .filter((pid): pid is number => pid !== null);
  }

  stats(): LaneStats {
    return {
      lane: this.lane,
      concurrency: this.#slots.length,
      busy: this.#slots.filter((s) => s.busy).length,
      queued: this.#queue.length,
      maxQueue: this.maxQueue,
      workerPids: this.workerPids(),
      restarts: this.#slots.reduce((sum, s) => sum + s.worker.restarts, 0),
    };
  }

  async close(): Promise<void> {
    this.#closed = true;
    clearTimeout(this.#idle);
    pausedBackgroundLanes.delete(this.#resume);
    while (this.#queue.length > 0) {
      const next = this.#queue.shift()!;
      clearTimeout(next.timer);
      next.cleanupSignal?.();
      next.reject(new EngineClosedError());
    }
    await Promise.all(this.#slots.map((s) => s.worker.close()));
  }
}

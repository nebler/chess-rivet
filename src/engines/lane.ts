import {
  EngineBusyError,
  EngineClosedError,
  type EngineLane,
  EngineTimeoutError,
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
}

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

export class EngineLanePool {
  readonly lane: EngineLane;
  readonly maxQueue: number;
  readonly #slots: WorkerSlot[];
  readonly #queue: QueuedRequest[] = [];
  #closed = false;

  constructor(
    lane: EngineLane,
    workerOptions: UciWorkerOptions,
    config: LaneConfig = {},
  ) {
    const concurrency = config.concurrency ?? 1;
    const maxQueue = config.maxQueue ?? (lane === "judge" ? 8 : 16);

    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new RangeError(`Lane "${lane}" concurrency must be >= 1`);
    }
    if (!Number.isInteger(maxQueue) || maxQueue < 0) {
      throw new RangeError(`Lane "${lane}" maxQueue must be >= 0`);
    }

    this.lane = lane;
    this.maxQueue = maxQueue;
    this.#slots = Array.from({ length: concurrency }, () => ({
      worker: new UciWorker(workerOptions),
      busy: false,
    }));
  }

  submit(req: WorkerEvalRequest): Promise<EngineEvaluation> {
    if (this.#closed) return Promise.reject(new EngineClosedError());
    if (req.signal?.aborted) {
      return Promise.reject(new EngineTimeoutError("Engine evaluation aborted"));
    }

    const remainingMs = req.deadlineAt - Date.now();
    if (remainingMs <= 0) return Promise.reject(new EngineTimeoutError());

    const freeSlot = this.#slots.find((slot) => !slot.busy);
    if (freeSlot) {
      return this.#dispatch(freeSlot, req);
    }

    if (this.#queue.length >= this.maxQueue) {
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
          reject(new EngineTimeoutError("Engine request timed out in queue"));
        }, remainingMs),
        cleanupSignal: req.signal
          ? () => req.signal?.removeEventListener("abort", onAbort)
          : undefined,
      };
      req.signal?.addEventListener("abort", onAbort, { once: true });
      this.#queue.push(entry);
    });
  }

  async probeProvenance(
    profile: EngineProfile,
    deadlineAt: number,
  ): Promise<EngineProvenance> {
    if (this.#closed) throw new EngineClosedError();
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

  #dispatch(slot: WorkerSlot, req: WorkerEvalRequest): Promise<EngineEvaluation> {
    slot.busy = true;
    return slot.worker.evaluate(req).finally(() => {
      this.#release(slot);
    });
  }

  #release(slot: WorkerSlot): void {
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
        next.reject(new EngineTimeoutError("Engine request timed out in queue"));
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
    while (this.#queue.length > 0) {
      const next = this.#queue.shift()!;
      clearTimeout(next.timer);
      next.cleanupSignal?.();
      next.reject(new EngineClosedError());
    }
    await Promise.all(this.#slots.map((s) => s.worker.close()));
  }
}

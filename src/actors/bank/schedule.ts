import type { ActorSchedule, ScheduledEventInfo } from "rivetkit";
import { num } from "./store.ts";

export const POLL_ACTION = "pollArchives";
export const WORK_ACTION = "processWork";
export const RECOVERY_ACTION = "reconcileSchedules";

export interface PollScheduleReconcileResult {
  readonly armedId: string | null;
  readonly runAt: number | null;
  readonly cancelled: number;
  readonly reused: boolean;
}

/**
 * Reconcile the single `pollArchives` Rivet alarm against SQLite's `nextPollAt` & `pollGeneration`.
 *
 * IMPORTANT: Must ALWAYS be called OUTSIDE any `c.db.transaction(...)` block.
 * In RivetKit 3.1.2-rc.9, calling `c.schedule.*` inside a SQLite transaction deadlocks.
 */
export async function reconcilePollSchedule(
  schedule: ActorSchedule,
  opts: {
    readonly nextPollAt: number | null;
    readonly generation: number;
    readonly now: number;
    /**
     * When `nextPollAt <= now` during `onWake`, delay the recovery alarm briefly so that
     * if `onWake` was triggered by an already-firing `pollArchives` alarm, the firing action
     * completes first and advances `generation` (cancelling the recovery alarm).
     */
    readonly overdueGraceMs?: number;
  },
): Promise<PollScheduleReconcileResult> {
  const existing = await schedule.list();
  const pollAlarms = existing.filter((ev) => ev.action === POLL_ACTION);

  if (opts.nextPollAt === null) {
    for (const ev of pollAlarms) {
      await schedule.cancel(ev.id);
    }
    return { armedId: null, runAt: null, cancelled: pollAlarms.length, reused: false };
  }

  const grace = opts.overdueGraceMs ?? 0;
  const targetRunAt = Math.ceil(
    opts.nextPollAt <= opts.now ? opts.now + grace : opts.nextPollAt,
  );

  // Check if one existing alarm already matches this generation and target time (within 500ms).
  let keep: ScheduledEventInfo | undefined;
  for (const ev of pollAlarms) {
    const arg0 = ev.args[0] as { generation?: unknown } | undefined;
    const evGen = arg0 && typeof arg0 === "object" ? num(arg0.generation, -1) : -1;
    if (
      !keep &&
      evGen === opts.generation &&
      Math.abs(ev.runAt - targetRunAt) <= 500
    ) {
      keep = ev;
    }
  }

  if (keep) {
    let cancelled = 0;
    for (const ev of pollAlarms) {
      if (ev.id !== keep.id) {
        await schedule.cancel(ev.id);
        cancelled++;
      }
    }
    return { armedId: keep.id, runAt: keep.runAt, cancelled, reused: true };
  }

  // Arm the new alarm FIRST, then cancel stale/duplicate alarms so a crash in between
  // never leaves the actor unscheduled.
  const armedId = await schedule.at(targetRunAt, POLL_ACTION, {
    generation: opts.generation,
  });

  let cancelled = 0;
  for (const ev of pollAlarms) {
    await schedule.cancel(ev.id);
    cancelled++;
  }

  return { armedId, runAt: targetRunAt, cancelled, reused: false };
}

/**
 * Reconcile the single `processWork` alarm against the earliest pending review due timestamp.
 * Must ALWAYS be called OUTSIDE any `c.db.transaction(...)` block.
 */
export async function reconcileWorkSchedule(
  schedule: ActorSchedule,
  opts: {
    readonly dueAt: number | null;
    readonly now: number;
    readonly minDelayMs?: number;
    readonly maxSlices?: number;
  },
): Promise<{ armedId: string | null; runAt: number | null; cancelled: number }> {
  const existing = await schedule.list();
  const workAlarms = existing.filter((ev) => ev.action === WORK_ACTION);

  if (opts.dueAt === null) {
    for (const ev of workAlarms) {
      await schedule.cancel(ev.id);
    }
    return { armedId: null, runAt: null, cancelled: workAlarms.length };
  }

  const minDelay = opts.minDelayMs ?? 50;
  const targetRunAt = Math.ceil(Math.max(opts.dueAt, opts.now + minDelay));

  const keep = workAlarms.find((ev) => {
    const input = ev.args[0] as { maxSlices?: number } | undefined;
    return input?.maxSlices === opts.maxSlices && Math.abs(ev.runAt - targetRunAt) <= 500;
  });
  if (keep) {
    let cancelled = 0;
    for (const ev of workAlarms) {
      if (ev.id !== keep.id) {
        await schedule.cancel(ev.id);
        cancelled++;
      }
    }
    return { armedId: keep.id, runAt: keep.runAt, cancelled };
  }

  const armedId = await schedule.at(targetRunAt, WORK_ACTION,
    opts.maxSlices === undefined ? {} : { maxSlices: opts.maxSlices },
  );
  let cancelled = 0;
  for (const ev of workAlarms) {
    await schedule.cancel(ev.id);
    cancelled++;
  }
  return { armedId, runAt: targetRunAt, cancelled };
}

/**
 * Arm a durable pre-commit recovery wake BEFORE a SQLite commit so that even if
 * the process crashes (SIGKILL) right after the SQLite commit and BEFORE post-commit
 * `reconcilePollSchedule` / `reconcileWorkSchedule`, Rivet Engine still wakes the actor
 * automatically with zero external RPCs and reconciles schedules from SQLite (P1-4).
 *
 * Must ALWAYS be called OUTSIDE any SQLite transaction and serialized via scheduleQueue.
 */
export async function armRecoveryWake(
  schedule: ActorSchedule,
  opts: {
    readonly now: number;
    readonly delayMs?: number;
  },
): Promise<{ armedId: string; runAt: number; reused: boolean }> {
  const delayMs = Math.max(50, opts.delayMs ?? 3_000);
  const targetRunAt = Math.ceil(opts.now + delayMs);
  const existing = await schedule.list();
  const recoveryAlarms = existing.filter((ev) => ev.action === RECOVERY_ACTION);

  const reusable = recoveryAlarms.find(
    (ev) => ev.runAt >= opts.now && ev.runAt <= targetRunAt + 1_000,
  );
  if (reusable) {
    return { armedId: reusable.id, runAt: reusable.runAt, reused: true };
  }

  const armedId = await schedule.at(targetRunAt, RECOVERY_ACTION, {});
  for (const ev of recoveryAlarms) {
    await schedule.cancel(ev.id);
  }
  return { armedId, runAt: targetRunAt, reused: false };
}

/**
 * Cancel all pending recovery wake alarms after post-commit schedules are durably armed.
 * Must ALWAYS be called OUTSIDE any SQLite transaction and serialized via scheduleQueue.
 */
export async function clearRecoveryWakes(schedule: ActorSchedule): Promise<number> {
  const existing = await schedule.list();
  const recoveryAlarms = existing.filter((ev) => ev.action === RECOVERY_ACTION);
  for (const ev of recoveryAlarms) {
    await schedule.cancel(ev.id);
  }
  return recoveryAlarms.length;
}

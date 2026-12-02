import { DEFAULT_POSITION } from "chess.js";
import { afterEach, expect, it, vi } from "vitest";
import { EngineLanePool, prioritizeInteractiveEngineTurn } from "../../src/engines/lane.ts";
import { DEFAULT_PINNED_PROFILE } from "../../src/engines/profile.ts";
import { UciWorker, type EngineEvaluation } from "../../src/engines/worker.ts";

const request = () => ({ fen: DEFAULT_POSITION, profile: DEFAULT_PINNED_PROFILE, deadlineAt: Date.now() + 10_000 });
const evaluation = { cp: 0 } as EngineEvaluation;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("finishes active review work and starts queued work after both interactive turns release", async () => {
  let finish!: (value: EngineEvaluation) => void;
  const evaluate = vi.spyOn(UciWorker.prototype, "evaluate")
    .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValue(evaluation);
  const background = new EngineLanePool("background", { binaryPath: "unused" });
  const judge = new EngineLanePool("judge", { binaryPath: "unused" });
  const active = background.submit(request());
  const queued = background.submit(request());
  const releaseFirst = prioritizeInteractiveEngineTurn(Date.now() + 10_000);
  const releaseSecond = prioritizeInteractiveEngineTurn(Date.now() + 10_000);
  try {
    await expect(judge.submit(request())).resolves.toBe(evaluation);
    finish(evaluation);
    await expect(active).resolves.toBe(evaluation);
    releaseFirst();
    expect(background.stats()).toMatchObject({ busy: 0, queued: 1 });
    expect(evaluate).toHaveBeenCalledTimes(2);
    releaseSecond();
    await expect(queued).resolves.toBe(evaluation);
    expect(evaluate).toHaveBeenCalledTimes(3);
  } finally {
    releaseFirst();
    releaseSecond();
    await Promise.all([background.close(), judge.close()]);
  }
});

it("releases review work queued during an abandoned interactive turn at its deadline", async () => {
  vi.useFakeTimers();
  const evaluate = vi.spyOn(UciWorker.prototype, "evaluate").mockResolvedValue(evaluation);
  const background = new EngineLanePool("background", { binaryPath: "unused" });
  const release = prioritizeInteractiveEngineTurn(Date.now() + 200);
  try {
    const queued = background.submit(request());
    await vi.advanceTimersByTimeAsync(199);
    expect(evaluate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(queued).resolves.toBe(evaluation);
    expect(evaluate).toHaveBeenCalledTimes(1);
    release();
    await expect(background.submit(request())).resolves.toBe(evaluation);
  } finally {
    release();
    await background.close();
  }
});

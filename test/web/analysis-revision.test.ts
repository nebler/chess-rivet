import { expect, it, vi } from "vitest";
import { guard, isStale, versionIn, versionOf, type Api } from "../../src/web/analysis/shared/revision.ts";

/**
 * A lesson page is drawn from several requests. When the game is checked again, or its PGN
 * changes, while the page is open, a late answer describes another version of the game.
 * The page must drop it and load the game again, never draw the two together.
 */
const page = versionOf({ game: { pgnHash: "pgn-1" }, summary: { revision: "pgn-1:p:f:1:aaaa" } });
const never = async (promise: Promise<unknown>) => {
  const settled = vi.fn();
  void promise.then(settled, settled);
  await new Promise(resolve => setTimeout(resolve, 5));
  return settled.mock.calls.length === 0;
};

it("reads the version every analysis response carries", () => {
  // The scan and a streak row: the PGN plus the summary's revision.
  expect(versionIn({ state: "done", pgnHash: "pgn-1", summary: { revision: "r" } })).toEqual({ pgnHash: "pgn-1", revision: "r" });
  // A replay or a move's detail: both named outright. A preview has no revision.
  expect(versionIn({ ply: 3, pgnHash: "pgn-1", revision: "r" })).toEqual({ pgnHash: "pgn-1", revision: "r" });
  expect(versionIn({ ply: 3, pgnHash: "pgn-1", revision: null })).toEqual({ pgnHash: "pgn-1", revision: null });
  // The guess wraps its result.
  expect(versionIn({ status: "done", result: { pgnHash: "pgn-2", summary: null } })).toEqual({ pgnHash: "pgn-2", revision: null });
  // Progress, errors and a tried move name no version and are never dropped for it.
  for (const body of [{ state: "running", done: 1, total: 9 }, { status: "error", error: "x" }, { reply: null, win: 40 }, null, "text"]) {
    expect(versionIn(body)).toBeNull();
    expect(isStale(page, versionIn(body))).toBe(false);
  }
});

it("tells the same version from a new PGN, a new revision, and a review replacing a preview", () => {
  expect(isStale(page, { pgnHash: "pgn-1", revision: "pgn-1:p:f:1:aaaa" })).toBe(false);
  expect(isStale(page, { pgnHash: "pgn-2", revision: "pgn-2:p:f:1:aaaa" }), "a new PGN").toBe(true);
  expect(isStale(page, { pgnHash: "pgn-1", revision: "pgn-1:p:f:2:aaaa" }), "checked again").toBe(true);
  expect(isStale(page, { pgnHash: "pgn-1", revision: "pgn-1:p:f:1:bbbb" }), "rescored under the same revision").toBe(true);
  expect(isStale(page, { pgnHash: "pgn-1", revision: null }), "the bank is checking again: a preview").toBe(true);
  const preview = versionOf({ game: { pgnHash: "pgn-1" }, summary: null });
  expect(isStale(preview, { pgnHash: "pgn-1", revision: null })).toBe(false);
  expect(isStale(preview, { pgnHash: "pgn-1", revision: "pgn-1:p:f:1:aaaa" }), "the review finished").toBe(true);
});

it("drops a response from an old revision after the PGN changed, and reloads the game once", async () => {
  // The page opened on pgn-1. The scan was asked for, then the game was imported again with another PGN.
  const answers: Record<string, unknown> = {
    "moment/scan?game=g": { state: "done", pgnHash: "pgn-2", summary: { revision: "pgn-2:p:f:1:cccc" }, moves: [] },
    "moment/at?game=g&ply=4&replay=1": { ply: 4, pgnHash: "pgn-1", revision: "pgn-1:p:f:1:aaaa" },
    "moment/try": { reply: null, win: 40 },
  };
  const api = (async (path: string) => answers[path]) as Api;
  const reload = vi.fn();
  const guarded = guard(api, page, () => true, reload);

  // An answer of the page's own version passes through untouched.
  expect(await guarded("moment/at?game=g&ply=4&replay=1")).toBe(answers["moment/at?game=g&ply=4&replay=1"]);
  expect(reload).not.toHaveBeenCalled();

  // The scan is of the new PGN: the view that asked never hears of it, and the game is reloaded.
  expect(await never(guarded("moment/scan?game=g"))).toBe(true);
  expect(reload).toHaveBeenCalledTimes(1);

  // Once a reload is under way, nothing more reaches the old view: not even an answer of its own
  // version, which would be drawn next to nothing. And the reload is not asked for twice.
  expect(await never(guarded("moment/at?game=g&ply=4&replay=1"))).toBe(true);
  expect(await never(guarded("moment/scan?game=g"))).toBe(true);
  expect(reload).toHaveBeenCalledTimes(1);
});

it("drops answers and failures that arrive after the page moved on", async () => {
  let current = true;
  const reload = vi.fn();
  const ok = guard((async () => ({ ply: 1, pgnHash: "pgn-1", revision: "pgn-1:p:f:1:aaaa" })) as Api, page, () => current, reload);
  const failing = guard((async () => { throw new Error("offline"); }) as Api, page, () => current, reload);
  await expect(failing("moment/scan")).rejects.toThrow("offline");
  current = false;
  expect(await never(ok("moment/at"))).toBe(true);
  expect(await never(failing("moment/scan")), "no error painted over the next page").toBe(true);
  expect(reload).not.toHaveBeenCalled();
});

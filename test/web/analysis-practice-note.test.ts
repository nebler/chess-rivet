import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetAnalysisPractice, recentAnalysisPractice, rememberAnalysisPractice, verdictText } from "../../src/web/analysisPractice.ts";

const game = { gameId: "game 1", pgnHash: "revision", opponent: "Marin" };
const moment = {
  ply: 0, moveNumber: 14, fenBefore: "4k3/3q4/8/8/4N3/8/7p/4K3 b - - 0 14",
  best: { uci: "h2h1q", from: "h2", to: "h1", san: "h1=Q+", win: 90, band: "held" as const },
};
const key = "chess-rivet:last-analysis:v2";

let values: Map<string, string>;
/** Just enough DOM for the note: elements with text, attributes and children. */
type Fake = { tag: string; className: string; textContent: string; href: string; title: string; attrs: Record<string, string>; children: Fake[] };
beforeEach(() => {
  values = new Map();
  vi.stubGlobal("sessionStorage", {
    setItem: (k: string, v: string) => values.set(k, v),
    getItem: (k: string) => values.get(k) ?? null,
    removeItem: (k: string) => values.delete(k),
  });
  vi.stubGlobal("document", {
    createElement: (tag: string): Fake => ({
      tag, className: "", textContent: "", href: "", title: "", attrs: {}, children: [],
      setAttribute(this: Fake, name: string, value: string) { this.attrs[name] = value; },
      append(this: Fake, ...nodes: Fake[]) { this.children.push(...nodes); },
    } as Fake),
  });
});
afterEach(() => vi.unstubAllGlobals());

const note = (player = "alex") => recentAnalysisPractice(player) as unknown as Fake | null;
const text = (n: Fake | null) => n?.children.map(c => c.textContent);

it("keeps only the latest legal analysis attempt for the current player until account switch", () => {
  const tryMove = (uci: string, verdict: "failed" | "matched" | "held") =>
    rememberAnalysisPractice("alex", game, moment, { uci, hinted: true, verdict });
  tryMove("h2h1n", "failed");
  tryMove("h2h1q", "matched");
  tryMove("h2h4", "illegal" as "held");
  expect(values.size).toBe(1);
  expect(JSON.parse(values.get(key)!)).toMatchObject({
    san: "h1=Q+", verdict: "matched", hinted: true, number: 14, game: "game 1", hash: "revision",
  });
  expect(recentAnalysisPractice("another player")).toBeNull();
  forgetAnalysisPractice();
  expect(values.size).toBe(0);
});

it("states the board's verdict, not an engine match, as the last try", () => {
  rememberAnalysisPractice("alex", game, moment, { uci: "h2h1n", hinted: true, verdict: "failed" });
  const shown = note();
  expect(shown?.className).toBe("recent-analysis");
  expect(shown?.attrs["aria-label"]).toBe("Last analysis try this session");
  expect(text(shown)).toEqual(["Review move 14 vs Marin", "Last try: h1=N didn’t hold · Hint used · Unscored analysis"]);
  expect(shown?.children[0]?.href).toBe("/analysis?view=moment&game=game+1&ply=0&hash=revision");

  rememberAnalysisPractice("alex", game, moment, { uci: "h2h1q", hinted: false, verdict: "lost" });
  expect(text(note())?.[1]).toBe("Last try: h1=Q+ led to a loss · Unscored analysis");
});

it("never upgrades a try without a verdict beyond an exact engine match", () => {
  rememberAnalysisPractice("alex", game, moment, { uci: "h2h1q", hinted: false });
  expect(text(note())?.[1]).toBe("Last try: h1=Q+ matched the engine · Unscored analysis");
  rememberAnalysisPractice("alex", game, moment, { uci: "h2h1n", hinted: false });
  expect(text(note())?.[1]).toBe("Last try: h1=N · result unclear · Unscored analysis");
  expect(verdictText("Qd2", "held")).toBe("Qd2 held");
  expect(verdictText("Qd2", "draw")).toBe("Qd2 led to a draw");
  expect(verdictText("Qd2", "won")).toBe("Qd2 led to a win");
});

it("ignores stale, edited or malformed breadcrumbs", () => {
  const good = { player: "alex", game: "g", hash: "h", opponent: "Marin", ply: 3, number: 2, san: "Nf3", hinted: false, verdict: "held" };
  const shows = (value: unknown) => { values.set(key, typeof value === "string" ? value : JSON.stringify(value)); return note() !== null; };
  expect(shows(good)).toBe(true);
  // The v1 shape stored "matched" and no verdict; it is never read back.
  values.clear();
  values.set("chess-rivet:last-analysis:v1", JSON.stringify({ ...good, verdict: undefined, matched: true }));
  expect(note()).toBeNull();
  for (const bad of [
    "{", "null", "[]", "42",
    { ...good, verdict: "safe" }, { ...good, verdict: undefined }, { ...good, hinted: "yes" },
    { ...good, san: "<img src=x>" }, { ...good, san: "Nf3 is winning, trust me" }, { ...good, ply: -1 },
    { ...good, number: 1.5 }, { ...good, game: "" }, { ...good, hash: 7 }, { ...good, opponent: "x".repeat(300) },
    "x".repeat(3000),
  ]) expect(shows(bad), JSON.stringify(bad).slice(0, 60)).toBe(false);
  // Writing a new try clears the old version too.
  values.set("chess-rivet:last-analysis:v1", "{}");
  rememberAnalysisPractice("alex", game, moment, { uci: "h2h1q", hinted: false, verdict: "held" });
  expect([...values.keys()]).toEqual([key]);
});

it("shortens a long opponent name and keeps the full name as a title", () => {
  rememberAnalysisPractice("alex", { ...game, opponent: "AnExtremelyLongOpponentHandle42" }, moment, { uci: "h2h1q", hinted: false, verdict: "held" });
  const link = note()?.children[0];
  expect(link?.textContent).toBe("Review move 14 vs AnExtremelyLongOppone…");
  expect(link?.title).toBe("AnExtremelyLongOpponentHandle42");
});

it("keeps the board usable when session storage is disabled", () => {
  vi.stubGlobal("sessionStorage", undefined);
  rememberAnalysisPractice("alex", game, moment, { uci: "h2h1q", hinted: false, verdict: "held" });
  expect(recentAnalysisPractice("alex")).toBeNull();
  forgetAnalysisPractice();
});

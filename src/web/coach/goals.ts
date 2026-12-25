import type { Level } from "../../domain/level.ts";
import type { GameOutcome } from "../../domain/types.ts";
import type { Occurrence } from "./insight.ts";

/**
 * The player's goals. Each one owns the ideas found in their games, the set positions of one course topic
 * and the guided studies that teach it. Listed in the order they win games for a beginner; `goalWeight` has
 * the order for the other levels, and what the player's own games prove comes before both.
 */
export interface Goal {
  id: "wing" | "convert" | "endgame" | "finish";
  name: string;
  note: string;
  concepts: readonly string[];
  /** Course topic index: set positions. */
  topic: number;
  /** Chapter ids: guided studies. */
  studies: readonly string[];
}
export const goals: readonly Goal[] = [
  {
    id: "convert",
    name: "Keep your pieces",
    note: "Take what’s free, keep what you have",
    concepts: [
      "free-piece",
      "forking-check",
      "moved-into-attack",
      "abandoned-guard",
      "left-hanging",
    ],
    topic: 3,
    studies: ["tempo", "clearance"],
  },
  {
    id: "finish",
    name: "Finish the win",
    note: "Find mate and avoid stalemate",
    concepts: ["stalemate-check", "mate-in-one"],
    topic: 1,
    studies: ["back-rank", "block"],
  },
  {
    id: "endgame",
    name: "Endgames",
    note: "When to move the king or push a pawn",
    concepts: [
      "opposition",
      "catch-the-pawn",
      "unstoppable-pawn",
      "create-passed-pawn",
      "rook-behind-passer",
      "endgame-checklist",
      "seventh-rank",
      "passer-timing",
    ],
    topic: 2,
    studies: ["entry", "race"],
  },
  {
    id: "wing",
    name: "Pushing pawns",
    note: "When to push, and what can hit back",
    concepts: ["supported-entry", "central-break"],
    topic: 0,
    studies: ["rook-lift", "push", "pause"],
  },
];
/** What a level folds away under "More guides": still too early, or far too easy unless the games say otherwise. */
export function setAside(level: Level): { goal: Goal["id"]; studies: ReadonlySet<string>; label: string } {
  // Pawn breaks, rook lifts and opposition come after hanging pieces, forks and simple mates.
  return level < 2 ? { goal: "wing", studies: new Set(["entry"]), label: "More guides · for later" }
    : { goal: "finish", studies: new Set(level === 3 ? ["race"] : []), label: "More guides" };
}
export const goalOf = (concept: string) => goals.find((g) => g.concepts.includes(concept));

// The game itself proves these: the stalemate happened, the mate in one was on the board.
const provenByGame = new Set(["stalemate-check", "mate-in-one"]);
/**
 * What a position shows about the player. Only a miss the engine or the game record proves is
 * "confirmed". An example is a real position to practise and never evidence of a weakness.
 */
export function evidenceOf(item: Pick<Occurrence, "outcome" | "concept" | "check">) {
  if (item.outcome === "missed") return item.check?.counted || provenByGame.has(item.concept) ? "confirmed" : "missed";
  return item.outcome;
}
type Spotlike = { item: Pick<Occurrence, "id" | "outcome" | "concept" | "check">; game: { timeClass: string | null; result?: GameOutcome } };
/**
 * A proven mistake worth a lesson at this level. A stronger player who missed the quickest mate and won
 * all the same lost nothing by it.
 */
export function costly(s: Spotlike, level: Level) {
  return evidenceOf(s.item) === "confirmed" && !(level >= 2 && s.item.concept === "mate-in-one" && s.game.result === "win");
}
/**
 * Ranks a position for the next lesson. Unseen first; a confirmed miss beats any example. A piece left
 * for free comes before an endgame plan even while the engine still has to check it.
 */
const goalWeight: Record<Level, Record<Goal["id"], number>> = {
  0: { convert: 14, finish: 8, endgame: 2, wing: 0 },
  1: { convert: 13, finish: 8, endgame: 5, wing: 1 },
  2: { convert: 9, finish: 3, endgame: 8, wing: 5 },
  3: { convert: 6, finish: 1, endgame: 9, wing: 7 },
};
/** The level an idea is for. One level up it is still useful; from two up only a mistake brings it back. */
const ideaLevel: Record<string, Level> = {
  "forking-check": 1, "abandoned-guard": 1, "catch-the-pawn": 1, "unstoppable-pawn": 1, opposition: 1,
  "create-passed-pawn": 2, "rook-behind-passer": 2, "seventh-rank": 2, "supported-entry": 2, "doubled-rooks": 2, "rook-open-file": 2,
  "endgame-checklist": 3, "passer-timing": 3, "central-break": 3,
  // Set positions and guided studies.
  tempo: 1, clearance: 1, "back-rank": 1, race: 1, block: 2, entry: 2, "rook-lift": 2, push: 2, pause: 3, counter: 3,
};
export const tooEasy = (idea: string, level: Level) => level - (ideaLevel[idea] ?? 0) >= 2;
export function spotRank(s: Spotlike, seen: boolean, level: Level = 0) {
  const evidence = evidenceOf(s.item);
  const weight = evidence === "confirmed" && !costly(s, level) ? 2 : { confirmed: 12, missed: 8, found: 3, example: 2 }[evidence];
  const goal = goalOf(s.item.concept);
  return (seen ? 0 : 40) + weight + (goal ? goalWeight[level][goal.id] : 0) + (s.game.timeClass === "blitz" ? 2 : 0) -
    (weight < 12 && tooEasy(s.item.concept, level) ? 10 : 0);
}
/** Which goal to list first: the mistakes in the games, then what decides games at this level. */
export function goalRank(goal: Goal["id"], spots: Spotlike[], level: Level) {
  return 3 * spots.filter(s => costly(s, level)).length + spots.filter(s => evidenceOf(s.item) === "missed").length + goalWeight[level][goal];
}
export function goalsFor(level: Level) {
  return [...goals].sort((a, b) => goalWeight[level][b.id] - goalWeight[level][a.id]);
}
const RECENT_TRIES = 8;
/**
 * The rating says where to start. First answers without help move it from there: a low blitz rating can hide
 * a good eye. `tries` are first answers to unseen positions, newest first.
 */
export function guideLevel(start: Level, tries: readonly boolean[]): Level {
  const recent = tries.slice(0, RECENT_TRIES), clean = recent.filter(Boolean).length / recent.length;
  if (recent.length < 4) return start;
  return Math.max(0, Math.min(3, start + (clean >= 0.85 ? 1 : clean <= 0.3 ? -1 : 0))) as Level;
}
/** Counts per goal, in words a player can check against their games. */
export function tally(spots: Spotlike[], level: Level = 0) {
  const n = { confirmed: 0, missed: 0, found: 0, example: 0, blitz: 0 };
  for (const s of spots) {
    const evidence = evidenceOf(s.item);
    // A slip that cost nothing is one more position to practise, not a mistake to hold against them.
    if (evidence === "confirmed" && !costly(s, level)) continue;
    n[evidence]++;
    if (s.game.timeClass === "blitz" && evidence === "confirmed") n.blitz++;
  }
  return { ...n, total: spots.length };
}
const plural = (n: number, one: string, many = one + "s") => n + " " + (n === 1 ? one : many);
/** One line of evidence. Never calls an example a miss. */
export function evidenceLine(t: ReturnType<typeof tally>) {
  const parts: string[] = [];
  if (t.confirmed) parts.push(plural(t.confirmed, "mistake"));
  if (t.missed) parts.push(plural(t.missed, "missed chance"));
  if (t.found) parts.push(plural(t.found, "chance found", "chances found"));
  parts.push(plural(t.total, "position"));
  return parts.join(" · ");
}
/** Why the lead lesson was chosen, from the evidence of its idea in the player's games. Empty when there is no more to it than being theirs. */
export function whyLine(spots: Spotlike[], level: Level = 0) {
  const t = tally(spots, level);
  const goal = spots[0] && goalOf(spots[0].item.concept);
  const aim = goal ? " · " + goal.name : "";
  if (t.confirmed)
    return plural(t.confirmed, "mistake") + " like this in your games" +
      (t.blitz ? ", " + t.blitz + " in blitz" : "") + aim;
  if (t.missed) return plural(t.missed, "missed chance") + " like this in your games" + aim;
  return "";
}

import type { Occurrence } from "./insight.ts";

/**
 * The player's stated goals, as a ~500 blitz London player. Each goal owns the ideas found in their
 * games, the set positions of one course topic and the guided studies that teach it. In the order they
 * win games at this level: loose pieces decide most of them, endgame plans few.
 */
export interface Goal {
  id: "london" | "convert" | "endgame" | "finish";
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
    id: "london",
    name: "London wing pawns",
    note: "When to push, and what can hit back",
    concepts: ["supported-entry", "central-break"],
    topic: 0,
    studies: ["rook-lift", "push", "pause"],
  },
];
/** Pawn breaks, rook lifts and opposition come after hanging pieces, forks and simple mates. */
export const laterGoal: Goal["id"] = "london";
export const laterStudies: ReadonlySet<string> = new Set(["entry"]);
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
type Spotlike = { item: Pick<Occurrence, "id" | "outcome" | "concept" | "check">; game: { timeClass: string | null } };
/**
 * Ranks a position for the next lesson. Unseen first; a confirmed miss beats any example. A piece left
 * for free comes before an endgame plan even while the engine still has to check it.
 */
const goalWeight: Record<Goal["id"], number> = { convert: 14, finish: 8, endgame: 2, london: 0 };
export function spotRank(s: Spotlike, seen: boolean) {
  const weight = { confirmed: 12, missed: 8, found: 3, example: 2 }[evidenceOf(s.item)];
  const goal = goalOf(s.item.concept);
  return (seen ? 0 : 40) + weight + (goal ? goalWeight[goal.id] : 0) + (s.game.timeClass === "blitz" ? 2 : 0);
}
/** Counts per goal, in words a player can check against their games. */
export function tally(spots: Spotlike[]) {
  const n = { confirmed: 0, missed: 0, found: 0, example: 0, blitz: 0 };
  for (const s of spots) {
    n[evidenceOf(s.item)]++;
    if (s.game.timeClass === "blitz" && evidenceOf(s.item) === "confirmed") n.blitz++;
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
/** Why the lead lesson was chosen, from the evidence of its idea in the player's games. */
export function whyLine(spots: Spotlike[]) {
  const t = tally(spots);
  const goal = spots[0] && goalOf(spots[0].item.concept);
  const aim = goal ? " · Goal: " + goal.name : "";
  if (t.confirmed)
    return "Why this next · " + plural(t.confirmed, "mistake") + " in your games" +
      (t.blitz ? ", " + t.blitz + " in blitz" : "") + aim;
  if (t.missed) return "Why this next · " + plural(t.missed, "missed chance") + " in your games" + aim;
  if (t.found) return "Why this next · a real chance from " + plural(t.found, "game") + aim;
  return "Why this next · a practice position from your games" + aim;
}

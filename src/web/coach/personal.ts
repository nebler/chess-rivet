import { Chess, type Move, type Square } from "chess.js";
import type { Insight, Occurrence } from "./insight.ts";
import type { Evidence } from "./scan.ts";
import type { Level } from "../../domain/level.ts";
import { costly, spotRank } from "./goals.ts";
/** Which positions the learner has opened before, tested or taught. */
type Visited = { has(id: string): boolean };

export function matingNet(move: Move, ply: number): Insight {
  const b = new Chess(move.before);
  const mates = b.moves({ verbose: true }).filter((m) => m.san.endsWith("#"));
  const finish = mates.find((m) => m.san === move.san) ?? mates[0]!;
  const enemy = b.turn() === "w" ? "b" : "w";
  const king = b.findPiece({ color: enemy, type: "k" })[0]!;
  b.move(finish.san);
  const blocked: Square[] = [],
    covered: Square[] = [];
  for (const file of "abcdefgh")
    for (let rank = 1; rank <= 8; rank++) {
      const sq = (file + rank) as Square;
      if (Math.max(Math.abs(file.charCodeAt(0) - king.charCodeAt(0)), Math.abs(rank - Number(king[1]))) !== 1)
        continue;
      if (b.get(sq)?.color === enemy) blocked.push(sq);
      else covered.push(sq);
    }
  return {
    concept: "mate-in-one",
    ply,
    fen: move.before,
    title: "Close every escape",
    question: "Where can one of your pieces land to give checkmate?",
    answers: [...new Set(mates.map((m) => m.to))],
    hint: "Look for a check from " + finish.from + ". Can they capture, block or run?",
    why:
      "One mating move is " +
      finish.san +
      " from " +
      finish.from +
      ". Look at the squares around the king on " +
      king +
      " before the check.",
    habit:
      "Before chasing material, test a check against all three defenses. Can they run, block or capture?",
    steps: [
      {
        san: finish.san,
        marks: [...covered, ...blocked.map((s) => "!" + s)],
        text:
          (blocked.length ? "Their own pieces block " + blocked.join(", ") + ". " : "") +
          (covered.length ? "Your pieces cover " + covered.join(", ") + ". " : "") +
          "There’s no legal capture or block.",
      },
    ],
    outcome: move.san.endsWith("#") ? "found" : "missed",
  };
}

export function occurrence(item: Insight, moves: Move[], hash: string): Occurrence {
  let recorded = 0;
  while (recorded < item.steps.length && moves[item.ply + recorded]?.san === item.steps[recorded]!.san)
    recorded++;
  return {
    ...item,
    id: ["spot", item.concept, hash, item.ply].join(":"),
    played: moves[item.ply]!.san,
    recorded,
    alternative: recorded < item.steps.length ? (moves[item.ply + recorded]?.san ?? null) : null,
  };
}

// The title of a worked line can contain the answer. Keep it off the test picker.
const topics: Record<string, string> = {
  "supported-entry": "Two ways into the attack",
  "mate-in-one": "Close every escape",
  "free-piece": "Spot a loose piece",
  "forking-check": "Find a double attack",
  "moved-into-attack": "Check the landing square",
  "abandoned-guard": "What did that piece guard?",
  "left-hanging": "Notice their threat",
  "doubled-rooks": "Coordinate your rooks",
  "rook-open-file": "Find an open file",
  "unstoppable-pawn": "Race to promotion",
  "catch-the-pawn": "Can the king catch up?",
  "create-passed-pawn": "Make a passed pawn",
  "rook-behind-passer": "Support the runner",
  opposition: "Keep their king out",
  "endgame-checklist": "Threat, push or improve?",
  "seventh-rank": "Rook on their second rank",
  "passer-timing": "Push now or prepare?",
  "stalemate-check": "Can you finish the win?",
  "central-break": "Watch the center",
};
export const topic = (i: Insight) => topics[i.concept] ?? "Read the position";
export type Spot = { game: Evidence; item: Occurrence };
export const placement = (s: Spot) => s.item.fen.split(" ").slice(0, 4).join(" ");
export function groupSpots(games: Evidence[], attempts: Visited, level: Level = 0) {
  const groups = new Map<string, Spot[]>();
  for (const game of games)
    for (const item of game.insights) {
      const group = groups.get(item.concept) ?? [];
      group.push({ game, item });
      groups.set(item.concept, group);
    }
  const rank = (s: Spot) => spotRank(s, attempts.has(s.item.id), level);
  // Rotate to a new topic once the learner has practised a group. A pattern missed in more than
  // one game is stronger evidence than a single miss.
  function priority(group: Spot[]) {
    const tried = group.filter((s) => attempts.has(s.item.id)).length;
    const misses = group.filter((s) => level < 2 ? s.item.outcome === "missed" : costly(s, level)).length;
    return rank(group[0]!) - Math.min(10, 3 * tried) + 2 * Math.min(level < 2 ? 3 : 6, Math.max(0, misses - 1));
  }
  return [...groups.values()]
    .map((group) => group.sort((a, b) => rank(b) - rank(a)))
    .sort(
      (a, b) =>
        // Rotate ideas within the same evidence tier. Keep an unseen proven miss ahead of examples.
        Number(!attempts.has(b[0]!.item.id) && costly(b[0]!, level)) -
          Number(!attempts.has(a[0]!.item.id) && costly(a[0]!, level)) ||
        priority(b) - priority(a) ||
        b.filter((s) => s.item.outcome === "missed").length -
          a.filter((s) => s.item.outcome === "missed").length ||
        b.length - a.length,
    );
}
export function another(group: Spot[], spot: Spot, attempts: Visited) {
  return group.find(
    (s) => !attempts.has(s.item.id) && s.game.gameId !== spot.game.gameId && placement(s) !== placement(spot),
  );
}

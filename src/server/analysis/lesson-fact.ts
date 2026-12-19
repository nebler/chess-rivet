import { isCounted, type GameSheet, type MoveFact } from "../../domain/game-sheet.ts";
import type { GameInsight, MomentRecord } from "../../domain/types.ts";
import type { Finding } from "./moment-story.ts";
import { smallCost } from "../../web/vocab.ts";

/**
 * One fact, two pages. A move chosen for practice, or a short mate passed over, is explained
 * from the sheet's `moveFact` on every ply: Review's note and the Analysis finding say the same
 * thing whether the move leads the page or is the second lesson of the game.
 */
export interface FactMove {
  readonly moveNumber: number;
  readonly san: string;
  /** The better move, SAN. */
  readonly best: string;
  /** The owner's win chance before and after the move. */
  readonly before: number;
  readonly after: number;
}

const RULE = "Look for your own checks, captures and threats before you commit.";

/** Review's sentence under the move. */
export function factNote(fact: MoveFact, m: FactMove): string {
  if (fact.kind === "slower-mate") return `Still wins. ${m.best} mates sooner: mate in ${fact.best} instead of ${fact.played}.`;
  if (fact.kind === "missed-mate") return `Misses mate in ${fact.best} with ${m.best}.`;
  return `${m.best} was stronger. Your win chance was ${m.before}% before and ${m.after}% after ${m.san}.`;
}

/**
 * The Analysis finding for the same move. A finding that names a concrete loss (a piece, a mate
 * against you) is kept: only the two general ones, "kept your chances" and "dropped your win
 * chance", give way to the fact.
 */
export function factFinding(finding: Finding, fact: MoveFact | null | undefined, m: FactMove | null): Finding {
  if (!fact || !m) return finding;
  const general = finding.kind === "held" || finding.kind === "drop";
  if (fact.kind === "slower-mate" && general) return { ...finding,
    headline: `On move ${m.moveNumber}, ${m.san} still wins, but ${m.best} mates sooner.`,
    because: `${m.best} is mate in ${fact.best}. After ${m.san} it takes ${fact.played} moves.`,
    rule: RULE };
  if (fact.kind === "missed-mate" && general) return { ...finding,
    headline: fact.best === 1 ? `On move ${m.moveNumber}, ${m.best} was checkmate.`
      : `On move ${m.moveNumber}, ${m.best} forced checkmate in ${fact.best}.`,
    because: `You played ${m.san}. Your win chance was ${m.before}% before and ${m.after}% after.`,
    rule: RULE };
  if (fact.kind === "stronger" && finding.kind === "held") return { ...finding,
    headline: `On move ${m.moveNumber}, ${m.best} was stronger than ${m.san}.`,
    because: `Your win chance was ${m.before}% before and ${m.after}% after.`,
    rule: RULE };
  return finding;
}

/**
 * The bank stores "X lets the win slip" for every thrown-win lesson, and a "thrown-win" takeaway
 * with it. When the sheet does not count the move as a mistake and no tablebase proves the win
 * was lost, that is an engine preference: the win chance moved a few points (vocab `smallCost`). The stored words are
 * corrected on the way out, so the report never says a win was lost under a move graded good.
 * The lesson and its conversion evidence are untouched: the position is still practised.
 */
export function withoutUnprovenSlips<T extends {
  readonly moments: readonly MomentRecord[];
  readonly practiceMoments?: readonly MomentRecord[];
  readonly insights: readonly GameInsight[];
}>(body: T, sheet: GameSheet | null): T {
  if (!sheet) return body;
  const unproven = new Map<number, string>();
  for (const moment of body.moments) {
    const move = sheet.moves[moment.ply];
    if (moment.kind !== "thrown-win" || moment.evidence.conversion?.source === "tablebase" || !move || isCounted(move.grade)) continue;
    unproven.set(moment.ply, smallCost(move.san, move.before, move.after));
  }
  // A takeaway built before the rule changed can also point at a move that is no lesson at all.
  for (const insight of body.insights) {
    const move = insight.kind === "thrown-win" && insight.ply !== undefined ? sheet.moves[insight.ply] : undefined;
    const proven = body.moments.some(m => m.ply === insight.ply && m.kind === "thrown-win" && m.evidence.conversion?.source === "tablebase");
    if (move && !isCounted(move.grade) && !proven && !unproven.has(move.ply)) {
      unproven.set(move.ply, smallCost(move.san, move.before, move.after));
    }
  }
  if (!unproven.size) return body;
  const reword = (text: string, ply: number) => {
    const move = sheet.moves[ply]!;
    return text.replace(`${move.san} lets the win slip.`, unproven.get(ply)!);
  };
  const moment = (m: MomentRecord): MomentRecord => !unproven.has(m.ply) || !m.evidence.explanation ? m
    : { ...m, evidence: { ...m.evidence, explanation: m.evidence.explanation.map(text => reword(text, m.ply)) } };
  return {
    ...body,
    moments: body.moments.map(moment),
    ...(body.practiceMoments && { practiceMoments: body.practiceMoments.map(moment) }),
    insights: body.insights.map((insight): GameInsight => insight.kind !== "thrown-win" || insight.ply === undefined || !unproven.has(insight.ply) ? insight
      : { ...insight, kind: "game-summary", explanation: insight.explanation.includes("lets the win slip.") ? reword(insight.explanation, insight.ply) : unproven.get(insight.ply)! }),
  };
}

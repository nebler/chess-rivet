import { Chess, type Square } from "chess.js";
import { capturesAlong, pieceName, type Finding, type LineStep } from "./moment-story.ts";
import type { Cost, Focus } from "./story.ts";
import { LINE, type MaterialFact } from "../../domain/material-fact.ts";

const value = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

export function focusAndCost(
  fenBefore: string, fenAfter: string, line: readonly LineStep[], finding: Finding,
  before: number, after: number, mateIn: number | null,
  /** The move's material fact, or null for none. Given, the piece named here is one the fact names. */
  material?: MaterialFact | null,
): { focus: Focus; cost: Cost } {
  const board = new Chess(fenAfter);
  const opponent = board.turn();
  const owner = opponent === "w" ? "b" : "w";
  const mateAt = line.findIndex((step) => step.san.endsWith("#") && new Chess(step.fen).turn() === owner);
  if (mateAt >= 0 || finding.kind === "mate") {
    const mating = line[mateAt];
    const end = mating ? new Chess(mating.fen) : board;
    const king = end.board().flat().find((p) => p?.color === owner && p.type === "k")!;
    const blocked: Square[] = [];
    if (mating) {
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const file = king.square.charCodeAt(0) + dx;
        const rank = Number(king.square[1]) + dy;
        if ((dx || dy) && file >= 97 && file <= 104 && rank >= 1 && rank <= 8) {
          blocked.push(`${String.fromCharCode(file)}${rank}` as Square);
        }
      }
    }
    return {
      focus: { kind: "mate", target: { square: king.square, type: "k" },
        attackers: end.attackers(king.square, opponent), guards: [], move: mating ?? null, blocked, stillThere: false },
      cost: { kind: "mate", piece: null, at: mateAt, text: mating
        ? `${mating.san} checkmates you.`
        : `They can force checkmate in ${mateIn} moves.` },
    };
  }
  // Count material exactly as the headline does (moment-story.ts): the owner's move and the
  // next four half-moves, so the piece named here is one the headline names too, and a trade
  // the owner's move started is not called a loss.
  const shared = material !== undefined;
  const { captures } = capturesAlong(fenAfter, line.slice(0, shared ? LINE : 4).map((step) => step.uci));
  const lost = captures.filter((capture) => capture.by === opponent)
    .sort((a, b) => value[b.type] - value[a.type]);
  // With the fact, a piece that was only traded (queen for queen) is never "the piece you lose".
  const capture = shared ? lost.find((item) => material?.lost.some((piece) => piece.type === item.type)) : lost[0];
  const theirs = (fen: string) => new Chess(fen).board().flat()
    .reduce((sum, piece) => sum + (piece && piece.color === opponent && piece.type !== "k" ? value[piece.type] : 0), 0);
  const tookFirst = Math.max(0, theirs(fenBefore) - theirs(fenAfter));
  const net = captures.reduce((sum, item) => sum + value[item.type] * (item.by === opponent ? 1 : -1), 0) - tookFirst;
  if (capture && (shared || net > 0 || ["ignored-threat", "moved-into", "removed-guard", "material"].includes(finding.kind))) {
    const { square, type } = capture;
    // An immediate capture can open the attack that wins a more valuable piece later.
    const attack = lost.find((item) => item.ply === 0) ?? capture;
    const attackingStep = line[attack.ply]!;
    const target = attack.square;
    const attackers = board.attackers(target, opponent);
    const guards = board.attackers(target, owner);
    const underGuarded = (position: Chess) => {
      const by = position.attackers(target, opponent);
      const guard = position.attackers(target, owner);
      return by.length > 0 && (!guard.length || by.length > guard.length
        || by.some((from) => value[position.get(from)!.type] < value[attack.type]));
    };
    const previous = new Chess(fenBefore);
    const stillThere = attack.ply === 0 && previous.get(target)?.color === owner
      && previous.get(target)?.type === attack.type && underGuarded(previous) && underGuarded(board);
    return {
      focus: { kind: "capture", target: { square: attackingStep.to, type: attack.type }, attackers, guards, move: attackingStep, blocked: [], stillThere },
      cost: { kind: "piece", piece: { square, type }, at: capture.ply, text: `You lose the ${pieceName(type)} on ${square}.` },
    };
  }
  return {
    focus: { kind: "none", target: null, attackers: [], guards: [], move: null, blocked: [], stillThere: false },
    cost: { kind: "position", piece: null, at: -1, text: `Your win chance went from ${before}% to ${after}%.` },
  };
}

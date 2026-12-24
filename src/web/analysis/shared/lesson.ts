import { captureExchange, passPosition } from "../../../domain/threats.ts";
import { canTradeAttacker, profitableCapture, threatenedSquares } from "../../recapture.ts";
import type { PracticeVerdict } from "../../analysisPractice.ts";
import { Chess, type Color, type Move, type PieceSymbol, type Square } from "chess.js";
import type { MomentReplay } from "../../../server/analysis/moment.ts";
import { PIECE, plainMove } from "../../moveCaption.ts";
import { forcedLine } from "./coaching.ts";

/** Each cue describes pieces in this frame, never a later position from a variation. */
export interface Cue {
  text: string;
  tone: "threat" | "good" | "played";
  from?: Square | undefined;
  /** A threatened move: draw only from → via on this frame's board and ring the targets where they stand. */
  via?: Square | undefined;
  targets: Square[];
}
export interface Frame {
  fen: string;
  move?: Move;
  title: string;
  cue: Cue;
}

export function immediate(board: Chess, move: Move, owner: Color): Cue {
  const tone = move.color === owner ? "good" : "threat";
  const side = move.color === owner ? "their" : "your";
  const pieces = board.board().flat().filter(p => p !== null).filter(p => p.color !== move.color);
  const king = pieces.find(p => p.type === "k")!;
  if (board.isCheckmate()) return { text: move.color === owner ? "Checkmate. They have no legal reply." : "Checkmate. You have no legal reply.",
    tone, from: board.attackers(king.square, move.color)[0], targets: [king.square] };
  if (board.isDraw()) return { text: "The position is drawn.", tone, targets: [] };
  const threats = threatenedSquares(board, move);
  const major = pieces.filter(p => "kqr".includes(p.type) && threats.has(p.square))
    .sort((a, b) => "kqr".indexOf(a.type) - "kqr".indexOf(b.type));
  const [a, b] = major;
  if (a && b && !canTradeAttacker(board, move.to)) {
    const pair = a.type === b.type ? "both " + side + " " + PIECE[a.type] + "s" : side + " " + PIECE[a.type] + " and " + PIECE[b.type];
    return { text: "A fork. The " + PIECE[move.promotion ?? move.piece] + " attacks " + pair + " at once.",
      tone, from: move.to, targets: [a.square, b.square] };
  }
  if (board.isCheck()) {
    const replies = board.moves({ verbose: true });
    const only = replies.length === 1 ? replies[0]!.san : null;
    const text = move.color === owner
      ? (only ? "Check. Their only legal reply is " + only + "." : "They must get out of check.")
      : (only ? "Check. Your only legal reply is " + only + "." : "You must get out of check.");
    return { text, tone, from: board.attackers(king.square, move.color)[0], targets: [king.square] };
  }
  if (a) return { text: "The " + PIECE[move.promotion ?? move.piece] + " now attacks " + side + " " + PIECE[a.type] + ".",
    tone, from: move.to, targets: [a.square] };
  if (move.captured && move.color !== owner) {
    const response = board.moves({ verbose: true }).find(m => m.to === move.to && m.captured);
    if (response) return {
      text: "Your " + PIECE[response.piece] + " on " + response.from + " can take back.",
      tone: "good", from: response.from, targets: [move.to],
    };
    return { text: "You can’t take the " + PIECE[move.promotion ?? move.piece] + " back right away.",
      tone, targets: [move.to] };
  }
  return { text: "", tone, targets: [] };
}

/** Explain only a difference we can verify against the exact first engine reply. */
function compare(d: MomentReplay, board: Chess, move: Move): Cue {
  const cue = immediate(board, move, move.color);
  if (board.isGameOver()) return cue;
  // A forced line through the only legal reply explains itself from the real positions.
  const forced = forcedLine([d.fenPrev, d.fenBefore].filter((fen): fen is string => Boolean(fen)), board, move);
  if (forced) return forced;
  const first = d.punish.line[0];
  if (!first) return cue;
  const after = new Chess(d.fenAfter);
  const reply = after.move(first.uci);
  const same = board.moves({ verbose: true, square: reply.from }).find(m => m.lan === reply.lan);
  const target = reply.to;
  if (move.to === reply.from && move.captured) {
    return { text: "You take the " + PIECE[move.captured] + " before it can move to " + target + ".",
      tone: "good", targets: [move.to] };
  }
  if (!same && board.isCheck()) {
    return { ...cue, text: "They must answer the check. Their " + PIECE[reply.piece] + " can’t play to " + target + " now." };
  }
  // Test the same fork in both positions. A check may still work after the
  // alternative, even though the second target has escaped.
  if (same && after.attackers(move.from, reply.color).includes(target)
    && after.get(move.from)?.type === move.piece && immediate(after, reply, move.color).targets.length > 1) {
    const response = new Chess(same.after);
    if (!response.attackers(move.to, reply.color).includes(target) && response.get(move.to)?.color === move.color) {
      return { text: "From " + target + ", their " + PIECE[reply.promotion ?? reply.piece] + " can no longer attack your " + PIECE[move.piece] + ".",
        tone: "good", targets: [move.to] };
    }
  }
  if (reply.captured && !reply.isEnPassant()) {
    if (move.from === target && move.piece === reply.captured) {
      return { text: "Your " + PIECE[move.piece] + " leaves " + target + " before the capture.", tone: "good", targets: [move.to] };
    }
    const kept = board.get(target);
    if (kept?.color === move.color && kept.type === reply.captured) {
      if (!same) return { text: "Their " + PIECE[reply.piece] + " can no longer take your " + PIECE[kept.type] + " on " + target + ".",
        tone: "good", targets: [target] };
      const recapture = (position: Chess) => position.moves({ verbose: true }).filter(m => m.to === target && m.captured);
      const response = new Chess(same.after);
      const guard = recapture(response)[0];
      if (guard && !recapture(after).length) return {
        text: "If they take on " + target + ", your " + PIECE[guard.piece] + " on " + guard.from + " can take back.",
        tone: "good", from: guard.from, targets: [target],
      };
    }
  }
  if (reply.san.endsWith("#") && (!same || !same.san.endsWith("#"))) {
    return { text: "The " + PIECE[reply.piece] + " move to " + target + " no longer gives checkmate.", tone: "good", targets: [move.to] };
  }
  return cue;
}

/** The opponent's punishing reply, named before the owner moved. */
export interface Danger {
  readonly kind: "fork" | "mate";
  readonly uci: string;
  readonly piece: PieceSymbol;
  readonly from: Square;
  readonly to: Square;
  readonly san: string;
  readonly targets: readonly { readonly square: Square; readonly type: PieceSymbol }[];
  /** Past tense, for the page heading: "Their knight threatened to fork your king and queen." */
  readonly headline: string;
  /** The heading while a practice drill keeps the threat hidden: the targets, never the attacker or its move. */
  readonly concealed: string;
  /** Present tense, for the board before the move. */
  readonly title: string;
  readonly text: string;
}

/**
 * Show the reply that punished the move on the board before it only when the same move was
 * already there: legal from the same square, and forking the same pieces or giving mate.
 * Anything the owner's move created is left to the frame after the move.
 */
export function threatBefore(fenBefore: string, reply: Move, owner: Color): Danger | null {
  const mate = reply.san.endsWith("#");
  const real = immediate(new Chess(reply.after), reply, owner);
  if (!mate && real.targets.length < 2) return null;
  let board: Chess, move: Move;
  try {
    if (new Chess(fenBefore).isCheck()) return null;
    const fields = fenBefore.split(" ");
    fields[1] = reply.color;
    fields[3] = "-";
    board = new Chess(fields.join(" "));
    move = board.move({ from: reply.from, to: reply.to, ...(reply.promotion ? { promotion: reply.promotion } : {}) });
  } catch { return null; }
  if (move.piece !== reply.piece || Boolean(move.captured) !== Boolean(reply.captured) || board.isCheckmate() !== mate) return null;
  const cue = immediate(board, move, owner);
  if (cue.targets.join() !== real.targets.join()) return null;
  const start = new Chess(fenBefore);
  const pieces = cue.targets.map(square => start.get(square));
  if (pieces.some(p => p?.color !== owner)) return null;
  const targets = cue.targets.map((square, i) => ({ square, type: pieces[i]!.type }));
  const piece = PIECE[move.piece];
  const title = "Their " + piece + " threatens " + move.san;
  const route = { piece: move.piece, from: move.from, to: move.to, san: move.san, uci: move.lan, targets };
  if (mate) return { kind: "mate", ...route,
    headline: "Their " + piece + " threatened checkmate.", concealed: "They had checkmate ready against your king.", title, text: "That would be checkmate. Find a move that stops it." };
  const [a, b] = targets as [typeof targets[0], typeof targets[0]];
  const pair = a.type === b.type ? "both your " + PIECE[a.type] + "s" : "your " + PIECE[a.type] + " and " + PIECE[b.type];
  const action = move.promotion ? "promote to a " + PIECE[move.promotion] + " and fork " : "fork ";
  const attacker = move.promotion ? "the " + PIECE[move.promotion] : "it";
  return { kind: "fork", ...route,
    headline: "Their " + piece + " threatened to " + action + pair + ".", concealed: "They had a fork ready against " + pair + ".", title,
    text: "From " + move.to + " " + attacker + " would attack your " + PIECE[a.type] + " on " + a.square + " and your " + PIECE[b.type] + " on " + b.square
      + ". Find a move that stops it." };
}

const WORTH: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 99 };
/** A capture that already paid for the piece that made it. Being taken back is no mistake, so the lesson is elsewhere. */
export const evenTrade = (move: Move) => !!move.captured && WORTH[move.captured] >= WORTH[move.piece];

export function lesson(d: MomentReplay) {
  const start = new Chess(d.fenBefore);
  const owner = start.turn();
  const cost = d.cost;
  const played = new Chess(d.fenBefore).move(d.played.uci);
  const after = new Chess(played.after);
  const first = d.punish.line[0];
  const reply = first && new Chess(played.after).move(first.uci);
  const opening: Frame = { fen: d.fenBefore, title: "Before your move", cue: {
    text: "What would you play here? Check what your opponent could do next.",
    tone: "played", from: played.from, targets: [played.to],
  } };
  let danger: Danger | null = null;
  const choice: Frame = { fen: played.after, title: plainMove(played, owner), move: played, cue: immediate(after, played, owner) };
  if (reply?.captured && !reply.isEnPassant()) {
    const target = reply.to;
    const victim = start.get(target);
    const attacker = PIECE[reply.piece], piece = PIECE[reply.captured];
    const existed = victim?.type === reply.captured && victim.color === owner && start.attackers(target, reply.color).includes(reply.from);
    const gaveUpGuard = existed && start.attackers(target, owner).includes(played.from) && !after.attackers(target, owner).includes(played.to);
    if (gaveUpGuard) opening.cue = { text: "Your " + PIECE[played.piece] + " on " + played.from + " guards your " + piece + " on " + target + ".",
      tone: "good", from: played.from, targets: [target] };
    else if (existed) opening.cue = { text: "Their " + attacker + " on " + reply.from + " attacks your " + piece + " on " + target + ".",
      tone: "threat", from: reply.from, targets: [target] };
    else if (target === played.to && evenTrade(played)) {
      if (d.bestLine?.[0]?.san.includes("+")) opening.cue = { ...opening.cue, text: "Before you take on " + target + ", look for a check that forces a reply. Use “Try it yourself” to play it." };
    }
    else if (target === played.to && start.attackers(target, reply.color).includes(reply.from)) {
      opening.cue = { tone: "threat", targets: [target],
        text: d.bestLine?.[0]?.san.includes("+")
          ? "Before moving to " + target + ", look for a check that forces a reply. Use “Try it yourself” to play it."
          : "Tap " + target + " to compare attackers and defenders before you move." };
    }
    choice.cue = { text: (gaveUpGuard ? "That guard moved away. " : "") + "Their " + attacker + " can take your " + piece + " on " + target + ".",
      tone: "threat", from: reply.from, targets: [target] };
  } else if (reply) {
    const mate = reply.san.endsWith("#");
    if (mate || immediate(new Chess(reply.after), reply, owner).targets.length > 1) {
      danger = threatBefore(d.fenBefore, reply, owner);
      // The same move was there before but failed, because the piece that just moved covered the square.
      const gaveUpGuard = !danger && start.attackers(reply.to, owner).includes(played.from) && !after.attackers(reply.to, owner).includes(played.to);
      if (gaveUpGuard) opening.cue = { text: "Your " + PIECE[played.piece] + " on " + played.from + " guards " + reply.to + ".",
        tone: "good", from: played.from, targets: [reply.to] };
      choice.cue = { text: (gaveUpGuard ? "That guard moved away. Now their " : "Their ") + PIECE[reply.piece] + " can "
        + (mate ? "give checkmate" : "attack two pieces") + " from " + reply.to + ".", tone: "threat", from: reply.from, targets: [reply.to] };
    }
    if (danger) {
      opening.title = danger.title;
      opening.cue = { text: danger.text, tone: "threat", from: danger.from, via: danger.to, targets: danger.targets.map(t => t.square) };
    }
  }
  const lastCapture = !cost || cost.kind === "piece" ? d.punish.line.slice(0, 4).findLastIndex(m => m.san.includes("x")) : -1;
  const at = cost?.at ?? d.punish.line.findIndex(m => m.san.endsWith("#"));
  const depth = Math.max(1, at + 1, lastCapture + 1);
  function sequence(line: MomentReplay["actual"]) {
    const chess = new Chess(d.fenAfter);
    return [opening, choice, ...line.slice(0, depth).map(step => {
      const move = chess.move(step.uci);
      return { move, fen: move.after, title: plainMove(move, owner), cue: immediate(chess, move, owner) };
    })];
  }
  const game = sequence(d.actual);
  const engine = sequence(d.punish.line);
  const separate = engine.length > 2 && (engine.length !== game.length || engine.some((f, i) => f.move?.lan !== game[i]?.move?.lan));
  const alternative = d.best && d.best.uci !== played.lan ? new Chess(d.fenBefore).move(d.best.uci) : null;
  const better: Frame | null = alternative && {
    fen: alternative.after, title: plainMove(alternative, owner), move: alternative, cue: compare(d, new Chess(alternative.after), alternative),
  };
  return { game, engine, separate, better, danger };
}

/** How a first practice move turned out, judged once; the caption and the practice record both use it. */
export type AttemptVerdict = PracticeVerdict;

/**
 * The game's end decides first. An engine match is reported as a match, never as proof the move is
 * safe. Otherwise the estimate after the engine's reply decides, against the estimate before the move.
 */
export function judgeAttempt(
  d: { before: number; best: { uci: string } | null },
  fen: string,
  uci: string,
  result: { readonly reply: { readonly san: string } | null; readonly win: number; readonly ended?: boolean | undefined },
): AttemptVerdict {
  const board = new Chess(fen);
  const owner = board.turn();
  const made = board.move(uci);
  if (result.reply) board.move(result.reply.san);
  if (!result.reply || result.ended) {
    if (board.isCheckmate()) return board.turn() === owner ? "lost" : "won";
    return board.isGameOver() || result.ended ? "draw" : "unclear";
  }
  if (made.lan === d.best?.uci) return "matched";
  if (result.win < d.before - 7) return "failed";
  if (result.win < 10) return "unclear";
  return "held";
}

/**
 * Why the engine's reply hurts, drawn on the board after it: a verified fork names both targets, and
 * checks every legal king escape before claiming the other target can still be taken.
 */
export function explainReply(board: Chess, reply: Move, owner: Color): { text: string; cue: Cue } {
  const cue = immediate(board, reply, owner);
  const [first, second] = cue.targets;
  if (!first || !second || cue.from !== reply.to) {
    // Look one move ahead with the defender passing. Only describe a legal
    // capture that wins the exchange on that square, never a guaranteed loss.
    const pass = passPosition(board);
    if (pass) {
      const captures = pass.moves({ verbose: true }).filter(m => m.captured);
      const best = captures.map(move => ({ move, gain: captureExchange(pass, move) }))
        .filter(({ gain }) => gain > 0)
        .sort((a, b) => Number(b.move.from === reply.to) - Number(a.move.from === reply.to) || b.gain - a.gain)[0]?.move;
      if (best) {
        const text = "Their " + PIECE[best.piece] + " on " + best.from + " threatens to take your " + PIECE[best.captured!] + " on " + best.to + ".";
        return { text, cue: { text, tone: "threat", from: best.from, targets: [best.to] } };
      }
    }
    return { text: cue.text || "What does their " + PIECE[reply.promotion ?? reply.piece] + " attack from " + reply.to + "?", cue };
  }
  const a = board.get(first)!.type;
  const b = board.get(second)!.type;
  const pair = a === b ? "both your " + PIECE[a] + "s" : "your " + PIECE[a] + " and " + PIECE[b];
  // Even a king move can uncover a countercheck. Verify a legal capture, not just an attack ray.
  const canAlwaysTake = a === "k" && board.moves({ verbose: true }).every(move => {
    const next = new Chess(move.after);
    return !next.isGameOver() && next.moves({ verbose: true, square: reply.to })
      .some(capture => capture.to === second && capture.captured === b && profitableCapture(capture));
  });
  const attacker = PIECE[reply.promotion ?? reply.piece];
  const after = canAlwaysTake ? " Whatever you play, the " + attacker + " can still take your " + PIECE[b] + "." : "";
  return { text: reply.san + " forks " + pair + "." + after, cue };
}

/**
 * The squares the danger move would still hit from this position, with the owner to move, or null
 * when it no longer works: the same piece must still stand on its square and still fork or mate.
 */
export function threatStands(fen: string, danger: Danger, owner: Color): Square[] | null {
  try {
    const board = new Chess(fen);
    if (board.turn() !== owner || board.isCheck() || board.isGameOver()) return null;
    const piece = board.get(danger.from);
    if (piece?.type !== danger.piece || piece.color === owner) return null;
    const fields = fen.split(" ");
    fields[1] = piece.color;
    fields[3] = "-";
    const flipped = new Chess(fields.join(" "));
    const move = flipped.move(danger.uci);
    if (danger.kind === "mate") return flipped.isCheckmate() ? [board.findPiece({ type: "k", color: owner })[0]!] : null;
    const cue = immediate(flipped, move, owner);
    return cue.from === danger.to && cue.targets.length > 1 ? cue.targets : null;
  } catch { return null; }
}

/** Why a defense worked, checked on the real positions: a check they had to answer, or a threat that no longer works. */
export interface DefenseStory {
  /** For the page heading, in place of the warning. */
  readonly heading: string;
  /** Before the engine's reply is described. */
  readonly lead: string;
  /** After it: whether the threat is still waiting. */
  readonly follow: string;
  /** Only pieces on the board after the reply. The threat's route is drawn only when `named`. */
  readonly cue: { readonly good: Square | null; readonly route: { from: Square; to: Square } | null; readonly targets: readonly Square[] };
}

export function defenseStory(danger: Danger, made: Move, response: Move | undefined, owner: Color, named: boolean): DefenseStory | null {
  const word = danger.kind === "mate" ? "checkmate" : "fork";
  const name = named ? danger.san : "their " + word;
  const after = new Chess(made.after);
  // Forced only when the check really took the threat away: the danger move must be illegal now.
  const forced = after.isCheck() && !after.moves({ verbose: true }).some(m => m.lan === danger.uci);
  const stands = response ? threatStands(response.after, danger, owner) : null;
  // In check, or with the game over, nothing can be said about the threat yet.
  const known = Boolean(response) && !new Chess(response!.after).isCheck() && !new Chess(response!.after).isGameOver();
  if (!forced && (stands || !known)) return null;
  const survived = response?.to !== made.to;
  const good = survived ? made.to : null;
  if (forced) {
    const verb = stands ? "is still possible. Play your defense on the board." : "no longer works.";
    return {
      heading: stands ? "Your check bought time. Stop the " + word + "." : "Your check came before their " + word + ".",
      lead: made.san + " gave check, so they had to answer it instead of playing " + name + ".",
      follow: known ? (named ? danger.san : "Their " + word) + " " + verb : "",
      cue: { good, route: stands && named ? { from: danger.from, to: danger.to } : null, targets: stands ?? [] },
    };
  }
  return {
    heading: "Your move stopped their " + word + ".",
    lead: named ? "After " + made.san + ", " + danger.san + " no longer " + (danger.kind === "mate" ? "gives checkmate." : "forks two pieces.")
      : "After " + made.san + ", their " + word + " no longer works.",
    follow: "",
    cue: { good, route: null, targets: [] },
  };
}

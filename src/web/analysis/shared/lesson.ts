import { Chess, type Color, type Move, type Square } from "chess.js";
import type { MomentReplay } from "../../../server/analysis/moment.ts";
import { PIECE, plainMove } from "../../moveCaption.ts";

/** Each cue describes pieces in this frame, never a later position from a variation. */
export interface Cue {
  text: string;
  tone: "threat" | "good" | "played";
  from?: Square | undefined;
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
  const major = pieces.filter(p => "kqr".includes(p.type) && board.attackers(p.square, move.color).includes(move.to))
    .sort((a, b) => "kqr".indexOf(a.type) - "kqr".indexOf(b.type));
  const [a, b] = major;
  if (a && b) {
    const pair = a.type === b.type ? "both " + side + " " + PIECE[a.type] + "s" : side + " " + PIECE[a.type] + " and " + PIECE[b.type];
    return { text: "A fork. The " + PIECE[move.promotion ?? move.piece] + " attacks " + pair + " at once.",
      tone, from: move.to, targets: [a.square, b.square] };
  }
  if (board.isCheck()) return { text: move.color === owner ? "They must get out of check." : "You must get out of check.",
    tone, from: board.attackers(king.square, move.color)[0], targets: [king.square] };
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

export function lesson(d: MomentReplay) {
  const start = new Chess(d.fenBefore);
  const owner = start.turn();
  const cost = d.cost;
  const played = new Chess(d.fenBefore).move(d.played.uci);
  const after = new Chess(played.after);
  const first = d.punish.line[0];
  const reply = first && new Chess(played.after).move(first.uci);
  const opening: Frame = { fen: d.fenBefore, title: "Before your move", cue: {
    text: "Follow your " + PIECE[played.piece] + " from " + played.from + " to " + played.to + ".",
    tone: "played", from: played.from, targets: [played.to],
  } };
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
    choice.cue = { text: (gaveUpGuard ? "That guard moved away. " : "") + "Their " + attacker + " can take your " + piece + " on " + target + ".",
      tone: "threat", from: reply.from, targets: [target] };
  } else if (reply) {
    const danger = immediate(new Chess(reply.after), reply, owner);
    if (reply.san.endsWith("#") || danger.targets.length > 1) {
      choice.cue = { text: "Their " + PIECE[reply.piece] + " can " + (reply.san.endsWith("#") ? "give checkmate" : "attack two pieces") + " from " + reply.to + ".",
        tone: "threat", from: reply.from, targets: [reply.to] };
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
  return { game, engine, separate, better };
}

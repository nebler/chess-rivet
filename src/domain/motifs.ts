import { Chess, type Color, type Move, type PieceSymbol, type Square } from "chess.js";
import { captureExchange, material, playLine, victimSquare } from "./threats.ts";
import type { LineStep, MaterialCounts, MaterialSignature, MomentMotif, MomentPhase } from "./types.ts";

const PIECE_NAMES: Record<PieceSymbol, string> = {
  p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king",
};

export function nonPawnPieces(fen: string): number {
  return (fen.split(" ")[0]?.match(/[qrbn]/gi) ?? []).length;
}

export function gamePhase(fen: string, moveNumber: number): MomentPhase {
  if (nonPawnPieces(fen) <= 6) return "endgame";
  return moveNumber <= 10 ? "opening" : "middlegame";
}

export function materialSignature(board: Chess, player: Color): MaterialSignature {
  const pieces = board.board().flat();
  const count = (color: Color): MaterialCounts => {
    const total = (type: PieceSymbol) => pieces.filter((piece) => piece?.color === color && piece.type === type).length;
    return [total("q"), total("r"), total("b"), total("n"), total("p")];
  };
  return { player: count(player), opponent: count(player === "w" ? "b" : "w") };
}

export function endingTheme(fen: string): MomentMotif | null {
  const types = [...new Set(fen.split(" ")[0]?.toLowerCase().match(/[qrbn]/g))].sort().join("");
  switch (types) {
    case "": return "pawnEndgame";
    case "q": return "queenEndgame";
    case "r": return "rookEndgame";
    case "b": return "bishopEndgame";
    case "n": return "knightEndgame";
    case "qr": return (fen.split(" ")[0]?.match(/q/gi) ?? []).length === 1 ? "queenRookEndgame" : null;
    default: return null;
  }
}

export function onRay(from: Square, through: Square, to: Square): boolean {
  const dx = to.charCodeAt(0) - from.charCodeAt(0);
  const dy = Number(to[1]) - Number(from[1]);
  if (dx !== 0 && dy !== 0 && Math.abs(dx) !== Math.abs(dy)) return false;
  const x = through.charCodeAt(0) - from.charCodeAt(0);
  const y = Number(through[1]) - Number(from[1]);
  return x * dy === y * dx && x * dx + y * dy > 0 && x * x + y * y < dx * dx + dy * dy;
}

const slider = (piece: PieceSymbol | undefined) => piece === "q" || piece === "r" || piece === "b";
const value: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

function pinnedRecapture(capture: Move): boolean {
  const child = new Chess(capture.after);
  const defender = child.turn();
  const king = child.findPiece({ color: defender, type: "k" })[0];
  if (!king) return false;
  const legal = new Set(child.moves({ verbose: true }).filter((move) => move.to === capture.to).map((move) => move.from));
  return child.attackers(capture.to, defender).some((square) => {
    const piece = child.get(square);
    if (!piece || piece.type === "k" || legal.has(square)) return false;
    const exposed = new Chess(capture.after);
    exposed.remove(square);
    exposed.put(piece, capture.to);
    return exposed.attackers(king, capture.color).some((attacker) =>
      slider(exposed.get(attacker)?.type) && onRay(attacker, square, king));
  });
}

export function lineMotifs(root: Chess, line: ReadonlyArray<LineStep>): MomentMotif[] {
  return [...lineTactics(root, line).keys()];
}

export function lineTactics(root: Chess, line: ReadonlyArray<LineStep>, mateIn?: number | null): Map<MomentMotif, string> {
  const { moves, end } = playLine(root, line.map((step) => step.uci));
  const tactics = new Map<MomentMotif, string>();
  const first = moves[0];
  const last = moves.at(-1);
  if (!first || !last) return tactics;
  const show = (motif: MomentMotif, explanation: string) => {
    if (!tactics.has(motif)) tactics.set(motif, explanation);
  };
  const captureText = (move: Move) => `the ${PIECE_NAMES[move.captured!]} on ${victimSquare(move)}`;

  const payoffBoard = new Chess(moves[Math.min(3, moves.length - 1)]!.after);
  const winningCapture = first.captured && captureExchange(root, first) >= 100 &&
    material(payoffBoard, first.color) > material(root, first.color) &&
    (!payoffBoard.isGameOver() || payoffBoard.isCheckmate() && payoffBoard.turn() !== first.color);
  if (winningCapture) {
    show("hangingPiece", `${first.san} wins ${captureText(first)}.`);
    if (pinnedRecapture(first)) {
      show("pin", `${first.san} takes ${captureText(first)} because a pinned defender cannot recapture.`);
    }
  }
  if (end.isCheckmate() && last.color === first.color) {
    if (moves.length === 1) show("mateIn1", `${first.san} gives checkmate.`);
    if (moves.length === 3 && (mateIn === 2 || forcesMateInTwo(root, first))) {
      show("mateIn2", `${first.san} starts a forced mate in two.`);
    }
    if (moves.length === 5 && mateIn === 3) show("mateIn3", `${first.san} starts a forced mate in three.`);
    const king = end.findPiece({ color: end.turn(), type: "k" })[0];
    const rank = end.turn() === "w" ? "1" : "8";
    if (king?.[1] === rank && last.to[1] === rank && slider(last.piece)) {
      const file = king.charCodeAt(0);
      const exits = [file - 1, file, file + 1].filter((x) => x >= 97 && x <= 104)
        .map((x) => `${String.fromCharCode(x)}${rank === "1" ? "2" : "7"}` as Square);
      if (exits.every((square) => end.get(square)?.color === end.turn() && !end.isAttacked(square, last.color))) {
        show("backRankMate", `${last.san} delivers back-rank mate because the king's pieces block its escape.`);
      }
    }
  }

  for (let index = 0; index < moves.length; index += 2) {
    const move = moves[index]!;
    const child = new Chess(move.after);
    if (move.promotion &&
      (child.isCheckmate() || !child.isGameOver() &&
        !child.moves({ verbose: true }).some((reply) => reply.captured &&
          victimSquare(reply) === move.to && captureExchange(child, reply) >= 100))) {
      show("promotion", `${move.san} promotes a pawn to a ${PIECE_NAMES[move.promotion]} on ${move.to}.`);
    }
    const king = child.findPiece({ color: child.turn(), type: "k" })[0];
    const checkers = king ? child.attackers(king, move.color) : [];
    if (checkers.length > 1) show("doubleCheck", `${move.san} checks the king with two pieces at once.`);
    const discoveredCheck = king && checkers.find((square) => square !== move.to &&
      slider(child.get(square)?.type) && onRay(square, move.from, king));
    if (discoveredCheck) {
      show("discoveredAttack", `${move.san} uncovers a check from the ${PIECE_NAMES[child.get(discoveredCheck)!.type]} on ${discoveredCheck}.`);
    }

    const reply = moves[index + 1];
    const payoff = moves[index + 2];
    if (!reply || !payoff?.captured || captureExchange(new Chess(payoff.before), payoff) < 100) continue;
    const targetSquare = victimSquare(payoff);
    const targetAfterDiscovery = child.get(targetSquare);
    const sameTarget = targetAfterDiscovery?.color === reply.color &&
      targetAfterDiscovery.type === payoff.captured && reply.from !== targetSquare && reply.to !== targetSquare;
    if (slider(payoff.piece) && payoff.from !== move.to && onRay(payoff.from, move.from, targetSquare) &&
      child.attackers(targetSquare, move.color).includes(payoff.from)) {
      if (sameTarget) {
        show("discoveredAttack", `${move.san} uncovers an attack on ${captureText(payoff)}, which can fall to ${payoff.san}.`);
      } else if (reply.captured && reply.to === targetSquare) {
        const color = reply.color === "w" ? "White" : "Black";
        const recapture = `If ${color} takes ${captureText(reply)} with ${reply.san}, ${payoff.san} recaptures the ${PIECE_NAMES[payoff.captured]}.`;
        show("recapture", `${move.san} ${move.captured ? `takes ${captureText(move)}` : "opens the line for a recapture"}. ${recapture}`);
      }
    }
    if (pinnedRecapture(payoff)) {
      show("pin", `${payoff.san} takes ${captureText(payoff)} because a pinned defender cannot recapture.`);
    }

    const original = new Chess(move.before);
    const earlierCapture = original.moves({ verbose: true }).find((candidate) =>
      candidate.lan === payoff.lan && candidate.captured === payoff.captured);
    if (earlierCapture && captureExchange(original, earlierCapture) < 100) {
      const earlierChild = playLine(original, [earlierCapture.lan]).end;
      const recapturers = earlierChild.moves({ verbose: true })
        .filter((candidate) => candidate.to === payoff.to && candidate.captured);
      if (move.captured && recapturers.some((candidate) => candidate.from === victimSquare(move))) {
        show("capturingDefender", `${move.san} removes the defender of ${captureText(payoff)}.`);
      }
      if ((move.captured || move.san.endsWith("+")) &&
        recapturers.some((candidate) => candidate.from === reply.from)) {
        const target = reply.to === payoff.to
          ? `onto ${reply.to}, where ${payoff.san} can take it`
          : `away from ${captureText(payoff)}`;
        show("deflection", `${move.san} can draw the ${PIECE_NAMES[reply.piece]} ${target}.`);
      }
    }
    if (sameTarget && slider(move.piece) && payoff.from === move.to && onRay(move.to, reply.from, payoff.to) &&
      child.attackers(reply.from, move.color).includes(move.to) &&
      value[reply.piece] > value[payoff.captured]) {
      show("skewer", `${move.san} skewers the ${PIECE_NAMES[reply.piece]} and ${PIECE_NAMES[payoff.captured]}, opening ${payoff.san} when the ${PIECE_NAMES[reply.piece]} moves.`);
    }

    if (sameTarget && payoff.from === move.to && child.attackers(payoff.to, move.color).includes(move.to) &&
      !child.moves({ verbose: true }).some((answer) => answer.to === move.to && answer.captured)) {
      const target = child.board().flat().find((piece) => piece?.color === child.turn() &&
        piece.square !== payoff.to && piece.type !== "p" &&
        child.attackers(piece.square, move.color).includes(move.to) &&
        (piece.type === "k" || (value[piece.type] > value[move.piece] &&
          !child.attackers(move.to, child.turn()).includes(piece.square))));
      if (target) {
        show("fork", `${move.san} forks the ${PIECE_NAMES[target.type]} and ${PIECE_NAMES[payoff.captured]}.`);
      }
      if (!child.isCheck() && !move.captured && payoff.captured !== "p" && !target &&
        child.get(payoff.to)?.type === payoff.captured && noSafeEscape(child, payoff.to)) {
        show("trappedPiece", `${move.san} traps ${captureText(payoff)}, which has no safe square.`);
      }
    }
  }
  return tactics;
}

function noSafeEscape(board: Chess, square: Square): boolean {
  return board.moves({ verbose: true, square }).every((move) => {
    const child = new Chess(move.after);
    return child.moves({ verbose: true }).some((reply) => reply.captured &&
      victimSquare(reply) === move.to && captureExchange(child, reply) > (move.captured ? value[move.captured] * 100 : 0));
  });
}

/** Explain a material difference the principal variations actually keep. */
export function materialPunishment(
  before: Chess, after: Chess, bestLine: ReadonlyArray<LineStep>, punishLine: ReadonlyArray<LineStep>,
): { motif: MomentMotif; explanation: string } | null {
  const punish = playLine(after, punishLine.map(({ uci }) => uci));
  if (punish.end.isDraw()) return null;
  const attacker = after.turn();
  const gain = material(punish.end, attacker) - material(before, attacker);
  if (gain < 100) return null;
  const better = playLine(before, bestLine.map(({ uci }) => uci));
  if (material(punish.end, attacker) <= material(better.end, attacker)) return null;

  const captures = punish.moves.filter((move, index) => index % 2 === 0 && move.captured);
  const loose = captures.findLast((move) => captureExchange(new Chess(move.before), move) >= 100);
  if (loose) {
    return { motif: "hangingPiece",
      explanation: `${loose.san} wins the ${PIECE_NAMES[loose.captured!]} on ${victimSquare(loose)}.` };
  }
  // An equal local exchange can still be bad when the engine line keeps the piece.
  const substantial = captures.find((move) => move.captured !== "p");
  if (substantial && punish.moves.length >= 4 && gain >= 300) {
    return { motif: "defensiveMove",
      explanation: `${substantial.san} takes your ${PIECE_NAMES[substantial.captured!]} on ${victimSquare(substantial)}, and the line leaves you down material.` };
  }
  return null;
}

function forcesMateInTwo(root: Chess, move: Move): boolean {
  const { end } = playLine(root, [move.lan]);
  return !end.isGameOver() && end.moves({ verbose: true }).every((reply) => {
    const { end: next } = playLine(end, [reply.lan]);
    return !next.isGameOver() && next.moves({ verbose: true }).some((answer) => answer.san.endsWith("#"));
  });
}

export function explainMove(
  played: Move,
  after: Chess,
  bestLine: ReadonlyArray<LineStep>,
  punishLine: ReadonlyArray<LineStep>,
  conversion = false,
): readonly string[] {
  const sentences: string[] = [];
  const reply = playLine(after, punishLine.map((step) => step.uci), 1).moves[0];
  const color = after.turn() === "w" ? "White" : "Black";
  if (after.isStalemate()) {
    sentences.push(`${played.san} stalemates. Your opponent has no legal move and is safe from check.`);
  } else if (reply?.san.endsWith("#")) {
    sentences.push(`After ${played.san}, ${color} can checkmate with ${reply.san}.`);
  } else if (reply?.captured) {
    sentences.push(`After ${played.san}, ${color} can take your ${PIECE_NAMES[reply.captured]} on ${victimSquare(reply)}.`);
  } else if (after.isDraw()) {
    sentences.push(`After ${played.san}, the game is drawn.`);
  } else if (conversion) {
    sentences.push(`${played.san} lets the win slip.`);
  }

  const defense = playLine(new Chess(played.before), bestLine.map((step) => step.uci), 2);
  const first = defense.moves[0];
  if (first?.san.endsWith("#")) {
    if (!sentences.length) sentences.push(`${played.san} misses a chance to mate in one.`);
    sentences.push(`${first.san} gives checkmate.`);
  } else if (first && after.isStalemate() && defense.moves[1]) {
    sentences.push(`After ${first.san}, ${color} can still play ${defense.moves[1].san}.`);
  } else if (first && reply?.captured) {
    if (first.captured === reply.piece && victimSquare(first) === reply.from) {
      sentences.push(`${first.san} takes the ${PIECE_NAMES[reply.piece]} before it can make that capture.`);
    } else if (first.from === victimSquare(reply)) {
      const child = new Chess(first.after);
      if (!child.isAttacked(first.to, child.turn())) {
        sentences.push(`${first.san} moves your ${PIECE_NAMES[reply.captured]} out of attack.`);
      }
    }
  }
  if (first && sentences.length < 2 && first.lan !== played.lan) {
    if (conversion) sentences.push(`${first.san} keeps the winning position.`);
    else if (sentences.length && reply) sentences.push(`Try ${first.san}. Play through both lines to see the difference.`);
  }
  return sentences;
}

/** Keep the concrete reply and the explanation together. A local capture is an example, not a forced line. */
export function puzzleFeedback(candidate: Move, answer: Move): { explanation: readonly string[]; reply?: LineStep } {
  const after = new Chess(candidate.after);
  const opponent = after.moves({ verbose: true });
  const reply = opponent.find((move) => move.san.endsWith("#")) ??
    opponent.find((move) => move.captured && captureExchange(after, move) >= 100);
  if (after.isStalemate() || reply) {
    const steps = reply ? playLine(after, [reply.lan]).steps : [];
    const explanation = explainMove(candidate, after, playLine(new Chess(answer.before), [answer.lan]).steps, steps);
    return { explanation: explanation.length > 1 ? explanation : [...explanation, `Try ${answer.san}.`],
      ...(steps[0] && { reply: steps[0] }) };
  }
  if (answer.san.endsWith("#")) return { explanation: [`${candidate.san} misses mate in one. ${answer.san} gives checkmate.`] };
  if (answer.captured) return { explanation: [`Play ${answer.san} to take the ${PIECE_NAMES[answer.captured]} on ${victimSquare(answer)}.`] };
  return { explanation: [`Try ${answer.san}${answer.san.endsWith("+") ? " to give check" : ""}. Follow the reply below.`] };
}

export function motifLabel(motif: string): string {
  const words = motif.replace(/([a-z])([A-Z\d])/g, "$1 $2").toLowerCase();
  return words === "mate in 1" ? "mate in one" : words === "mate in 2" ? "mate in two" :
    words === "mate in 3" ? "mate in three" : words;
}

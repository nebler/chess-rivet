import { Chess, type Color, type Square } from "chess.js";
import { PIECE } from "../../moveCaption.ts";

const side = (color: Color) => color === "w" ? "White" : "Black";

/** Coverage includes pinned pieces and kings. Only legal moves can establish a capture or recapture. */
export function pressure(board: Chess, target: Square) {
  const piece = board.get(target);
  const friendly = piece?.color ?? "w";
  const enemy = friendly === "w" ? "b" : "w";
  const guards = board.attackers(target, friendly);
  const attackers = board.attackers(target, enemy);
  const heading = target + " · " + (piece ? side(piece.color) + " " + PIECE[piece.type] : "Empty square");
  function explain() {
    if (!piece) {
      if (!guards.length && !attackers.length) return "Neither side covers this square.";
      if (guards.length && attackers.length) return "Both sides cover this square.";
      return "Only " + (guards.length ? "White" : "Black") + " covers this square.";
    }
    if (piece.type === "k") return attackers.length ? "The king is in check." : "The king is out of check.";
    if (!attackers.length) return guards.length ? "No enemy piece attacks it." : "It’s unguarded, but nothing attacks it.";
    if (board.turn() === friendly) return (guards.length ? "It’s attacked and guarded. " : "It’s attacked and unguarded. ") + side(friendly) + " moves next.";
    const capture = board.moves({ verbose: true }).find(m => m.to === target);
    if (!capture) return side(enemy) + " can’t take it without leaving the king in check.";
    const after = new Chess(board.fen());
    after.move(capture);
    const reply = after.moves({ verbose: true }).find(m => m.to === target);
    const take = side(enemy) + " can take with " + capture.san + ". ";
    return take + (reply ? side(friendly) + " can take back with " + reply.san + "." : "There’s no legal recapture.");
  }
  const sources = (squares: Square[]) => squares.map(s => PIECE[board.get(s)!.type] + " on " + s).join(", ");
  const groups = [
    { label: piece ? "Attackers" : "Black", tone: "threat", squares: attackers, text: sources(attackers) },
    { label: piece ? "Guards" : "White", tone: "good", squares: guards, text: sources(guards) },
  ] as const;
  return { heading, note: explain(), groups };
}

export function describePressure(panel: HTMLElement, info: ReturnType<typeof pressure>, history?: string) {
  const title = document.createElement("strong");
  title.textContent = info.heading;
  panel.replaceChildren(title, " " + info.note);
  for (const group of info.groups) {
    if (!group.text) continue;
    const row = document.createElement("div");
    const label = document.createElement("b");
    label.className = "t-" + group.tone;
    label.textContent = group.label;
    row.append(label, group.text);
    panel.append(row);
  }
  if (history) {
    const line = document.createElement("div");
    line.textContent = history;
    panel.append(line);
  }
}

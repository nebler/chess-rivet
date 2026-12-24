import { Chess, type Move } from "chess.js";
import { captureExchange, passPosition } from "../../domain/threats.ts";
import type { LineStep } from "../../domain/types.ts";
import type { GameContext } from "../../puzzles/types.ts";
import { gain, settled } from "../../puzzles/payoff.ts";
import { Stage, wait } from "../analysis/shared/stage.ts";
import { explainReply, immediate } from "../analysis/shared/lesson.ts";
import { el } from "../games/dom.ts";
import type { Credentials } from "../games/api.ts";
import { moveCaption, PIECE } from "../moveCaption.ts";
import { uiButton } from "../ui/button.ts";
import { mateDiagram } from "./mate.ts";
import "./line.css";

export async function drillRequest<T>(owner: Credentials, route: string, input: unknown): Promise<T> {
  const response = await fetch("/api/players/" + encodeURIComponent(owner.player) + "/drills/" + route, {
    method: "POST", headers: { authorization: "Bearer " + owner.token, "content-type": "application/json" },
    body: JSON.stringify(input), signal: AbortSignal.timeout(48_000),
  });
  const result = await response.json();
  if (!response.ok || !result) throw Error("Couldn’t check that position.");
  return result;
}

export function search(owner: Credentials, fen: string, move?: string) {
  return drillRequest<{ line: LineStep[]; accepted: boolean }>(owner, "line", { fen, move });
}

/** Ask about a position once. Asking early, while a move travels or the player
 * is still thinking, means the reply is ready when it is needed. */
const lines = new Map<string, ReturnType<typeof search>>();
function lineFrom(owner: Credentials, fen: string) {
  let line = lines.get(fen);
  if (!line) {
    line = search(owner, fen);
    lines.set(fen, line);
    line.catch(() => lines.delete(fen));
    if (lines.size > 40) lines.delete(lines.keys().next().value!);
  }
  return line;
}

export function gameLabel(context: Pick<GameContext, "opponent" | "moveNumber" | "timeClass" | "timeControl">) {
  const { timeClass, timeControl } = context;
  const clock = timeControl?.match(/^(\d+)(?:\+(\d+))?$/);
  const control = timeControl === "-" ? "Untimed" : clock ? (Number(clock[1]) % 60 ? clock[1] + "s" : Number(clock[1]) / 60 + (clock[2] ? "" : " min")) +
    (clock[2] ? "+" + clock[2] : "") : timeControl;
  const group = timeClass && timeClass[0]!.toUpperCase() + timeClass.slice(1);
  return ["Your game vs " + context.opponent, "move " + context.moveNumber, [group, control].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
}

export function highlight(stage: Stage, last?: LineStep) {
  if (!last) return;
  stage.wash(last.from, last.to);
  stage.arrow(last.from, last.to, "played", { stopShort: true });
}

export async function leadIn(stage: Stage, history: GameContext["leadIn"], fast = false) {
  if (!history?.moves.length) return;
  const count = fast ? 2 : 4;
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    stage.set(history.moves.at(-count - 1)?.fen ?? history.start);
    await wait(95);
    for (const step of history.moves.slice(-count)) {
      if (!stage.el.isConnected) return;
      await stage.play(step, true, fast ? 180 : 260);
      await wait(fast ? 45 : 105);
    }
  }
  highlight(stage, history.moves.at(-1));
}

export function markMove(stage: Stage, move: Move, us: Move["color"], failed = false, conceal = false) {
  stage.clear();
  stage.wash(move.from, move.to);
  const board = new Chess(move.after);
  const mate = mateDiagram(board);
  const tone = failed || move.color !== us ? "threat" : "good";
  if (mate) {
    stage.trace(move.from, move.to);
    stage.check(mate.king);
    for (const at of mate.checkers) stage.arrow(at, mate.king, tone, { stopShort: true });
    for (const at of mate.marked) stage.ring(at, "played");
    for (const at of mate.coveredRank) stage.tag(at, "×", "played");
    return mate.text;
  }
  if (board.isCheck()) {
    const king = board.board().flat().find(p => p?.color === board.turn() && p.type === "k")!;
    stage.check(king.square);
    if (conceal) {
      for (const at of board.attackers(king.square, move.color)) stage.arrow(at, king.square, tone, { stopShort: true });
      return moveCaption(move, us);
    }
  }
  const cue = immediate(board, move, us);
  if (!conceal && cue.from && cue.targets.length > 1) {
    for (const to of cue.targets) {
      if (board.get(cue.from)?.type === "n") stage.knightArrow(cue.from, to, tone);
      else stage.arrow(cue.from, to, tone, { stopShort: true });
    }
  } else if (move.piece === "n") stage.knightArrow(move.from, move.to, tone);
  else stage.arrow(move.from, move.to, tone, { stopShort: true });
  if (conceal) return moveCaption(move, us);
  if (failed && move.color !== us && !move.captured && !board.isGameOver()) {
    const why = explainReply(board, move, us);
    if (why.cue.from && why.cue.targets.length === 1) stage.arrow(why.cue.from, why.cue.targets[0]!, "threat", { stopShort: true });
    return why.text;
  }
  return move.captured ? moveCaption(move, us) : cue.text || moveCaption(move, us);
}

/** The most `us` can lose to one capture and the trades behind it, and where. */
export function exposure(board: Chess, us: Move["color"]) {
  const theirs = board.turn() === us ? passPosition(board) : board;
  let cost = 0, target: Move | undefined;
  for (const move of theirs?.moves({ verbose: true }) ?? []) {
    const wins = move.captured ? captureExchange(theirs!, move) / 100 : 0;
    if (wins > cost) [cost, target] = [wins, move];
  }
  return { cost, target };
}

const pieces = (list: string[]) => new Intl.ListFormat("en").format([...new Set(list)].map(piece => {
  const count = list.filter(p => p === piece).length;
  return count === 1 ? "a " + piece : count + " " + piece + "s";
}));

/** What each side took, after equal pieces cancel out. */
function traded(played: Move[], us: Move["color"]) {
  const captures = (ours: boolean) => played.flatMap(m => m.captured && (m.color === us) === ours ? [PIECE[m.captured]] : []);
  const won = captures(true), lost = captures(false);
  for (let i = lost.length - 1; i >= 0; i--) {
    const match = won.indexOf(lost[i]!);
    if (match >= 0) { lost.splice(i, 1); won.splice(match, 1); }
  }
  return { won, lost };
}

/** How much of the reply line to show. Material counts only in a position where the
 * side to move has no winning capture left, so half of a trade never reads as a loss.
 * Without mate or lost material in the next moves, the reply alone has to do. */
export function punishment(made: Move, line: readonly LineStep[]) {
  const us = made.color, board = new Chess(made.after), moves: Move[] = [];
  const quiet: { end: number; net: number }[] = [];
  for (const step of line.slice(0, 7)) {
    const move = board.move(step.uci);
    moves.push(move);
    if (board.isCheckmate() && move.color !== us) return { moves, cost: "That is checkmate." };
    if (board.isGameOver()) break;
    if (!board.isCheck() && !board.moves({ verbose: true }).some(m => m.captured && captureExchange(board, m) > 0)) {
      quiet.push({ end: moves.length, net: gain(made.before, board) });
    }
  }
  const net = quiet.at(-1)?.net ?? 0;
  const end = net < 0 ? quiet.find(q => q.net <= net)!.end : 1;
  const shown = moves.slice(0, end);
  const { won, lost } = traded([made, ...shown], us);
  return { moves: shown, cost: net < 0 && lost.length ? "You lose " + pieces(lost) + (won.length ? " for " + pieces(won) : "") + "." : "" };
}

/** Play the reply that refutes a move, and the captures it leads to. `onReply` runs once the reply
 * has landed: from there the player knows what went wrong and need not wait for the rest. */
export async function punish(stage: Stage, owner: Credentials, made: Move, known: readonly LineStep[] = [], active = () => stage.el.isConnected,
  onReply?: (reason: { title: string; text: string }) => void) {
  const board = new Chess(made.after);
  if (board.isGameOver()) {
    const reason = { title: board.isStalemate() ? "Stalemate" : "Game over", text: "The game ends after " + made.san + "." };
    onReply?.(reason); // No reply will come. The way forward must still appear.
    return reason;
  }
  // The pause lets the player see their own move land. Find the reply meanwhile.
  const pause = wait(240);
  const line = known.length ? known : (await lineFrom(owner, made.after)).line;
  if (!line.length) throw Error("No reply available");
  const { moves, cost } = punishment(made, line);
  const move = moves[0]!;
  await pause;
  if (!active()) return;
  stage.clear();
  stage.arrow(move.from, move.to, "threat");
  await stage.play(move);
  if (!active()) return;
  let text = markMove(stage, move, made.color, true);
  if (moves.length > 1) text = "Then " + moves.slice(1).map(m => m.san).join(" ") + ". " + cost;
  else if (cost && !move.san.endsWith("#")) text += (/[.!?]$/.test(text) ? " " : ". ") + cost;
  const reason = { title: made.san + " allows " + move.san, text };
  onReply?.(reason);
  for (const next of moves.slice(1)) {
    await wait(420);
    if (!active()) return;
    stage.clear();
    await stage.play(next);
    if (!active()) return;
    markMove(stage, next, made.color, true, true);
  }
  return reason;
}

// Track a saved piece through the actual moves, including a retreat. Only
// name it as safe when there is no profitable capture in the final position.
function savedPiece(played: Move[], board: Chess, paid: number) {
  const first = played[0]!;
  const danger = passPosition(new Chess(first.before));
  const enemy = board.turn() === first.color ? passPosition(board) : board;
  if (!danger || !enemy || board.isCheck()) return;
  const exposed = danger.moves({ verbose: true }).filter(m => m.captured && captureExchange(danger, m) / 100 > paid);
  piece: for (const move of exposed) {
    let square = move.to;
    for (const step of played) {
      if (step.from === square && step.color === first.color) square = step.to;
      else if (step.to === square) continue piece;
    }
    const piece = board.get(square);
    if (piece?.color !== first.color || piece.type !== move.captured) continue;
    if (enemy.moves({ verbose: true }).some(m => m.to === square && m.captured && captureExchange(enemy, m) > 0)) continue;
    return { title: "You save the " + PIECE[piece.type], text: "They threatened " + move.san + ". " +
      (move.to === square ? "The " + PIECE[piece.type] + " on " + square + " now holds." : "Your " + PIECE[piece.type] + " escapes to " + square + ".") };
  }
}

export function outcome(played: Move[]) {
  const first = played[0]!, last = played.at(-1)!;
  const board = new Chess(last.after);
  const delta = gain(first.before, board);
  const mate = mateDiagram(board);
  const taken = played.filter(m => m.captured || m.promotion);
  const promotions = taken.some(m => m.promotion);
  const { won, lost } = traded(played, first.color);
  const single = !promotions && !lost.length && won.length === 1 ? won[0] : null;
  const risk = board.isGameOver() ? { cost: 0, target: undefined } : exposure(board, first.color);
  // A loose pawn doesn't undo a won knight. It gets a warning, not the title.
  const unsettled = board.isCheck() || risk.cost >= Math.max(delta, 2);
  const saved = delta <= 0 && !board.isGameOver() ? savedPiece(played, board, -delta) : null;
  const title = mate ? (last.color === first.color ? "Checkmate" : "They deliver mate")
    : board.isDraw() ? "Draw" : unsettled && !saved ? (delta > 0 ? "Ahead so far · +" + delta : delta < 0 ? "Behind so far · " + delta : "Even so far")
    : delta > 0 ? (single ? "You win the " + single : "Material gained") + " · +" + delta
    : saved ? saved.title : delta < 0 ? "Your best move · " + delta : (taken.length ? "Even exchange" : "Nothing lost");
  const key = (delta > 0 ? taken.findLast(m => m.color === first.color) : null) ?? first;
  const exchange = promotions || taken.length < 2 ? null
    : won.length && lost.length ? "You traded " + pieces(lost) + " for " + pieces(won) + "."
    : won.length ? "After the exchanges you’ve gained " + pieces(won) + "."
    : lost.length ? "It cost you " + pieces(lost) + "."
    : "Both sides took " + pieces(taken.flatMap(m => m.color === first.color && m.captured ? [PIECE[m.captured]] : [])) + ".";
  const story = saved ? saved.text + (lost.length && !won.length ? " It cost " + pieces(lost) + "." : "") : delta < 0 && !unsettled
    ? (exchange ?? (lost.length ? "It cost you " + pieces(lost) + "." : moveCaption(key, first.color))) + " Stockfish found nothing clearly better."
    : exchange ?? moveCaption(key, first.color);
  const text = story + (risk.target && !saved ? " Watch your " + PIECE[risk.target.captured!] + " on " + risk.target.to + ". They can win it next." : "");
  return { delta, title, text: mate?.text ?? text, key };
}

export function resultCard(stage: Stage, played: Move[], host: HTMLElement) {
  const { delta, key } = outcome(played);
  const last = played.at(-1)!;
  const bar = el("div", el("span", "Material change"), el("i"), el("b", (delta > 0 ? "+" : "") + delta));
  bar.className = "line-balance";
  bar.style.setProperty("--change", Math.min(50, Math.abs(delta) * 50 / 9) + "%");
  bar.dataset.negative = String(delta < 0);
  const rail = el("div");
  rail.className = "line-path";
  const us = played[0]!.color;
  let revision = 0;
  const select = (i: number) => {
    const move = played[i]!;
    if (stage.fen !== move.after) stage.step(move);
    const caption = markMove(stage, move, us);
    stage.el.setAttribute("aria-label", move.san + ". " + caption);
    if (move === last && key !== last && !last.san.endsWith("#") &&
      !played.slice(played.indexOf(key) + 1).some(m => m.from === key.to || m.to === key.to)) {
      if (key.piece === "n") stage.knightArrow(key.from, key.to, "good");
      else stage.arrow(key.from, key.to, "good", { stopShort: true });
    }
    [...rail.children].forEach((button, j) => button.setAttribute("aria-pressed", String(j === i)));
  };
  played.forEach((move, i) => {
    const pick = uiButton(move.san, () => { revision++; select(i); }, "quiet");
    pick.title = moveCaption(move, us);
    pick.onkeydown = event => {
      const index = event.key === "ArrowLeft" ? i - 1 : event.key === "ArrowRight" ? i + 1 : -1;
      const button = rail.children[index] as HTMLButtonElement | undefined;
      if (!button) return;
      event.preventDefault();
      button.focus();
      button.click();
    };
    rail.append(pick);
  });
  const replay = uiButton("Replay line", async () => {
    const current = ++revision;
    stage.set(played[0]!.before);
    for (let i = 0; i < played.length; i++) {
      await wait(i ? 690 : 230);
      if (current !== revision || !rail.isConnected) return;
      select(i);
    }
  });
  host.replaceChildren(bar, rail, replay);
  select(played.length - 1);
}

function finished(played: Move[], rest: readonly LineStep[]) {
  const last = played.at(-1)!, us = played[0]!.color;
  const board = new Chess(last.after);
  if (!board.isGameOver() && !board.isCheck() && played.length > 1 && !rest.some(m => m.san.endsWith("#"))) {
    const forcing = !!rest[0] && /[x+=]/.test(rest[0].san);
    const risk = exposure(board, us).cost, won = gain(played[0]!.before, board);
    // Won more than they can win back: stop here, don't ask for quiet moves.
    if (!forcing && !last.captured && won > 0 && risk < won) return true;
    // A piece still hangs: play on until it is dealt with.
    if (risk >= 3 && risk >= won && played.length < 10) return false;
  }
  return settled(played[0]!.before, played, rest) || (played.length >= 16 && !rest.some(m => m.san.endsWith("#")));
}

/** A stored line may end right on the capture. Get the reply before
 * presenting a material balance. Bound engine work on long positional lines. */
export async function nextStep(owner: Credentials, played: Move[], rest: readonly LineStep[]) {
  if (finished(played, rest)) return [];
  if (rest.length === 1) {
    // The known line runs out after this move. Look past it before it is played.
    const next = new Chess(played.at(-1)!.after).move(rest[0]!.uci);
    if (!finished([...played, next], [])) void lineFrom(owner, next.after);
  }
  if (rest.length) return rest;
  const more = await lineFrom(owner, played.at(-1)!.after);
  if (!more.line.length) throw Error("No continuation available");
  return more.line;
}

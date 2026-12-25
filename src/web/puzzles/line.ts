import { Chess, type Move } from "chess.js";
import { costOf } from "../../domain/reason.ts";
import type { Level } from "../../domain/level.ts";
import { captureExchange, passPosition } from "../../domain/threats.ts";
import type { LineStep } from "../../domain/types.ts";
import type { GameContext } from "../../puzzles/types.ts";
import { gain, settled } from "../../puzzles/payoff.ts";
import { Stage, wait } from "../analysis/shared/stage.ts";
import { explainReply, immediate } from "../analysis/shared/lesson.ts";
import { el } from "../games/dom.ts";
import type { Credentials } from "../games/api.ts";
import { storyPlayer } from "../marks/player.ts";
import { mistakeStory, type Beat } from "../marks/story.ts";
import { moveCaption, PIECE } from "../moveCaption.ts";
import { uiButton } from "../ui/button.ts";
import { mateDiagram } from "./mate.ts";
import "./line.css";

/** Why this board is here again. */
export function comeback({ at, solved }: { at: number; solved: boolean }) {
  // By the calendar: an evening board is from yesterday the next morning.
  const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(Date.now()) - midnight(at)) / 86_400_000);
  const when = days < 1 ? "earlier today" : days === 1 ? "yesterday" : days + " days ago";
  return solved ? `You solved this ${when}. Do you still see it?` : `Back again: you missed this ${when}.`;
}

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

export function gameLabel({ opponent, moveNumber, timeClass }: Pick<GameContext, "opponent" | "moveNumber" | "timeClass">) {
  return ["Your game vs " + opponent, "move " + moveNumber, timeClass && timeClass[0]!.toUpperCase() + timeClass.slice(1)].filter(Boolean).join(" · ");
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

/** Tell what a move that already stands on the board allows. The first beat only draws. */
async function tell(stage: Stage, beats: readonly Beat[], active: () => boolean, say: (sentence: string, first: boolean) => void) {
  for (const [i, { move, marks, say: sentence }] of beats.entries()) {
    // Long enough to read the sentence and find it on the board.
    if (i) await wait(Math.max(1400, 700 + beats[i - 1]!.say.length * 38));
    if (!active()) return;
    say(sentence, !i);
    stage.clear();
    if (i) await stage.play(move, true, 360);
    else stage.wash(move.from, move.to);
    if (!active()) return;
    for (const mark of marks) stage.mark(mark);
  }
}

/** What a wrong move costs, in the words and marks of game review. No beats: nothing falls that the board can show. */
export function against(made: Move, line: readonly LineStep[]): { title: string; beats: Beat[] } | null {
  const replyLine = line.map(step => step.san);
  const beats = mistakeStory({ san: made.san, fenBefore: made.before, best: null, bestLine: [], replyLine });
  if (!beats) return null;
  if (beats.at(-1)!.move.san.endsWith("#")) return { title: "That allows checkmate", beats };
  const cost = costOf(made.before, made.san, replyLine, "your")!;
  if (cost.kind === "castling") return { title: "You can no longer castle", beats };
  const take = beats[cost.at + 1]!.move;
  const got = [made.captured, beats[cost.at + 2]?.move.captured].flatMap(type => type ? [PIECE[type]] : []);
  // A piece for the same piece is a trade. What the move cost lies elsewhere.
  if (take.captured && got.includes(PIECE[take.captured])) return null;
  return { beats, title: take.captured ? "You lose your " + PIECE[take.captured] + (got.length ? " for " + pieces(got) : "") : "They get a new " + PIECE[take.promotion!] };
}

/** Moves of a line that went well. The win in it is told like a replay, other moves in plain words.
 * `short` stops once it is won. */
export function lineBeats(moves: readonly Move[], short = false): Beat[] {
  const first = moves[0]!, us = first.color;
  // The story compares with a move that wins nothing.
  const quiet = new Chess(first.before).moves({ verbose: true }).filter(m => m.lan !== first.lan).sort((a, b) => Number(!!a.captured) - Number(!!b.captured))[0];
  const won = quiet && mistakeStory({ san: quiet.san, fenBefore: first.before, best: { san: first.san, uci: first.lan, from: first.from, to: first.to }, bestLine: moves.map(m => m.san), replyLine: [] })
    ?.filter(beat => beat.better);
  return moves.slice(0, short && won?.length || moves.length).map((move, i) => {
    const beat = won?.[i];
    return { move, better: true, marks: beat?.marks ?? [],
      say: beat ? beat.say.replace(/^Better: (castle)?/, (_, castle) => castle ? "You castle" : "").replace(/^./, c => c.toUpperCase()) : moveCaption(move, us) };
  });
}

/** A worse move that loses no piece. The reply may still take a pawn, or trade. */
export function smallCost(made: Move, [reply]: readonly LineStep[]) {
  const board = new Chess(made.after), take = board.move(reply!.uci);
  if (!take.captured) return "Nothing falls at once, but your position gets harder.";
  return !made.captured && captureExchange(new Chess(made.after), take) >= 100 ? "That costs you a " + PIECE[take.captured] + "." : "Your position gets harder.";
}

/** Play the punishment of a wrong move. `say` gets the verdict at once and each step as it is shown:
 * the player knows what went wrong and may go on before the rest has played. */
export async function punish(stage: Stage, owner: Credentials, made: Move, known: readonly LineStep[] = [], active = () => stage.el.isConnected,
  say: (title: string, text: string, first: boolean) => void = () => {}, quiet?: (line: readonly LineStep[]) => { title: string; text: string }, level: Level = 0) {
  const board = new Chess(made.after);
  if (board.isGameOver()) {
    say(board.isStalemate() ? "Stalemate" : "Game over", board.isStalemate() ? (markMove(stage, made, made.color, true), "They have no move left, so it is a draw.") : "The game ends after " + made.san + ".", true);
    return;
  }
  const line = known.length ? known : (await lineFrom(owner, made.after)).line;
  if (!line.length) throw Error("No reply available");
  if (!active()) return;
  const told = against(made, line);
  if (told) {
    await tell(stage, told.beats, active, (sentence, first) => say(told.title, sentence, first));
    return;
  }
  const reply = new Chess(made.after).move(line[0]!.uci);
  const { title, text } = quiet?.(line) ?? { title: "There was something better", text: "Nothing falls at once." };
  say(title, "They answer " + reply.san + ". " + text, true);
  await wait(400);
  if (!active()) return;
  stage.clear();
  await stage.play(reply);
  // Nothing falls that a sentence could name. A strong player sees more in the next moves than in words.
  for (const { uci } of level > 1 ? line.slice(1, 5) : []) {
    await wait(900);
    if (!active()) return;
    await stage.play(new Chess(stage.fen).move(uci), true, 360);
  }
}

// Track a saved piece through the actual moves, including a retreat. Only
// name it as safe when there is no profitable capture in the final position.
export function savedPiece(played: Move[], board: Chess, paid: number) {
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
    return { title: "You save the " + PIECE[piece.type], text: "They wanted to take your " + PIECE[piece.type] + " on " + move.to + ". " +
      (move.to === square ? "Now it is safe." : "It gets away to " + square + ".") };
  }
}

export function outcome(played: Move[], level: Level = 0) {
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
    : board.isDraw() ? "Draw" : unsettled && !saved ? (delta > 0 ? "Ahead so far" : delta < 0 ? "Behind so far" : "Even so far")
    : delta > 0 ? (single ? "You win the " + single : "You win material")
    : saved ? saved.title : delta < 0 ? "The best you had" : (taken.length ? "Even trade" : "Good move");
  const key = (delta > 0 ? taken.findLast(m => m.color === first.color) : null) ?? first;
  const exchange = promotions || taken.length < 2 ? null
    : won.length && lost.length ? "You traded " + pieces(lost) + " for " + pieces(won) + "."
    : won.length ? title.endsWith(" " + single) ? "The other captures are an even trade." : "You end up with " + pieces(won) + "."
    : lost.length ? "It cost you " + pieces(lost) + "."
    : "Both sides took " + pieces(taken.flatMap(m => m.color === first.color && m.captured ? [PIECE[m.captured]] : [])) + ".";
  const story = saved ? saved.text + (lost.length && !won.length ? " It cost " + pieces(lost) + "." : "") : delta < 0 && !unsettled
    ? (exchange ?? (lost.length ? "It cost you " + pieces(lost) + "." : moveCaption(key, first.color))) + " There was nothing better."
    : exchange ?? moveCaption(key, first.color);
  const text = story + (risk.target && !saved && (level < 2 || risk.cost > 2) ? " Watch your " + PIECE[risk.target.captured!] + " on " + risk.target.to + ". They can win it next." : "");
  return { delta, title, text: mate?.text ?? text, mate: !!mate, quiet: title === "Good move" && !risk.target };
}

/** The way to see a finished line again, step by step. The board keeps the end of it until then. */
export function resultCard(stage: Stage, beats: readonly Beat[], host: HTMLElement, say: (sentence: string, beat?: Beat) => void) {
  const steps = el("div");
  steps.className = "line-path";
  const play = uiButton("", () => player.toggle(), "quiet");
  play.classList.add("line-again");
  const player = storyPlayer({ stage, play, steps, say: sentence => say(sentence, beats[player.at]), label: "▶ Show again" });
  player.load(beats);
  host.replaceChildren(play, steps);
  return player;
}

/** Is the point of the line made? A strong player goes on as long as the line still wins more, also through a quiet move. */
export function finished(played: Move[], rest: readonly LineStep[], level: Level = 0) {
  const last = played.at(-1)!, us = played[0]!.color;
  const board = new Chess(last.after);
  if (level > 1 && rest.length > 1 && played.length < 10 && !board.isGameOver()) {
    const end = new Chess(rest.at(-1)!.fen), now = gain(played[0]!.before, board);
    if (!exposure(end, us).cost && gain(played[0]!.before, end) - now >= 1) return false;
  }
  if (!board.isGameOver() && !board.isCheck() && played.length > 1 && !rest.some(m => m.san.endsWith("#"))) {
    // A check alone is no reason to go on. Finding quiet checks after the win is a new puzzle.
    const forcing = !!rest[0] && /[x=]/.test(rest[0].san);
    const risk = exposure(board, us).cost, won = gain(played[0]!.before, board);
    // Won more than they can win back: stop here, don't ask for quiet moves or one more pawn.
    if (!last.captured && won > 0 && (forcing ? won - risk >= 3 : risk < Math.max(won, 2))) return true;
    // They just took back, nothing of yours hangs and your next move is quiet: the exchange is over.
    if (last.captured && last.color !== us && rest[0] && !forcing && risk < 2) return true;
    // A piece still hangs: play on until it is dealt with.
    if (risk >= 3 && risk >= won && played.length < 10) return false;
  }
  return settled(played[0]!.before, played, rest) || (played.length >= 16 && !rest.some(m => m.san.endsWith("#")));
}

/** A stored line may end right on the capture. Get the reply before
 * presenting a material balance. Bound engine work on long positional lines. */
export async function nextStep(owner: Credentials, played: Move[], rest: readonly LineStep[], level: Level = 0) {
  if (finished(played, rest, level)) return [];
  if (rest.length === 1) {
    // The known line runs out after this move. Look past it before it is played.
    const next = new Chess(played.at(-1)!.after).move(rest[0]!.uci);
    if (!finished([...played, next], [], level)) void lineFrom(owner, next.after);
  }
  if (rest.length) return rest;
  const more = await lineFrom(owner, played.at(-1)!.after);
  if (!more.line.length) throw Error("No continuation available");
  return more.line;
}

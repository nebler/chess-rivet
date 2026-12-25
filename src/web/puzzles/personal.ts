import { Chess, type Move, type Square } from "chess.js";
import type { Judgment, Receipt, Submission } from "../../drill/judge.ts";
import type { LineStep } from "../../domain/types.ts";
import { costOf, missedBy } from "../../domain/reason.ts";
import { whenDue } from "../../domain/recall.ts";
import { passPosition, victimSquare, winPercentOfCp } from "../../domain/threats.ts";
import { gain } from "../../puzzles/payoff.ts";
import type { CatalogAssignment, CatalogReceipt, OwnAssignment } from "../../puzzles/types.ts";
import { Stage, wait, type MoveRef } from "../analysis/shared/stage.ts";
import { playSound } from "../boardTools.ts";
import type { Credentials } from "../games/api.ts";
import { el } from "../games/dom.ts";
import { mistakeStory, quietStory, type Beat } from "../marks/story.ts";
import { PIECE } from "../moveCaption.ts";
import { boardFrame } from "../ui/board-frame.ts";
import { uiButton } from "../ui/button.ts";
import { comeback, drillRequest, finished as settledLine, gameLabel, highlight, exposure, leadIn, lineBeats, markMove, nextStep, outcome, punish, resultCard, savedPiece, search, smallCost } from "./line.ts";

const close = "Close, but there is better";
const step = ({ san, lan, from, to }: Move) => ({ san, uci: lan, from, to });

export function position(fen: string, evaluation?: OwnAssignment["evaluation"]) {
  const color = fen.split(" ")[1] === "w" ? "white" : "black";
  const stage = new Stage(color, { coords: true });
  stage.set(fen);
  const frame = boardFrame(stage.el, evaluation ? { evaluation: color, className: "rv-board" } : {});
  function evaluate() {
    if (!evaluation) return;
    const value = (evaluation.mate ?? evaluation.cp) * (color === "white" ? 1 : -1);
    const score = (value > 0 ? "+" : value < 0 ? "-" : "") +
      (evaluation.mate ? "M" + Math.abs(value) : (Math.abs(value) / 100).toFixed(1));
    frame.evaluate(winPercentOfCp(evaluation.cp), score);
  }
  evaluate();
  return { stage, frame, evaluate };
}

const quietAhead = (made: Move, rest: readonly LineStep[]) => !/[x+=]/.test(made.san) && !rest.slice(0, 4).some(step => /[x+=#]/.test(step.san));

type Options = {
  /** What was already answered on another board: the square in danger, the move, or both. */
  initial?: { move: string | null; square: string | null; tapped: boolean };
  owner: Credentials;
  assignment: OwnAssignment;
  board: ReturnType<typeof position>;
  prompt: HTMLElement;
  hinted: boolean;
  /** The first move came from the keyboard on another board. */
  keyboard?: boolean;
  onHint: () => void;
  onGrade: (receipt: Receipt) => void;
  finish: (host: HTMLElement, receipt: Receipt) => void;
  skip?: HTMLElement;
  reload: () => void;
  defer?: () => void;
};

/** A mistake costs at least this much win chance. Less than that, with nothing lost on the board, is no miss. */
const MISTAKE = 10;

/** One scheduled decision, including its follow-ups. A miss locks the score
 * immediately. Practice after that is local and never consumes a second turn. */
export function solvePersonal(options: Options) {
  const { owner, assignment: a, board: { stage, frame, evaluate }, prompt, skip } = options;
  const level = a.level ?? 0;
  const root = new Chess(a.fen), us = root.turn();
  const side = us === "w" ? "White" : "Black";
  const title = el("h2"), note = el("p"), card = el("div"), due = el("small"), actions = el("div"), footer = el("div");
  const origin = el("small", gameLabel(a.context));
  origin.className = "line-origin";
  prompt.classList.add("line-prompt");
  actions.className = "line-actions";
  card.className = "line-result";
  due.className = "line-due";
  footer.className = "line-footer";
  title.setAttribute("role", "status");
  prompt.replaceChildren(origin, title, note, card, due, actions, footer);
  const history = a.context.leadIn;
  let hinted = options.hinted;
  /** The first hint of a strong player says what kind of move it is. Only the second one names the piece. */
  let nudged = level < 2;
  let square: string | null = null;
  let input: Submission | undefined;
  let receipt: Receipt | undefined;
  let tried = false;
  const played: Move[] = [];
  let rest: readonly LineStep[] = [];
  let keyboard = !!options.keyboard;
  const focus = () => {
    if (keyboard) stage.el.querySelector<HTMLElement>('.an-key[tabindex="0"]')?.focus({ preventScroll: true });
  };
  function lock(message: string) {
    keyboard ||= !!stage.el.querySelector(":focus-visible");
    stage.playable(null);
    title.textContent = message;
    note.textContent = "";
    actions.replaceChildren();
    prompt.setAttribute("aria-busy", "true");
  }
  function show(heading: string, text: string, ...buttons: HTMLElement[]) {
    prompt.removeAttribute("aria-busy");
    title.textContent = heading;
    note.textContent = text;
    actions.replaceChildren(...buttons);
  }
  function hint() {
    hinted = true;
    if (!receipt) options.onHint();
  }
  function run(work: () => Promise<void>) {
    void work().catch(() => {
      if (!stage.el.isConnected) return;
      show("Couldn’t check the line", "Your move is kept. Try the check again.",
        uiButton("Check again", () => { lock("Checking…"); run(work); }, "primary"), ...(skip ? [skip] : []));
    });
  }
  async function commit() {
    if (receipt) return true;
    const answer = await drillRequest<Receipt | { status: "expired" | "indeterminate" }>(owner, "attempts", { ...input, hinted });
    if (!stage.el.isConnected) return false;
    if (answer.status !== "graded") { ungraded(answer.status); return false; }
    receipt = answer;
    options.onGrade(answer);
    return true;
  }
  function ungraded(status: string) {
    const defer = options.defer;
    card.replaceChildren();
    show("That move wasn’t checked", status === "indeterminate" ? "It doesn’t count. Set the board up and try again." : "The board was open for too long. Set it up again.",
      uiButton("Set up the board", options.reload, "primary"), ...(skip ? [skip] : []),
      ...(defer && status === "indeterminate" ? [uiButton("Leave it for today", defer, "quiet")] : []));
  }
  /** Say when the idea returns, so a miss is not the end of it. */
  function finish() {
    if (!receipt) return;
    const { dueAt, clean } = receipt;
    due.textContent = dueAt === undefined ? "" : dueAt === null ? "You keep getting this right. It won’t come back."
      : (clean ? "Comes back " : "You’ll see this one again ") + whenDue(dueAt, Date.now()) + ".";
    options.finish(footer, receipt);
  }
  async function start() {
    lock("How the position arose");
    frame.evaluate(null);
    stage.set(a.fen);
    await leadIn(stage, history);
    if (!stage.el.isConnected) return;
    choose();
  }
  function choose(marked?: Square) {
    stage.set(a.fen);
    evaluate();
    highlight(stage, history?.moves.at(-1));
    square = null;
    // The answer is only offered after a try.
    const help = uiButton("Show hint", () => {
      hint();
      if (!nudged) { nudged = true; note.textContent = a.hints.threat; return; }
      help.remove();
      const from = a.hints.square as Square | null, piece = from && root.get(from);
      if (!piece) { note.textContent = a.hints.threat; return; }
      stage.ring(from, "good");
      note.textContent = (a.needsSquare && !square ? "Look at your " : "Move your ") + PIECE[piece.type] + " on " + from + ".";
    });
    const again = uiButton("Last moves", () => run(start), "quiet");
    const controls = [help, ...(tried ? [uiButton("Show answer", () => run(answer), "quiet")] : skip ? [skip] : []),
      ...(history?.moves.length && !tried ? [again] : [])];
    // A board that returns says so, or it looks as if nothing was remembered.
    const returned = a.context.last && !tried ? comeback(a.context.last) + " " : "";
    const move = (text = returned + "You played " + a.context.playedSan + " in the game.") => {
      show(a.clearAnswer ? "Find the best move" : "Find a better move", text, ...controls);
      stage.playable({ color: us, onMove: play });
      focus();
    };
    if (!a.needsSquare) { move(); return; }
    const mark = (picked: Square) => { square = picked; move(danger(picked)); };
    if (marked) { mark(marked); return; }
    show("What are they attacking?", returned + "Tap your piece in danger.", ...controls);
    stage.pickSquare("Which of your pieces is under attack?", picked => {
      if (root.get(picked)?.color !== us) { note.textContent = "Tap one of your " + side.toLowerCase() + " pieces."; return; }
      mark(picked);
    });
    focus();
  }
  /** Answer the first question on the board at once, right or wrong. */
  function danger(picked: Square) {
    const at = a.hints.square as Square;
    const takes = passPosition(root)?.moves({ verbose: true }).filter(m => m.captured && victimSquare(m) === at) ?? [];
    stage.clear();
    for (const from of new Set(takes.map(m => m.from))) stage.mark({ kind: "arrow", from, to: at, by: "them" });
    stage.mark({ kind: "tilt", at });
    const name = "your " + PIECE[root.get(at)!.type] + " on " + at;
    return (picked === at ? "Yes, " + name + "." : "Not that one: it is " + name + ".") + " Now find a move that helps.";
  }

  function play(choice: MoveRef) {
    const made = new Chess(stage.fen).move(choice);
    lock("Checking " + made.san + "…");
    stage.clear();
    frame.evaluate(null);
    due.textContent = "";
    // The player just made this move, so it lands quickly.
    const landed = stage.play(made, !!played.length || tried || !options.initial || options.initial.tapped, 120).then(() => {
      // Mate and stalemate are facts of the position. The engine still grades the move.
      const board = new Chess(made.after);
      if (!stage.el.isConnected || prompt.getAttribute("aria-busy") !== "true" || !(board.isCheckmate() || board.isStalemate())) return;
      title.textContent = (board.isCheckmate() ? "Checkmate" : "Stalemate") + " · " + made.san;
      note.textContent = markMove(stage, made, us);
    });
    if (!input) input = { assignmentId: a.id, attemptId: crypto.randomUUID(), square: square ?? a.danger ?? null, move: made.lan };
    run(async () => {
      let passed: boolean;
      let branch: readonly LineStep[];
      let verdict: Extract<Judgment, { status: "graded" }> | undefined;
      if (!played.length && !receipt) {
        // The engine checks the move while it travels.
        const [judged] = await Promise.all([
          drillRequest<Judgment | { status: "expired" }>(owner, "preview", input), landed]);
        if (!stage.el.isConnected) return;
        if (judged.status !== "graded") { input = undefined; ungraded(judged.status); return; }
        verdict = judged;
        passed = verdict.movePassed;
        branch = verdict.candidateLine;
        if (passed && (hinted || verdict.squarePassed === false) && !await commit()) return;
      } else if (rest[0]?.uci === made.lan) {
        await landed;
        if (!stage.el.isConnected) return;
        passed = true;
        branch = rest;
      } else {
        const [checked] = await Promise.all([search(owner, made.before, made.lan), landed]);
        if (!stage.el.isConnected) return;
        passed = checked.accepted && (played.length > 0 || made.san !== a.context.playedSan);
        branch = checked.line;
      }
      if (!passed) { await missed(made, branch, verdict); return; }
      rest = branch.slice(1);
      played.push(made);
      title.textContent = "Good move · " + made.san;
      note.textContent = markMove(stage, made, us, false, true);
      stage.badge(made.to, "good");
      const lesson = played.length === 1 && compared(made, branch, verdict ?? receipt!);
      run(lesson ? () => explain(lesson) : progress);
    });
  }

  async function missed(made: Move, branch: readonly LineStep[], verdict?: Extract<Judgment, { status: "graded" }>) {
    if (!receipt && played.length) hint();
    playSound("miss");
    tried = true;
    if (stage.fen !== made.after) stage.set(made.after);
    let stopped = false;
    let saved: Promise<boolean> | undefined;
    const repeat = !played.length && made.san === a.context.playedSan;
    // Save the miss while the reply is played. An attempt that can't be graded stops the reply.
    const save = () => saved ??= commit().then(graded => { stopped ||= !graded; return graded; }, error => { stopped = true; throw error; });
    await punish(stage, owner, made, branch.slice(1), () => stage.el.isConnected && !stopped, (heading, text, first) => {
      if (!first) { if (!stopped) note.textContent = text; return; }
      const free = heading === close;
      if (free) input = undefined;
      title.textContent = heading;
      note.textContent = (repeat ? "You played this in the game too. " : "") + text;
      const offer = () => {
        if (!played.length) rest = receipt?.bestLine ?? [];
        const retry = uiButton("Try again", () => {
          stopped = true;
          stage.set(made.before);
          if (!played.length) choose(); else follow();
        }, "primary");
        const give = uiButton("Show answer", () => { stopped = true; run(answer); }, "quiet");
        prompt.removeAttribute("aria-busy");
        actions.replaceChildren(retry, ...(free ? skip ? [skip] : [] : [give]));
        if (receipt && !free) due.textContent = receipt.dueAt ? "You’ll see this one again " + whenDue(receipt.dueAt, Date.now()) + "." : "";
        if (keyboard) retry.focus();
      };
      if (free) offer();
      else void save().then(graded => { if (graded && stage.el.isConnected) offer(); }, () => { /* `run` reports it. */ });
    }, line => {
      const reply = line.map(step => step.san), best = verdict?.bestLine.map(step => step.san) ?? [];
      const chance = best.some(san => san.endsWith("#")) ? "But you had a checkmate here."
        : best.length && missedBy(made.before, made.san, best, reply, "you") ? "But you could win something here." : "";
      return verdict && !repeat && !chance && verdict.drop < MISTAKE
        ? { title: close, text: "You lose nothing, so this try doesn’t count. Look once more." }
        : { title: "There is something better", text: chance || smallCost(made, line) };
    }, level);
    await saved;
  }

  /** After a try, or two: the better move, played out. */
  async function answer() {
    lock("The answer");
    due.textContent = "";
    // Nothing was held against the player so far. Reading the answer counts as help.
    if (!input) {
      hint();
      input = { assignmentId: a.id, attemptId: crypto.randomUUID(), square: a.needsSquare ? a.hints.square : square ?? a.danger ?? null, move: new Chess(a.fen).move(a.hints.answer!).lan };
    }
    if (!await commit() || !receipt) return;
    const from = played.at(-1)?.after ?? a.fen;
    if (!rest.length) rest = receipt.bestLine;
    const moves: Move[] = [];
    const board = new Chess(from);
    while (rest.length && !(moves.length > 1 && settledLine([...played, ...moves], rest, level))) { moves.push(board.move(rest[0]!.uci)); rest = rest.slice(1); }
    // The mistake was just told. Show only the move that was better.
    const better = played.length ? null : compared(moves[0]!, receipt.bestLine, receipt)?.beats.filter(beat => beat.better)
      .map(beat => ({ ...beat, say: beat.say.replace(/^This time (.)/, (_, first) => first.toUpperCase()) }));
    // A quiet move in the middle of a line is there to save something.
    const saved = played.length && !moves[0]!.captured ? savedPiece([moves[0]!], new Chess(moves[0]!.after), 0) : undefined;
    await present(better ?? (saved ? lineBeats(moves.slice(0, 1)).map(beat => ({ ...beat, say: beat.say + " " + saved.text })) : lineBeats(moves, true)), "The answer · " + moves[0]!.san);
  }

  /** A better move that wins nothing itself is only worth something next to the game move. Tell both,
   * when the board can show what the game move cost. */
  function compared(made: Move, line: readonly LineStep[], { punishLine }: Pick<Receipt, "punishLine">) {
    const mine = line.map(step => step.san), reply = punishLine.slice(1).map(step => step.san), game = a.context.playedSan;
    if (mine.some(san => san.endsWith("#")) || missedBy(a.fen, game, mine, reply, "you")) return null;
    const both = { san: game, fenBefore: a.fen, best: step(made), bestLine: mine, replyLine: reply };
    // No simple reason for the move: a strong player sees both lines, unless the better one is worth finding move by move.
    const story = mistakeStory(both) ?? (level > 1 && quietAhead(made, line.slice(1)) ? quietStory(both, null, true) : null);
    if (!story) return null;
    const cost = costOf(a.fen, game, reply, "your"), end = story.at(-1)!.say;
    const lost = cost && cost.kind !== "castling" && story[cost.at + 1]?.move.captured;
    const held = lost && /gets away|can take your|guards your|stays guarded/.test(end);
    const mated = story.some(beat => !beat.better && beat.move.san.endsWith("#"));
    const stopped = mated && !new Chess(made.after).moves().some(san => san.endsWith("#"));
    const after = new Chess(a.fen);
    for (const san of mine) after.move(san);
    const drawn = new Chess(new Chess(a.fen).move(game).after).isStalemate() && !new Chess(made.after).isStalemate();
    const kept = gain(a.fen, after), risk = exposure(new Chess(made.after), us).cost;
    // Proved on the board, in the move and in the line behind it.
    const point = stopped ? "" : drawn ? "they can still move" : kept >= 0 && !risk ? "you lose nothing" : kept > -2 && risk < 2 ? "you lose no piece" : "";
    return {
      title: stopped ? "You stop the checkmate"
        : held ? "You keep your " + PIECE[lost] : "Good move · " + made.san,
      beats: story.map(beat => ({ ...beat, say: beat.better ? beat.say.replace(/^Better: (castle|take)?/, (_, verb) => "This time " + (verb ? "you " + verb : "")) +
          (stopped ? " They have no checkmate now." : "") : beat.say })).map((beat, i, all) =>
        // The move itself says nothing of why. That nothing falls any more is the point.
        i === all.length - 1 && point && / goes to \w\d\.$/.test(beat.say) ? { ...beat, say: beat.say.slice(0, -1) + ", and " + point + "." } : beat),
    };
  }

  async function explain({ title: heading, beats }: NonNullable<ReturnType<typeof compared>>) {
    const pause = wait(1000);
    if (!await commit()) return;
    await pause;
    if (!stage.el.isConnected) return;
    await present(beats, heading);
  }

  /** The end of a position: one line of result, the steps to look at again, and the way on. */
  async function present(beats: Beat[], heading: string) {
    show(heading, "");
    playSound("correct");
    // First what the game move led to, then the move just found. The title says which of the two is on the board.
    const before = "In the game: " + a.context.playedSan;
    const replay = resultCard(stage, beats, card, (sentence, beat) => {
      note.textContent = sentence;
      const now = !beat || beat.better ? heading : before;
      if (title.textContent !== now) title.textContent = now;
    });
    finish();
    if (keyboard) footer.querySelector<HTMLElement>("button, a")?.focus({ preventScroll: true });
    replay.toggle();
  }

  async function progress() {
    // Long enough to read "Good move" before their reply takes its place.
    const pause = wait(rest.length > 1 ? 900 : 300);
    // A quiet move is the whole answer. Guessing the next quiet move would only punish a good one.
    rest = played.length === 1 && quietAhead(played[0]!, rest) ? [] : await nextStep(owner, played, rest, level);
    if (!stage.el.isConnected) return;
    if (!rest.length) {
      // What happened on the board is known. Show it while the attempt is saved.
      const result = outcome(played, level), game = a.context.playedSan;
      const text = result.quiet ? "It wins nothing yet, but it is better than " + game + ", your move in the game."
        : result.text + " In the game you played " + game + ".";
      show(result.title, text);
      prompt.setAttribute("aria-busy", "true");
      const beats = lineBeats(played);
      resultCard(stage, beats, card, sentence => { note.textContent = sentence; });
      if (!result.mate) {
        stage.clear();
        for (const mark of beats.at(-1)!.marks) stage.mark(mark);
      }
      if (!await commit() || !receipt) return;
      show(result.title, text);
      finish();
      playSound("correct");
      if (keyboard) footer.querySelector<HTMLElement>("button, a")?.focus({ preventScroll: true });
      return;
    }
    if (new Chess(stage.fen).turn() === us) { follow(); return; }
    const reply = new Chess(stage.fen).move(rest[0]!.uci);
    await pause;
    if (!stage.el.isConnected) return;
    stage.clear();
    title.textContent = "Their reply · " + reply.san;
    note.textContent = "";
    await stage.play(reply);
    if (!stage.el.isConnected) return;
    stage.arrow(reply.from, reply.to, "played", { stopShort: true });
    played.push(reply);
    rest = rest.slice(1);
    run(progress);
  }
  function follow() {
    const last = played.at(-1)!;
    const expected = new Chess(stage.fen).move(rest[0]!.uci);
    const help = uiButton("Show hint", () => {
      hint();
      lock("Saving your attempt…");
      run(async () => {
        if (!await commit()) return;
        follow();
        stage.ring(expected.from, "good");
        note.textContent = "Look for a move with your " + PIECE[expected.piece] + " on " + expected.from + ".";
        actions.replaceChildren(uiButton("Show answer", () => run(answer), "quiet"));
      });
    });
    show("They played " + last.san, last.san.endsWith("+") ? "Get out of check."
      : !expected.captured && exposure(new Chess(stage.fen), us).cost >= 2 ? "They are after one of your pieces. What do you do?" : "How do you go on?",
      help, ...(tried ? [uiButton("Show answer", () => run(answer), "quiet")] : skip ? [skip] : []));
    stage.playable({ color: us, onMove: play });
    focus();
  }
  if (options.initial?.move) {
    square = options.initial.square;
    play(new Chess(a.fen).move(options.initial.move));
  } else if (options.initial?.square) choose(options.initial.square as Square);
  else run(start);
}

/** The end of a Lichess puzzle, told like a position from your own games. The score is already saved: trying again is only practice. */
export function reviewCatalog({ owner, assignment: a, receipt, board: { stage }, prompt, open, next, keyboard }: {
  owner: Credentials;
  assignment: CatalogAssignment;
  receipt: CatalogReceipt;
  board: ReturnType<typeof position>;
  prompt: HTMLElement;
  /** What to open with: what just happened, another try, or the answer. */
  open: "result" | "retry" | "answer";
  next: HTMLElement;
  keyboard: boolean;
}) {
  const us = new Chess(a.fen).turn(), level = a.level ?? 0;
  const origin = el("small", a.opening ?? "Lichess puzzle"), title = el("h2"), note = el("p"), card = el("div"), actions = el("div"), footer = el("div");
  origin.className = "line-origin";
  card.className = "line-result";
  actions.className = "line-actions";
  footer.className = "line-footer";
  title.setAttribute("role", "status");
  prompt.classList.add("line-prompt");
  prompt.replaceChildren(origin, title, note, card, actions, footer);
  const active = () => stage.el.isConnected;
  const say = (sentence: string) => { note.textContent = sentence; };
  function show(heading: string, text: string, ...buttons: HTMLElement[]) {
    title.textContent = heading;
    say(text);
    actions.replaceChildren(...buttons);
  }
  function run(work: () => Promise<void>) {
    void work().catch(() => {
      if (active()) show("Couldn’t load the line", "Your result is saved.", uiButton("Try again", () => run(work), "primary"), next);
    });
  }
  /** Moves of a line up to where nothing hangs any more, so that the result can be counted. */
  async function settle(moves: Move[], rest: readonly LineStep[], shown: boolean) {
    for (;;) {
      // Without an engine the known moves are still worth showing.
      rest = await nextStep(owner, moves, rest, level).catch(() => []);
      if (!rest.length || !active()) return;
      const move = new Chess(moves.at(-1)!.after).move(rest[0]!.uci);
      if (shown) {
        await wait(500);
        if (!active()) return;
        stage.clear();
        show((move.color === us ? "Then " : "Their reply · ") + move.san, "");
        await stage.play(move);
      }
      moves.push(move);
      rest = rest.slice(1);
    }
  }
  function end(beats: Beat[]) {
    const replay = resultCard(stage, beats, card, say);
    footer.replaceChildren(next);
    if (keyboard) next.focus({ preventScroll: true });
    return replay;
  }
  async function solved(moves: Move[], rest: readonly LineStep[]) {
    stage.badge(moves.at(-1)!.to, "good");
    show("Good move · " + moves.at(-1)!.san, "");
    await settle(moves, rest, true);
    if (!active()) return;
    const result = outcome(moves, level), beats = lineBeats(moves);
    show(result.title, result.text);
    stage.clear();
    if (result.mate) markMove(stage, moves.at(-1)!, us);
    else for (const mark of beats.at(-1)!.marks) stage.mark(mark);
    end(beats);
  }
  async function missed(made: Move) {
    const told = (heading: string, text: string, first: boolean) => {
      if (!first) { say(text); return; }
      const again = uiButton("Try again", retry, "primary");
      show(heading, text, again, uiButton("Show answer", () => run(answer), "quiet"));
      if (keyboard) again.focus();
    };
    await punish(stage, owner, made, [], active, told, line => ({ title: "There is something better",
      text: receipt.line.some(step => step.san.endsWith("#")) ? "You had a checkmate here." : smallCost(made, line) }), level)
      .catch(() => { if (active()) told("There is something better", "", true); });
  }
  function retry() {
    stage.set(a.fen);
    highlight(stage, a.lastMove);
    card.replaceChildren();
    show("Find the best move", "Your score stays the same.", uiButton("Show answer", () => run(answer), "quiet"));
    stage.playable({ color: us, onMove: choice => {
      const made = new Chess(a.fen).move(choice), known = receipt.line[a.step]?.uci === made.lan;
      keyboard = !!stage.el.querySelector(":focus-visible");
      stage.playable(null);
      stage.clear();
      show("Checking " + made.san + "…", "");
      const landed = stage.play(made, true, 120);
      run(async () => {
        const good = known || made.san.endsWith("#") || (await search(owner, a.fen, made.lan)).accepted;
        await landed;
        if (!active()) return;
        playSound(good ? "correct" : "miss");
        await (good ? solved([made], known ? receipt.line.slice(a.step + 1) : []) : missed(made));
      });
    } });
    if (keyboard) stage.el.querySelector<HTMLElement>('.an-key[tabindex="0"]')?.focus({ preventScroll: true });
  }
  async function answer() {
    stage.playable(null);
    const moves = [new Chess(a.fen).move(receipt.line[a.step]!.uci)];
    show("The answer · " + moves[0]!.san, "");
    await settle(moves, receipt.line.slice(a.step + 1), false);
    if (active()) end(lineBeats(moves, true)).toggle();
  }
  if (open === "retry") retry();
  else if (open === "answer") run(answer);
  else if (receipt.solved) {
    const board = new Chess(receipt.rootFen), moves = receipt.line.map(step => board.move(step.uci));
    stage.set(board.fen());
    run(() => solved(moves, []));
  } else {
    const made = new Chess(a.fen).move(receipt.candidate.uci);
    stage.set(made.after);
    run(() => missed(made));
  }
}

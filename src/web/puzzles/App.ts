import { position, solvePersonal } from "./personal.ts";
import { gameLabel, search } from "./line.ts";
import { gain } from "../../puzzles/payoff.ts";
import { el, link } from "../games/dom.ts";
import { uiButton, uiLinkButton } from "../ui/button.ts";
import { legalTargets } from "../boardTargets.ts";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Chess, type Square } from "chess.js";
import { Effect, Queue, Schema, Stream } from "effect";
import type { Submission } from "../../drill/judge.ts";
import { lineTactics } from "../../domain/motifs.ts";
import type { LineStep } from "../../domain/types.ts";
import type { AttemptReceipt, DailyQueue, Deferral } from "../../puzzles/types.ts";
import { moveSound, playSound } from "../boardTools.ts";
import { PATIENCE_MS, puzzleUnavailable } from "../games/api.ts";
import type { PlayerProgress } from "../../progress/query.ts";
import { practiceUrl, queueText } from "../practice.ts";
import { gradeName, vocab } from "../vocab.ts";
import { stateWords } from "../ui/state.ts";
import { practiceReturn } from "../games/routes.ts";
import { symbolFor, symbolLabel } from "../symbols.ts";
import { SymbolMount } from "../symbolMount.ts";
import { Board, type BoardEvent } from "../Board.ts";
import { playFromGame, takeTurn } from "../rematch/studies.ts";
import { immediate } from "../analysis/shared/lesson.ts";
import { captureIdea, checkingIdea, clearance, lostGuard, tradeExample } from "./combination.ts";
import { mateDiagram, stalemateDiagram } from "./mate.ts";
import { moveCaption, PIECE } from "../moveCaption.ts";
import "../motion.css";
import "./puzzles.css";

const Message = UiSchema.TaggedEnum({
  PracticeProgress: { attemptId: Schema.String, next: Schema.NullOr(Schema.String), counts: Schema.String },
  SelectResult: { at: Schema.Number },
  Practice: {}, FollowHint: {}, ToggleOriginal: {}, Next: {}, Play: {}, Review: { at: Schema.Number, solution: Schema.Boolean }, Summary: {}, Submit: {}, Defer: {}, Hint: {}, ClearSquare: {}, Changed: { event: Schema.Unknown },
  Received: { value: Schema.Unknown }, Promote: { piece: Schema.String },
  Recap: { index: Schema.Number }, Replay: { index: Schema.Number }, Line: { name: Schema.String }, Preview: { index: Schema.Number },
  Follow: { event: Schema.Unknown, from: Schema.String, to: Schema.String, san: Schema.String },
  Arrival: { index: Schema.Number }, Step: { delta: Schema.Number }, ToggleLeadIn: {},
});
const Model = Schema.Struct({
  nextMoment: Schema.NullOr(Schema.String), counts: Schema.String,
  resultAt: Schema.Number, history: Schema.Unknown, summary: Schema.Unknown, queue: Schema.Unknown, receipt: Schema.Unknown, busy: Schema.Boolean, error: Schema.String,
  indeterminate: Schema.Boolean,
  selected: Schema.NullOr(Schema.String), square: Schema.NullOr(Schema.String),
  move: Schema.NullOr(Schema.String), attemptId: Schema.NullOr(Schema.String),
  promotion: Schema.NullOr(Schema.String), drag: Schema.Unknown, hint: Schema.Number,
  original: Schema.Boolean, corrected: Schema.Boolean, followMiss: Schema.Boolean, followHint: Schema.Number, index: Schema.Number, line: Schema.String, feedback: Schema.String,
  /** Lead-in replay: -1 shows the puzzle, 0 the position before the first lead-in move, k after move k. */
  preview: Schema.Number,
  /** The replay index (or lead-in preview) shown before the current one, so the board knows which way to move. */
  stepFrom: Schema.Number, recap: Schema.Boolean,
  /** The chosen move came from taps or keys, so it slides; a dropped piece is already there. */
  tapped: Schema.Boolean,
  /** The puzzle just appeared: the move that led to it slides in once. */
  intro: Schema.Boolean,
  /** The "how the position arose" replay is folded away until asked for. */
  leadInOpen: Schema.Boolean,
});
type Reviewed = { queue: DailyQueue; receipt: Exclude<AttemptReceipt, {status:"continue"}> };
function solved({ receipt }: Reviewed) {
  return receipt.status === "graded" ? receipt.movePassed : receipt.solved;
}
type Reply = { queue: DailyQueue; player: string } | { receipt: AttemptReceipt; player: string; live?: boolean } | { error: string; indeterminate?: boolean } | { deferred: true };
type Credentials = { player: string; token: string };

// A trip to a practice position or Nemesis reloads the document. Save only
// completed reviews for the active tab. The server still owns scores and turns.
export const reviewKey = "chess-rivet:daily-reviews:v1";
function savedReviews(player: string, day: string): Reviewed[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(reviewKey) ?? "null");
    if (saved?.player === player && saved.day === day && Array.isArray(saved.history)) {
      return saved.history.filter((item: Reviewed) => item?.queue?.assignment && item.queue.day === day
        && (item.receipt?.status === "graded" || item.receipt?.status === "puzzle-complete"));
    }
  } catch { /* Tab storage is optional. */ }
  return [];
}

class Request extends Command.Service<Request>()("puzzles/Request", {
  args: { submission: Schema.Unknown }, success: Message,
}) {}

type ReviewLine = "candidateLine" | "bestLine" | "punishLine";

function whyMoveWorks(root: Chess, receipt: Extract<AttemptReceipt, { status: "graded" }>, kind: string) {
  const move = receipt.candidateLine[0];
  if (!move) return "Your move passed the engine check.";
  if (move.san.endsWith("#")) return `${move.san} works. ${mateDiagram(new Chess(move.fen))!.text}`;
  const counter = receipt.punishLine[1];
  const after = new Chess(move.fen);
  if (counter?.san.endsWith("#") && !after.moves({ verbose: true }).some((reply) => reply.san.endsWith("#"))) {
    if (move.to === counter.from) return `${move.san} captures the piece that could deliver ${counter.san}.`;
    const enemy = after.turn();
    if (!after.attackers(counter.to as Square, enemy).includes(counter.from as Square)) {
      // Remove only the submitted piece to see whether it blocks the mating route.
      after.remove(move.to as Square);
      if (after.attackers(counter.to as Square, enemy).includes(counter.from as Square)) {
        return `${move.san} blocks the route to ${counter.to}, preventing ${counter.san}.`;
      }
    }
    return `${move.san} stops the threat of ${counter.san}.`;
  }
  const tactic = lineTactics(root, receipt.candidateLine.slice(0, 5)).values().next().value;
  if (tactic) return tactic;
  if (kind === "thrown-win") return `${move.san} keeps the winning position.`;
  if (receipt.bestLine[0]?.uci === move.uci) return `${move.san} is the engine’s first choice here.`;
  return `${vocab.winChance} after ${move.san} is within five points of the engine’s best move.`;
}

function gameFeedback(played: string, explanations: readonly string[]) {
  const lead = `You played ${played}`;
  const [first, ...rest] = explanations;
  if (first === lead || first?.startsWith(`${lead}.`) || first?.startsWith(`${lead} `)) {
    return [`In the game you${first.slice(3)}`, ...rest];
  }
  return [`In the game you played ${played}.`, ...explanations];
}

// Once review starts, revisiting a move must not replay the submission feedback.
const clearFollow = { move: null, promotion: null, corrected: false, recap: false, selected: null, drag: null, followMiss: false, followHint: 0 };
const fresh = {
  nextMoment: null, counts: "",
  selected: null, square: null, move: null, attemptId: null, drag: null, promotion: null,
  error: "", indeterminate: false, hint: 0, index: 0, line: "bestLine", feedback: "", preview: -1,
  original: false, corrected: false, followHint: 0, followMiss: false, stepFrom: -9, recap: false, tapped: false, intro: false, leadInOpen: false,
};

/** The answer to send once a legal move is on the board: moves submit as soon as they are made. */
function submissionFor(model: { queue: unknown; square: string | null; hint: number }, move: string, attemptId: string) {
  const assignment = (model.queue as DailyQueue | null)?.assignment;
  if (!assignment) return null;
  const submission: Submission = { assignmentId: assignment.id, attemptId, move, square: model.square,
    ...(model.hint > 0 ? { hinted: true } : {}),
    ...(assignment.source === "lichess" ? { step: assignment.step } : {}),
  };
  return submission;
}

/** ←/→ step through whichever replay is showing. Keys aimed at the board or a field keep their own meaning. */
const StepKeys = Mount.makeStream("PuzzleStepKeys", {}, (_node: HTMLElement) =>
  Stream.callback<number>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const keydown = (e: KeyboardEvent) => {
          if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          const target = e.target as HTMLElement | null;
          if (target?.closest(".board, input, textarea, select, [contenteditable], dialog, [popover]")) return;
          if (target?.closest(".puzzle-steps, .tactic-steps, .puzzle-replay, .line-picker")) e.preventDefault();
          Queue.offerUnsafe(queue, e.key === "ArrowLeft" ? -1 : 1);
        };
        document.addEventListener("keydown", keydown);
        return () => document.removeEventListener("keydown", keydown);
      }),
      (cleanup) => Effect.sync(cleanup),
    )));

/** The lead-in step on show; the puzzle itself counts as the step after the last lead-in move. */
function previewStep(model: { queue: unknown; preview: number }, moves?: number) {
  const assignment = (model.queue as DailyQueue | null)?.assignment;
  const length = moves ?? (assignment?.source === "own" ? assignment.context.leadIn?.moves.length ?? 0 : 0);
  return model.preview < 0 ? length : model.preview;
}

const tradeLines = new WeakMap<readonly LineStep[], readonly LineStep[]>();
function withTrade(line: readonly LineStep[], rootFen: string) {
  const cached = tradeLines.get(line);
  if (cached) return cached;
  const last = line.at(-1);
  const example = last && tradeExample(last, line.at(-2)?.fen ?? rootFen, line.at(-3), line.at(-2));
  const result = example ? [...line, ...[example.reply, example.take, ...(example.exposed ? [example.exposed] : [])].map(m =>
    ({ from: m.from, to: m.to, uci: m.lan, san: m.san, fen: m.after }))] : line;
  tradeLines.set(line, result);
  return result;
}

/** The moves of the line being replayed after a result, if any. */
function reviewLine(receipt: AttemptReceipt | null, line: string): readonly LineStep[] {
  if (receipt?.status === "puzzle-complete") {
    if (line === "candidateLine" && !receipt.solved) {
      // A miss starts from the actual decision, which may be partway through the puzzle.
      return receipt.reply ? [receipt.candidate, receipt.reply] : [receipt.candidate];
    }
    return line === "bestLine" ? withTrade(receipt.line, receipt.rootFen) : [];
  }
  if (receipt?.status === "graded") return receipt[line as ReviewLine] ?? [];
  return [];
}

/** Arrow keys and the three replay buttons should revisit the same positions. */
function finalTactic(line: readonly LineStep[]) {
  const check = line.at(-3), reply = line.at(-2), last = line.at(-1);
  if (!check || !reply || !last?.san.includes("x") || !check.san.endsWith("+")) return null;
  return captureIdea(check, reply, new Chess(reply.fen).move(last.uci));
}

function hintKey(assignment: NonNullable<DailyQueue["assignment"]>) {
  return `puzzle-hint:${assignment.id}:${assignment.source === "lichess" ? assignment.step : "own"}`;
}

function savedHint(assignment: DailyQueue["assignment"]) {
  if (!assignment) return 0;
  try {
    return Number(sessionStorage.getItem(hintKey(assignment))) || 0;
  } catch {
    return 0;
  }
}

function reviewState(receipt: Reviewed["receipt"]) {
  const line = receipt.status === "graded" ? (receipt.candidateLine.length ? "candidateLine" : "bestLine")
    : receipt.solved ? "bestLine" : "candidateLine";
  const index = receipt.status === "graded" ? Number(line === "candidateLine") : receipt.solved ? receipt.line.length : 1;
  return { receipt, index, line, stepFrom: index };
}

const Def = Html.component({ name: "Puzzles", model: Model, message: Message });
const AutoReply = Mount.makeStream("PuzzleReply", {}, (_node: HTMLElement) =>
  Stream.callback<number>(queue => Effect.acquireRelease(Effect.sync(() =>
    setTimeout(() => Queue.offerUnsafe(queue, 1), 750)), timer => Effect.sync(() => clearTimeout(timer)))));

const Arrival = Mount.makeStream("PuzzleArrival", { args: { length: Schema.Number } }, (_node: HTMLElement, { length }) =>
  Stream.callback<number>(queue => Effect.acquireRelease(Effect.sync(() => {
    let i = Math.max(0, length - 4);
    const timer = setInterval(() => {
      Queue.offerUnsafe(queue, ++i === length ? -1 : i);
      if (i >= length) clearInterval(timer);
    }, 365);
    return timer;
  }), timer => Effect.sync(() => clearInterval(timer)))));

// The first move swaps this board for the line board. A keyboard player's place must survive that.
let byKey = false;
addEventListener("keydown", e => { byKey = !!(e.target as HTMLElement).closest?.("button[data-square]"); }, true);
addEventListener("pointerdown", () => { byKey = false; }, true);

const personalMount = (owner: Credentials, refresh: () => Promise<PlayerProgress["ownPractice"]>) =>
  Mount.makeStream("PersonalLine", { args: { queue: Schema.Unknown, initial: Schema.Unknown, hinted: Schema.Boolean } },
    (node: HTMLElement, args) => Stream.callback<typeof Message.Type>(events => Effect.sync(() => {
      const send = (message: typeof Message.Type) => Queue.offerUnsafe(events, message);
      const queue = args.queue as DailyQueue;
      const assignment = queue.assignment!;
      if (assignment.source !== "own") return;
      const board = position(assignment.fen);
      const prompt = el("div");
      node.replaceChildren(board.frame.el, prompt);
      let counts: ReturnType<typeof refresh>;
      solvePersonal({
        owner, assignment, board, prompt, keyboard: byKey, hinted: args.hinted, initial: args.initial as { move: string; square: string | null; tapped: boolean },
        reload: () => send(Message.Next()),
        ...(!queue.practice && { defer: () => send(Message.Defer()) }),
        onHint() {
          try { sessionStorage.setItem(hintKey(assignment), "1"); } catch { /* optional */ }
        },
        onGrade(receipt) {
          counts = refresh();
          send(Message.Received({ value: { receipt, player: owner.player, live: true } }));
        },
        finish(host, receipt) {
          const actions = el("div");
          actions.className = "line-actions";
          const next = () => send(Message.Next());
          const links = queue.practice?.gameId && practiceReturn(queue.practice.gameId, assignment.context.origin?.ply, new URLSearchParams(location.search));
          if (queue.practice) {
            if (receipt.movePassed) actions.append(uiButton("Try again", next));
            actions.append(link(links ? "Back to game" : "Back to games", links ? links.back : "/games", "review-link"));
            if (links && links.next) actions.append(link("Next mistake", links.next, "review-link"));
          } else actions.append(uiButton(queue.completed + 1 === queue.total ? "Finish daily set" : "Next puzzle", next, "primary"));
          const count = el("small");
          count.className = "practice-counts";
          host.replaceChildren(actions, count, uiButton("Compare moves", () => send(Message.Line({ name: "candidateLine" })), "quiet"));
          const origin = assignment.context.origin;
          if (origin) host.append(takeTurn(owner, origin, "Play Nemesis from this puzzle"));
          void counts.then(data => {
            count.textContent = queueText(data);
            if (queue.practice && data?.nextMomentId && data.nextMomentId !== assignment.context.momentId)
              actions.prepend(uiLinkButton("Next position", practiceUrl(data.nextMomentId), "primary"));
          }).catch(() => {});
        },
      });
    })));

const makeApp = (Personal: ReturnType<typeof personalMount>) => Def.make({
  init: ($) => $.set({ ...fresh, resultAt: -1, history: [], summary: null, busy: true, queue: null, receipt: null })
    .run(Request.make({ submission: null })),
  update: {
    Arrival: ($, { index }) => $.model.intro && $.model.preview >= 0
      ? $.evolve({ preview: index, stepFrom: $.model.preview, intro: index >= 0 }) : $.model,
    PracticeProgress: ($, { attemptId, next, counts }) =>
      ($.model.receipt as AttemptReceipt | null)?.attemptId === attemptId ? $.evolve({ nextMoment: next, counts }) : $.model,
    Practice: ($) => $.evolve({ ...clearFollow, line: "practice", index: 0, stepFrom: $.model.index }),
    FollowHint: ($) => $.evolve({ ...clearFollow, followHint: $.model.followMiss && $.model.line !== "practice" ? 0 : ($.model.followHint + 1) % 3 }),
    ToggleOriginal: ($) => $.evolve({ original: !$.model.original, selected: null, drag: null }),
    Play: ($) => {
      const a = ($.model.queue as DailyQueue)?.assignment;
      if ($.model.busy || !$.model.receipt || a?.source !== "own" || !a.context.origin) return $.model;
      return $.evolve({busy:true, error:""}).run(Request.make({submission:{study:a.context.origin}}));
    },
    SelectResult: ($, { at }) => $.evolve({ resultAt: at }),
    Review: ($, { at, solution }) => {
      const item = ($.model.history as Reviewed[])[at];
      if (!item || $.model.busy) return $.model;
      return $.evolve({ ...fresh, queue: item.queue, summary: $.model.queue, ...reviewState(item.receipt),
        ...(item.receipt.status === "puzzle-complete" && !item.receipt.solved && item.queue.assignment?.source === "lichess"
          ? { line: solution ? "bestLine" : "practice", index: solution ? item.queue.assignment.step + 1 : 0, stepFrom: -1 } : {}) });
    },
    Summary: ($) => $.evolve({ ...fresh, queue: $.model.summary, receipt: null, summary: null }),
    Next: ($) => $.model.busy ? $.model : $.evolve({ ...fresh, busy: true, receipt: null, queue: null })
      .run(Request.make({ submission: null })),
    Received: ($, { value }) => {
      const reply = value as Reply;
      if ("queue" in reply) return $.evolve({
        queue: reply.queue, busy: false, hint: savedHint(reply.queue.assignment), intro: true,
        preview: reply.queue.assignment?.source === "own" && reply.queue.assignment.context.leadIn?.moves.length &&
          !matchMedia("(prefers-reduced-motion: reduce)").matches ? Math.max(0, reply.queue.assignment.context.leadIn.moves.length - 4) : -1,
        history: $.model.queue === null && !($.model.history as Reviewed[]).length
          ? savedReviews(reply.player, reply.queue.day)
          : ($.model.history as Reviewed[]).filter(item => item.queue.day === reply.queue.day),
      });
      if ("deferred" in reply) return $.evolve({ ...fresh, busy: true, queue: null, receipt: null })
        .run(Request.make({ submission: null }));
      if ("error" in reply) return $.evolve({ busy: false, error: reply.error,
        indeterminate: reply.indeterminate ?? $.model.indeterminate });
      const queue = $.model.queue as DailyQueue;
      if (queue.assignment) {
        try {
          sessionStorage.removeItem(hintKey(queue.assignment));
        } catch { /* The active model still tracks hints when tab storage is unavailable. */ }
      }
      if (reply.receipt.status === "continue") {
        const { assignment, move } = reply.receipt;
        moveSound(assignment.lastMove.san);
        return $.evolve({ ...fresh, queue: { ...queue, assignment }, busy: false, intro: true,
          feedback: `${move.san} is right. Opponent played ${assignment.lastMove.san}.` });
      }
      const passed = reply.receipt.status === "graded" ? reply.receipt.movePassed
        : reply.receipt.status === "puzzle-complete" && reply.receipt.solved;
      if (!reply.live) playSound(passed ? "correct" : "miss");
      let history = $.model.history as Reviewed[];
      if (!queue.practice) {
        history = [...history.filter(item => item.receipt.attemptId !== reply.receipt.attemptId), { queue, receipt: reply.receipt }];
        try {
          sessionStorage.setItem(reviewKey, JSON.stringify({ player: reply.player, day: queue.day, history }));
        } catch { /* In-memory review still works. */ }
      }
      const feedback = $.evolve({ ...reviewState(reply.receipt), busy: false, error: "", indeterminate: false, intro: false,
        history, ...(reply.live && { line: "live" }),
      });
      if (reply.live) return feedback;
      return reply.receipt.status === "graded" ? feedback.run(Request.make({ submission: { progressFor: reply.receipt.attemptId } })) : feedback;
    },
    Hint: ($) => {
      const assignment = ($.model.queue as DailyQueue | null)?.assignment;
      if (!assignment || $.model.busy) return $.model;
      const hint = Math.min(3, $.model.hint + 1);
      try {
        sessionStorage.setItem(hintKey(assignment), String(hint));
      } catch { /* The active model still tracks hints when tab storage is unavailable. */ }
      return $.evolve({ hint, preview: -1, leadInOpen: false, original: false, selected: null });
    },
    ClearSquare: ($) => $.evolve({ square: null, move: null, attemptId: null, promotion: null, selected: null }),
    Submit: ($) => {
      if (!$.model.move || !$.model.attemptId || $.model.busy || $.model.receipt) return $.model;
      const submission = submissionFor($.model, $.model.move, $.model.attemptId);
      return submission ? $.evolve({ busy: true, error: "" }).run(Request.make({ submission })) : $.model;
    },
    ToggleLeadIn: ($) => $.model.leadInOpen
      ? $.evolve({ leadInOpen: false, preview: -1, stepFrom: previewStep($.model), intro: false })
      : $.evolve({ leadInOpen: true }),
    Defer: ($) => {
      const queue = $.model.queue as DailyQueue | null;
      if (queue?.assignment?.source !== "own" || $.model.busy) return $.model;
      const submission: Deferral = { assignmentId: queue.assignment.id, day: queue.day, defer: true };
      return $.evolve({ busy: true, error: "" }).run(Request.make({ submission }));
    },
    Promote: ($, { piece }) => {
      if (!$.model.promotion || $.model.busy) return $.model;
      const move = $.model.promotion + piece;
      const assignment = ($.model.queue as DailyQueue).assignment!;
      if ($.model.receipt) {
        const receipt = $.model.receipt as AttemptReceipt;
        if ($.model.line !== "practice" || receipt.status !== "puzzle-complete" || assignment.source !== "lichess") return $.model;
        const expected = receipt.line[assignment.step];
        if (expected?.uci !== move) return $.evolve({ promotion: null, followMiss: true });
        moveSound(expected.san);
        return $.evolve({ ...clearFollow, corrected: true, line: "bestLine", index: assignment.step + 1,
          stepFrom: $.model.tapped ? assignment.step : -1 });
      }
      moveSound(new Chess(assignment.fen).move(move).san);
      if (assignment.source === "own") return $.evolve({ move, promotion: null });
      const attemptId = crypto.randomUUID();
      const submission = submissionFor($.model, move, attemptId);
      return submission ? $.evolve({ move, attemptId, promotion: null, busy: true, error: "" })
        .run(Request.make({ submission })) : $.model;
    },
    Recap: ($, { index }) => $.evolve({ ...clearFollow, recap: true, index, stepFrom: $.model.index }),
    Replay: ($, { index }) => $.evolve({ ...clearFollow, index, stepFrom: $.model.index }),
    Preview: ($, { index }) => $.evolve({ preview: index, selected: null, drag: null,
      stepFrom: previewStep($.model), intro: false }),
    Line: ($, { name }) => {
      const receipt = $.model.receipt as AttemptReceipt;
      const assignment = ($.model.queue as DailyQueue).assignment;
      // Returning from practice restores the move or reply the player was inspecting.
      const index = $.model.line === "practice" && name === "candidateLine" ? $.model.stepFrom
        : name === "bestLine" && assignment?.source === "lichess" ? assignment.step + 1 : 1;
      return $.evolve({ ...clearFollow, line: name, index: Math.min(index, reviewLine(receipt, name).length), stepFrom: -1 });
    },
    Step: ($, { delta }) => {
      const receipt = $.model.receipt as AttemptReceipt | null;
      if (receipt) {
        const line = reviewLine(receipt, $.model.line);
        const length = line.length;
        const index = Math.max(0, Math.min(length, $.model.index + delta));
        if (index === $.model.index) return $.model;
        const passed = receipt.status === "graded" ? receipt.movePassed
          : receipt.status === "puzzle-complete" && receipt.solved;
        const fromPayoff = $.model.index === length && passed && $.model.line !== "punishLine"
          && length % 2 === 1 && Boolean(finalTactic(line));
        return $.evolve({ ...clearFollow, index, stepFrom: $.model.index,
          recap: ($.model.recap || fromPayoff) && index >= length - 2 });
      }
      const assignment = ($.model.queue as DailyQueue | null)?.assignment;
      const moves = assignment?.source === "own" ? assignment.context.leadIn?.moves.length ?? 0 : 0;
      if (!moves || $.model.busy) return $.model;
      // The puzzle itself is the position after the last lead-in move.
      const from = previewStep($.model, moves);
      const to = Math.max(0, Math.min(moves, from + delta));
      return to === from ? $.model : $.evolve({ leadInOpen: true, preview: to === moves ? -1 : to, stepFrom: from,
        selected: null, drag: null, intro: false });
    },
    // A replay prompt is local practice. Never submit it as another scored attempt.
    Follow: ($, { event, from, to, san }) => {
      const input = event as BoardEvent;
      if (!$.model.receipt || $.model.busy) return $.model;
      if ($.model.line === "practice") {
        const assignment = ($.model.queue as DailyQueue).assignment;
        if (assignment?.source !== "lichess") return $.model;
        const reset = { promotion: null, selected: null, drag: null, followMiss: false };
        if (input._tag === "Deselect") return $.evolve(reset);
        const board = new Chess(assignment.fen);
        if (input._tag === "Lift") return $.evolve({ ...reset, selected: input.from, drag: { from: input.from } });
        const source = input._tag === "Drop" ? input.from : $.model.selected;
        const target = input._tag === "Drop" ? input.to : input.square;
        if (input._tag === "Tap" && target && board.get(target as Square)?.color === board.turn()) {
          return $.evolve({ ...reset, selected: target === source ? null : target });
        }
        if (!source || !target) return $.evolve(reset);
        const legal = board.moves({ square: source as Square, verbose: true }).find(m => m.to === target);
        if (!legal) return $.evolve(reset);
        if (legal.promotion) return $.evolve({ ...reset, promotion: source + target, tapped: input._tag === "Tap" });
        if (source !== from || target !== to) return $.evolve({ ...reset, followMiss: true });
        moveSound(san);
        return $.evolve({ ...clearFollow, corrected: true, line: "bestLine", index: assignment.step + 1,
          stepFrom: input._tag === "Drop" ? -1 : assignment.step });
      }
      if (input._tag === "Deselect") return $.evolve(clearFollow);
      if (input._tag === "Lift") return input.from === from
        ? $.evolve({ ...clearFollow, selected: from, drag: { from } }) : $.evolve(clearFollow);
      if (input._tag === "Tap" && input.square === from) return $.evolve({ ...clearFollow, selected: from });
      const target = input._tag === "Drop" ? input.to : input.square;
      if (!target || target === from) return $.evolve(clearFollow);
      if (target !== to || (input._tag === "Drop" && input.from !== from)) {
        return $.evolve({ ...clearFollow, followMiss: true });
      }
      moveSound(san);
      const index = $.model.index + 1;
      return $.evolve({ ...clearFollow, index, stepFrom: input._tag === "Drop" ? index : index - 1 });
    },
    Changed: ($, { event }) => {
      const input = event as BoardEvent;
      const assignment = ($.model.queue as DailyQueue | null)?.assignment;
      if (!assignment || $.model.busy || $.model.receipt) return $.model;
      if (input._tag === "Deselect") return $.evolve({ selected: null, drag: null });
      // Touching the board while replaying the game goes back to the puzzle.
      if ($.model.preview >= 0) return input._tag === "Lift" || input._tag === "Tap"
        ? $.evolve({ preview: -1, stepFrom: previewStep($.model) }) : $.model;
      // Once the user takes the board, the arrival motions are spent and must not replay.
      const settled = { intro: false, stepFrom: -9 };
      if (assignment.source === "own" && assignment.needsSquare && !$.model.square) {
        const board = new Chess(assignment.fen);
        return input._tag === "Tap" && board.get(input.square as Square)?.color === board.turn()
          ? $.evolve({ ...settled, square: input.square }) : $.model;
      }
      if (input._tag === "Lift") return $.evolve({ ...settled, selected: input.from, drag: { from: input.from } });
      const from = input._tag === "Drop" ? input.from : $.model.selected;
      const to = input._tag === "Drop" ? input.to : input.square;
      const board = new Chess(assignment.fen);
      const legal = from && to ? board.moves({ square: from as Square, verbose: true }).filter((move) => move.from === from && move.to === to) : [];
      if (legal.length > 1) return $.evolve({
        ...settled, promotion: from! + to!, move: null, drag: null, selected: null, tapped: input._tag === "Tap",
      });
      if (legal[0]) {
        // Playing a move is the answer: it goes to the engine straight away, no confirm step.
        const move = legal[0].lan;
        moveSound(legal[0].san);
        if (assignment.source === "own") return $.evolve({ ...settled, move, drag: null, selected: null, tapped: input._tag === "Tap" });
        const attemptId = move === $.model.move && $.model.attemptId ? $.model.attemptId : crypto.randomUUID();
        const submission = submissionFor($.model, move, attemptId);
        const next = $.evolve({ ...settled, move, attemptId, promotion: null, drag: null, selected: null,
          tapped: input._tag === "Tap", ...(submission ? { busy: true, error: "" } : {}) });
        return submission ? next.run(Request.make({ submission })) : next;
      }
      const own = to && board.get(to as Square)?.color === board.turn();
      return $.evolve({ ...settled, drag: null, selected: input._tag === "Tap" && own && from !== to ? to : null });
    },
  },
  view: (h, model) => {
    const queue = model.queue as DailyQueue | null;
    const assignment = queue?.assignment ?? null;
    const receipt = model.receipt as AttemptReceipt | null;
    const ownResult = receipt?.status === "graded" ? receipt : null;
    const catalogResult = receipt?.status === "puzzle-complete" ? receipt : null;
    const button = (label: string, message: typeof Message.Type, className = "", disabled = false) => h.button
      .attr("type", "button").class(className).attr("disabled", disabled ? "" : undefined)
      .on("click", () => message).children(label);
    const error = model.error ? h.p.attr("role", "alert").children(model.error) : null;
    const practice = queue?.practice;
    const history = model.history as Reviewed[];
    const origin = assignment?.source === "own" ? assignment.context.origin : undefined;
    const params = new URLSearchParams(location.search);
    const gameId = practice?.gameId ?? (practice && !assignment ? params.get("game") : null);
    const links = gameId ? practiceReturn(gameId, origin?.ply, params) : null;
    const back = practice ? h.div.class("puzzle-actions").children(
      h.a.class("review-link").attr("href", links?.back ?? "/games").children(links ? "Back to game" : "Back to games"),
      links?.next ? h.a.class("review-link").attr("href", links.next).children("Next mistake") : null,
    ) : null;
    const catalogMessage = queue?.catalog === "missing" ? "Load the Lichess catalog to add matched puzzles."
      : queue?.catalog === "error" ? "Could not read the Lichess catalog. Check the catalog file and try again." : "";
    if (!assignment && !queue && model.busy && !practice) {
      // Hold the puzzle's geometry while it loads: an empty board where the board will be.
      return h.section.class("puzzle-layout puzzle-loading").attr("aria-busy", "true").children(
        h.div.class("puzzle-instruction").children(
          h.p.class("puzzle-meta puzzle-eyebrow").children("Today’s puzzles"),
          // The shared loading state (ui/state.ts loadingState), written in this view's own DOM builder.
          h.div.class("ui-state").attr("data-state", "loading").attr("role", "status").children(
            h.p.class("ui-state-text").children(stateWords.loading,
              h.span.class("m-thinking").attr("aria-hidden", "true").children(h.i, h.i, h.i)),
          ),
        ),
        h.div.class("puzzle-board-loading").children(Board(h, {
          fen: "8/8/8/8/8/8/8/8 w - - 0 1", flipped: false, selected: null, lastMove: null,
          arrows: [], drag: null, slide: false, badge: null, input: null, loading: true,
        })),
      );
    }
    if (!queue && !model.busy && model.error && !practice) {
      // A failed load is the shared error state (ui/state.ts errorState): one sentence and "Try again".
      return h.div.class("ui-state").attr("data-state", "error").attr("role", "alert").children(
        h.p.class("ui-state-text").children(model.error),
        h.button.attr("type", "button").class("ui-button control").attr("data-kind", "secondary")
          .on("click", () => Message.Next()).children(stateWords.tryAgain),
      );
    }
    if (!assignment || !queue) {
      const heading = model.busy ? "Loading today’s puzzles…" : model.error ? "Could not load puzzles"
        : practice ? "This move no longer has a saved puzzle."
        : queue?.completed ? "Daily set complete" : "No puzzles available";
      const hasRetry = history.some(({ receipt }) => receipt.status === "puzzle-complete" && !receipt.solved);
      // Open the first miss. Returning from a replay preserves the selected position.
      const at = history[model.resultAt] ? model.resultAt : Math.max(0, history.findIndex(item => !solved(item)));
      const item = !practice && queue?.completed ? history[at] : undefined;
      const decision = item?.queue.assignment;
      const result = item?.receipt;
      const played = result?.status === "graded" ? result.candidateLine[0] : result?.candidate;
      const retry = result?.status === "puzzle-complete" && !result.solved;
      const source = decision?.source === "own" ? `vs ${decision.context.opponent} · Move ${decision.context.moveNumber}` : "Lichess";
      return h.section.class(decision ? "puzzle-finish with-diagram" : "puzzle-finish hero").attr("aria-busy", model.busy ? "true" : "false").children(
        item ? h.div.class("puzzle-instruction").children(
          h.p.class("puzzle-meta puzzle-eyebrow").children(
            h.span.class("result-source").children(source),
            history.length > 1 ? h.span.class("set-n").children(`Puzzle ${item.queue.completed + 1} of ${item.queue.total}`) : null,
          ),
          h.h2.attr("role", "status").children(heading),
        ) : h.h2.attr("role", "status").children(heading),
        queue?.completed ? h.dl.class("puzzle-totals").children(
          h.div.children(h.dt.children("Practiced"), h.dd.children(String(queue.completed))),
          h.div.children(h.dt.children(vocab.solved), h.dd.children(String(queue.clean))),
          h.div.children(h.dt.children("Current streak"), h.dd.children(String(queue.streak))),
        ) : null,
        !practice && catalogMessage ? h.p.children(catalogMessage) : null, error,
        item && history.length > 1 ? h.div.class("result-strip").attr("role", "group").attr("aria-label", "Session results").children(
          ...history.map((entry, index) => h.button.attr("type", "button")
            .attr("aria-pressed", index === at ? "true" : "false")
            .attr("aria-label", `Puzzle ${entry.queue.completed + 1}, ${solved(entry) ? "solved" : "missed"}`)
            .on("click", () => Message.SelectResult({ at: index })).children(
              String(entry.queue.completed + 1),
              h.span.class(solved(entry) ? "result-hit" : "result-miss").children(solved(entry) ? "✓" : "×"),
            )),
        ) : null,
        decision && item ? h.div.class("result-diagram").children(Board(h, {
          fen: played?.fen ?? decision.fen, flipped: new Chess(decision.fen).turn() === "b", selected: null,
          lastMove: played ?? null,
          arrows: played ? [{ from: played.from, to: played.to, tone: solved(item) ? "good" : "bad" }] : [],
          drag: null, slide: false, badge: null, input: null,
        })) : null,
        decision && item ? h.div.class("puzzle-completed").children(
          h.div.class("result-description").attr("aria-live", "polite").children(
            h.strong.children(played ? `You played ${played.san}` : "Your position"),
            h.span.class(solved(item) ? "result-hit" : "result-miss").children(solved(item) ? "Solved" : "Missed"),
          ),
          h.div.class("result-options").children(
            button(retry ? "Try again" : "See moves", Message.Review({ at, solution: false }), retry ? "button-primary missed-position" : "control"),
            retry ? h.button.attr("type", "button").class("result-solution")
              .attr("aria-label", `Solution for puzzle ${item.queue.completed + 1}`)
              .on("click", () => Message.Review({ at, solution: true })).children("Solution") : null,
          ),
        ) : null,
        !practice && !model.error ? h.div.class("puzzle-actions").children(
          h.a.class(hasRetry ? "review-link" : "button-primary").attr("href","/drills?mode=blitz").children("Play Blitz"),
          h.a.class("review-link").attr("href","/rematch").children("Play Nemesis"),
        ) : null,
        back || (!model.busy && !queue?.completed) ? h.div.class("puzzle-actions").children(
          back, model.busy ? null : button(model.error ? "Try again" : "Check again", Message.Next()),
        ) : null,
      );
    }
    if (assignment.source === "own" && model.move && (!receipt || model.line === "live")) {
      return h.section.key(assignment.id).class("personal-board").onMount(Personal({ queue,
        initial: { move: model.move, tapped: model.tapped, square: model.square }, hinted: model.hint > 0 }));
    }
    const root = new Chess(assignment.fen);
    const leadIn = assignment.source === "own" ? assignment.context.leadIn : undefined;
    const previewing = !receipt && leadIn && model.preview >= 0 ? model.preview : -1;
    const previewMove = previewing > 0 ? leadIn!.moves[previewing - 1] : undefined;
    const chosen = model.move && !receipt
      ? root.moves({ square: model.move.slice(0, 2) as Square, verbose: true }).find(move => move.lan === model.move)
      : undefined;
    const line = reviewLine(receipt, model.line);
    const startFen = catalogResult && model.line === "bestLine" ? catalogResult.rootFen : assignment.fen;
    const step = line[model.index - 1];
    const arrow = line[model.index];
    const tone = model.line === "punishLine" || (model.line === "candidateLine" && !ownResult?.movePassed)
      ? "bad" : "good";
    const naming = assignment.source === "own" && assignment.needsSquare && !model.square;
    const lastMove = previewing >= 0 ? previewMove ?? null
      : step ?? (model.line === "practice" && assignment.source === "lichess" ? assignment.lastMove : receipt ? null : chosen ?? (assignment.source === "lichess" ? assignment.lastMove : leadIn?.moves.at(-1) ?? null));
    // Which way the board moves in this render. Each flag is tied to a step the user (or server) just took.
    const leadSteps = leadIn?.moves.length ?? 0;
    const shownStep = previewing >= 0 ? previewing : leadSteps;
    const arriving = !receipt && model.intro && previewing >= 0;
    const replay = receipt ? line : (arriving || model.leadInOpen) && !model.busy ? leadIn?.moves ?? [] : [];
    const replayIndex = receipt ? model.index : shownStep;
    const replayButton = (label: string, index: number) => h.button.attr("type", "button")
      .attr("aria-pressed", replayIndex === index ? "true" : "false")
      .on("click", () => receipt ? Message.Replay({ index }) : Message.Preview({ index: index === leadSteps ? -1 : index }))
      .children(label);
    const stepButton = (label: string, delta: -1 | 1, primary = false) => h.button.attr("type", "button")
      .class(`control ${delta < 0 ? "step-back" : "step-forward"}${primary ? " step-primary" : ""}`)
      .attr("disabled", (delta < 0 ? replayIndex === 0 : replayIndex === replay.length) ? "" : undefined)
      .attr("aria-keyshortcuts", delta < 0 ? "ArrowLeft" : "ArrowRight")
      .attr("title", `${label} (${delta < 0 ? "←" : "→"})`)
      .on("click", () => Message.Step({ delta })).children(label);
    const replayStart = receipt ? startFen : leadIn?.start;
    const replayMove = replay[replayIndex - 1];
    const before = replay[replayIndex - 2]?.fen ?? replayStart;
    const shown = replayMove && before ? new Chess(before).move(replayMove.uci) : null;
    const caption = shown
      ? moveCaption(shown, root.turn())
      : "Starting position";
    const fromPreview = !receipt && model.stepFrom >= 0 && model.stepFrom !== shownStep;
    const slide = receipt ? Boolean(step) && model.index === model.stepFrom + 1
      : previewing >= 0 || fromPreview ? fromPreview && shownStep > model.stepFrom && Boolean(lastMove)
      : model.intro && !chosen;
    const stepBack = receipt
      ? model.index === model.stepFrom - 1 ? line[model.stepFrom - 1] ?? null
        : null
      : fromPreview && shownStep === model.stepFrom - 1 ? leadIn?.moves[model.stepFrom - 1] ?? null : null;
    const clean = ownResult ? ownResult.clean ?? (ownResult.movePassed && ownResult.squarePassed !== false)
      : catalogResult?.clean;
    const passed = ownResult ? ownResult.movePassed : catalogResult ? catalogResult.solved : null;
    // The answer's own square gets Game Review's badge once it lands.
    const badgeKind = ownResult ? ownResult.bestLine[0]?.uci === ownResult.candidateLine[0]?.uci ? "best" : "good" : catalogResult?.alternative ? "good" : "best";
    const badge = passed && step && (ownResult ? model.line === "candidateLine" && model.index === 1 : model.index === catalogResult?.line.length)
      ? { square: step.to, kind: badgeKind } as const : null;
    const heading = ownResult ? ownResult.movePassed ? "Good move" : "What went wrong"
      : catalogResult ? catalogResult.solved ? "Puzzle solved" : model.line === "candidateLine" ? "Missed tactic" : "Solution"
      : assignment.source === "lichess" && assignment.step > 0 ? "Find the follow-up"
      : naming ? "Mark the threatened piece"
      : assignment.source === "own" ? (assignment.clearAnswer ? "Find the best move" : "Find a better move")
      : assignment.kind === "defend" ? "Find a defense" : "Find the best move";
    // A general reminder marks nothing. Outside threat puzzles, start with the piece that has to move.
    const hintPiece = assignment.hints.square ? root.get(assignment.hints.square as Square) : undefined;
    const shownHints = [
      ...(assignment.source === "own" && !assignment.needsSquare && hintPiece ? [] : [{ label: "Look for", text: assignment.hints.threat }]),
      ...(hintPiece ? [{ label: "Square", text: `Your ${PIECE[hintPiece.type]} on ${assignment.hints.square}` }] : []),
      ...(assignment.hints.answer ? [{ label: "Answer", text: assignment.hints.answer }] : []),
    ];
    const revealed = !receipt && !chosen && previewing < 0 && model.hint >= shownHints.length && assignment.hints.answer
      ? root.moves({ verbose: true }).find(m => m.san === assignment.hints.answer || m.lan === assignment.hints.answer)
      : undefined;
    const progress = queue.completed + (receipt ? 1 : 0);
    const context = assignment.source === "own" ? assignment.context : null;
    const retryMoment = context?.momentId && !practice && !passed ? context.momentId : null;
    const played = model.original && !receipt && context && previewing < 0 && !model.selected && !chosen && !model.hint && !naming
      ? root.moves({ verbose: true }).find(m => m.san === context.playedSan) : null;
    const explanations = ownResult?.explanation ?? catalogResult?.explanation ?? [];
    const solvedReason = catalogResult?.alternative ? `Your move works too. The puzzle line used ${catalogResult.alternative}.`
      : ownResult?.movePassed ? whyMoveWorks(root, ownResult, assignment.kind) : null;
    const gameNotes = ownResult && context ? gameFeedback(context.playedSan, explanations) : [];
    const answer = ownResult && !ownResult.movePassed ? ownResult.bestLine[0]
      : catalogResult && !catalogResult.solved ? catalogResult.line[assignment.source === "lichess" ? assignment.step : 0] : null;
    const active = step && new Chess(step.fen);
    const stale = active && stalemateDiagram(active);
    const cue = active && shown && !stale
      ? immediate(active, shown, root.turn()) : null;
    const mate = active && mateDiagram(active);
    // A replay from the payoff revisits both threats. Leave the second target
    // for the player to find on their first pass through the line.
    const revisiting = model.recap || model.stepFrom > model.index;
    const idea = active && shown && !mate && tone === "good" && shown.color === root.turn()
      ? checkingIdea(active, shown, arrow, line[model.index + 1], !revisiting && !catalogResult && passed === true) : null;
    const loss = tone === "bad" && model.index > 0 && model.index <= 2 && !mate && !stale
      ? lostGuard(root, line[0], line[1]) : null;
    const duplicateSolution = ownResult?.movePassed &&
      ownResult.bestLine.length === ownResult.candidateLine.length &&
      ownResult.bestLine.every((m, i) => m.uci === ownResult.candidateLine[i]?.uci);
    const duplicateGame = ownResult && ownResult.punishLine.length === ownResult.candidateLine.length &&
      ownResult.punishLine.every((m, i) => m.uci === ownResult.candidateLine[i]?.uci);
    const tracks = [
      { name: "candidateLine", label: duplicateSolution ? "Puzzle line" : "Your line" },
      { name: "bestLine", label: ownResult ? gradeName.best : "Solution" },
      { name: "punishLine", label: "Game line" },
    ].filter(({name}) => reviewLine(receipt, name).length && !(duplicateSolution && name === "bestLine") && !(duplicateGame && name === "punishLine"));
    const opponentMoved = active && active.turn() === root.turn();
    const tradeStart = catalogResult && model.line === "bestLine" && line.length > catalogResult.line.length
      ? catalogResult.line.length : null;
    const tradeStep = tradeStart !== null && model.index >= tradeStart ? model.index - tradeStart : null;
    const reviewingSolution = catalogResult && model.line === "bestLine" && replayIndex < replay.length;
    const continueLine = passed && !model.recap && replayIndex < (tradeStart ?? replay.length) && model.line !== "punishLine";
    const priorStep = line[model.index - 2];
    const nextCapture = opponentMoved && arrow && priorStep?.san.endsWith("+") && arrow.from === priorStep.to
      ? new Chess(step!.fen).move(arrow.uci) : null;
    const canRetry = catalogResult && !catalogResult.solved && answer != null;
    const retrying = canRetry && model.line === "practice";
    const exercise = retrying ? new Chess(assignment.fen).move(answer.uci) : nextCapture?.captured && !nextCapture.promotion && !active?.isCheck() && continueLine ? nextCapture : null;
    const combination = exercise && captureIdea(priorStep, step, exercise);
    const clue = model.followHint === 1;
    const guided = model.followHint === 2 || (!retrying && model.followMiss);
    const promotion = model.promotion ? h.div.class("puzzle-actions puzzle-promote").attr("role", "group")
      .attr("aria-label", "Promote pawn").children(
        ...([["q", "Queen"], ["r", "Rook"], ["b", "Bishop"], ["n", "Knight"]] as const).map(([piece, label]) =>
          button(label, Message.Promote({ piece }))),
      ) : null;
    const followup = exercise && (model.followMiss ? `Try again. Look for the marked capture with your ${PIECE[exercise.piece]}.`
      : clue && combination?.skewer ? `Look past ${step!.from}. Play the capture with your ${PIECE[exercise.piece]}.`
      : clue ? `What can your ${PIECE[exercise.piece]} take from ${exercise.from}?`
      : guided ? `Look for the marked capture with your ${PIECE[exercise.piece]}.`
      : combination?.skewer ? "What did the king leave exposed? Play the capture."
      : combination ? "Finish the fork. Play the capture on the board."
      : "They answered the check. Play the follow-up capture.");
    // With a concrete refutation on the board, finish showing it before offering the next puzzle.
    const pendingReply = Boolean((loss || catalogResult?.reply && model.line === "candidateLine") && model.index === 1);
    const retry = canRetry && model.line === "candidateLine" ? button("Try again", Message.Practice(), pendingReply ? "control catalog-retry" : "puzzle-primary catalog-retry")
      : retryMoment ? h.a.class(pendingReply ? "control puzzle-retry" : "button-primary puzzle-retry")
      .attr("href", practiceUrl(retryMoment)).children("Try again") : null;
    const seeReply = Boolean(pendingReply || (continueLine && active && !opponentMoved));
    const showClue = (guided || clue) && exercise && !model.selected;
    const boardInput = (event: BoardEvent) => exercise
      ? Message.Follow({ event, from: exercise.from, to: exercise.to, san: exercise.san })
      : Message.Changed({ event });
    const payoff = shown?.captured && shown.color === root.turn()
      ? captureIdea(line[model.index - 3], priorStep, shown) : null;
    const finishedLine = tradeStart === null && passed && replay.length > 1 && (model.recap || replayIndex === replay.length) && model.line !== "punishLine";
    const recap = finishedLine && (model.recap ? finalTactic(line) : payoff);
    const fork = recap && !recap.skewer && replayIndex === line.length - 2 ? recap.diagram : null;
    const reply = recap && replayIndex === line.length - 1 ? recap.diagram : null;
    const inReplay = recap && replayIndex < line.length;
    // Compare these short trades only when both branches give up the same piece.
    const comparison = tradeStep === 3 && shown?.captured && catalogResult?.reply && !catalogResult.solved
      && catalogResult.candidate.to === catalogResult.reply.to && catalogResult.candidate.san.includes("x")
      && catalogResult.reply.san.includes("x") && catalogResult.candidate.from === shown.to
      && catalogResult.candidate.uci.length === 4 && catalogResult.reply.uci.length === 4
      ? new Chess(assignment.fen).move(catalogResult.candidate.uci) : null;
    const tally = (name: string) => {
      if (!comparison?.captured || comparison.piece !== shown?.captured || !priorStep || !active) return null;
      const gain = name === "candidateLine" ? comparison.captured : active.get(priorStep.to as Square)?.type;
      if (!gain) return null;
      const icon = (side: string, type: keyof typeof PIECE) => h.img
        .attr("src", `/drills/pieces/${side}${type.toUpperCase()}.svg`).attr("alt", PIECE[type]);
      return h.span.class("trade-tally").children("+", icon(comparison.color === "w" ? "b" : "w", gain),
        " −", icon(comparison.color, comparison.piece));
    };
    const picker = !continueLine && (!pendingReply || catalogResult) && tracks.length > 1 ? h.div.class("puzzle-actions puzzle-lines line-picker").attr("role", "group").attr("aria-label", "Choose a line").children(
      ...tracks.map(({ name, label }) => h.button.attr("type", "button")
        .attr("aria-pressed", model.line === name ? "true" : "false")
        .on("click", () => Message.Line({ name })).children(label, tally(name))),
    ) : null;
    const forkMove = passed && !opponentMoved && !idea && !mate && cue?.targets.length === 2
      && cue.from === shown?.to && shown && active ? shown : null;
    const forkTarget = forkMove && cue && active?.get(cue.targets[0]!)?.type === "k"
      ? cue.targets[1] : undefined;
    const forkText = forkMove && cue && active ? (forkTarget
      ? `Your ${PIECE[forkMove.promotion ?? forkMove.piece]} checks the king and attacks the ${PIECE[active.get(forkTarget)!.type]}. They must answer the check first.`
      : cue.text.replace(/^A fork[.] /, "")) : null;
    const missedCatalogMove = catalogResult && !catalogResult.solved && model.line === "candidateLine" && model.index === 1;
    const catalogCapture = catalogResult && model.line === "bestLine" && shown?.color === root.turn()
      && shown.captured && !mate && !idea && !payoff ? shown : null;
    const checkIndex = model.index - (opponentMoved ? 2 : 1);
    const cleared = catalogResult && model.line === "bestLine" && checkIndex >= 0
      ? clearance(...catalogResult.line.slice(checkIndex, checkIndex + 3)) : null;
    const atStart = !retrying && model.index === 0 && line.length > 0;
    const verdict = atStart ? "Starting position" : model.corrected ? "Found it in practice" : stale ? "Stalemate" : mate ? "Checkmate"
      : tradeStep === 1 ? "If they take back" : tradeStep === 3 ? "What you gained" : tradeStep === 2 ? "You recapture"
      : cleared && !opponentMoved ? "Check clears " + cleared.check.from
      : cleared?.block ? "They block the check"
      : loss ? (model.index === 1 ? "An undefended " + loss.piece : "They take your " + loss.piece)
      : idea ? idea.title : payoff ? payoff.title
      : forkMove ? "A fork"
      : exercise ? (root.turn() === "b" ? "Black" : "White") + " to move" : opponentMoved ? "Their reply"
      : catalogCapture ? "Capture on " + catalogCapture.to : model.index > 1 && shown?.captured ? "You take the " + PIECE[shown.captured]
      : model.index > 1 ? "Your follow-up"
      : model.line === "punishLine" ? "Game moves"
      : model.line === "bestLine" && !passed ? gradeName.best : heading;
    const balance = catalogResult?.solved && active && model.index === line.length ? gain(catalogResult.rootFen, active) : null;
    const response = catalogResult?.reply && model.line === "candidateLine" ? catalogResult.reply : null;
    const exchanged = response && model.index === 2 && shown?.captured && priorStep?.to === shown.to
      && !shown.promotion && !mate && priorStep.san.includes("x") ? new Chess(startFen).move(priorStep.uci) : null;
    const reviewText = atStart && arrow ? `Replay ${arrow.san} to see how the position changes.`
      : retrying && model.promotion ? "Choose your promotion." : retrying ? (model.followMiss ? "That’s a different line. Try another move."
      : guided && exercise ? `Play your ${PIECE[exercise.piece]} from ${exercise.from} to ${exercise.to}${exercise.promotion ? " and promote to " + PIECE[exercise.promotion] : ""}.`
      : clue && exercise?.captured ? `What can your ${PIECE[exercise.piece]} take from ${exercise.from}?`
      : clue ? assignment.hints.threat : `Find an alternative to ${catalogResult.candidate.san}. Your score stays the same.`)
      : response && model.index === 2 ? exchanged?.captured && shown?.captured
        ? `${caption} You traded a ${PIECE[shown.captured]} for a ${PIECE[exchanged.captured]}.` : caption
      : cleared && !opponentMoved ? `Your ${cleared.mover} leaves ${cleared.check.from} with check, opening a path for your ${cleared.slider}.`
      : cleared && opponentMoved ? `${cleared.block ? step!.san + " stops the check." : caption} Now your ${cleared.slider} can take on ${cleared.take.to}.`
      : missedCatalogMove && response && shown && response.to === shown.to && response.san.includes("x")
        ? `Is your ${PIECE[shown.promotion ?? shown.piece]} on ${shown.to} safe${shown.san.endsWith("+") ? " after the check" : ""}?`
      : missedCatalogMove && explanations[0] ? explanations[0]
      : tradeStep === 0 && catalogCapture && arrow ? `You take the ${PIECE[catalogCapture.piece]} on ${catalogCapture.to}. What if they take back from ${arrow.from}?`
      : tradeStep === 1 && arrow ? `${caption} Your other ${PIECE[shown!.piece]} on ${arrow.from} can take back.`
      : tradeStep === 2 && shown ? `You win a ${PIECE[shown.piece]} on ${shown.to}.` + (arrow ? ` But your ${PIECE[active!.get(arrow.to as Square)!.type]} on ${arrow.to} is still under attack.` : "")
      : tradeStep === 3 && comparison?.captured && comparison.piece === shown?.captured && priorStep
        ? `In this line you traded a ${PIECE[comparison.piece]} for a ${PIECE[active!.get(priorStep.to as Square)!.type]}. ${comparison.san} traded it for a ${PIECE[comparison.captured]}.`
      : tradeStep === 3 && shown?.captured && priorStep ? `${caption} In this line you traded a ${PIECE[shown.captured]} for a ${PIECE[active!.get(priorStep.to as Square)!.type]}.`
      : catalogCapture ? `Your ${PIECE[catalogCapture.piece]} takes the ${PIECE[catalogCapture.captured!]} on ${catalogCapture.to}.`
      : reply ? reply.replyText : stale ? stale.text
      : loss ? (model.index === 1 ? loss.warning : loss.result)
      : mate ? mate.text : idea ? idea.text : payoff ? payoff.text : followup ? followup : !step ? "Starting position" : forkText ? forkText : cue?.text ? cue.text : model.index > 1 ? caption
      : model.line === "candidateLine" && solvedReason ? solvedReason
      : model.line === "candidateLine" && arrow ? caption + " They can reply with " + arrow.san + "."
      : caption;
    // The puzzle's theme: the tactic in the line that solves it, else the kind of moment it came from.
    const solution = ownResult ? (ownResult.movePassed ? ownResult.candidateLine : ownResult.bestLine)
      : catalogResult?.line ?? [];
    const motif = solution.length ? lineTactics(new Chess(catalogResult?.rootFen ?? assignment.fen), solution.slice(0, 5)).keys().next().value : undefined;
    const theme = symbolFor(motif ?? (assignment.source === "own" ? assignment.kind : assignment.kind === "defend" ? "missed-threat" : "missedTactic"));
    return h.section.class(assignment.source === "own" ? "puzzle-layout puzzle-personal" : "puzzle-layout").onMount(StepKeys().pipe(Mount.map((delta) => Message.Step({ delta })))).children(
      h.div.class("puzzle-instruction").children(
        response && model.index === 1 && model.stepFrom === 1 && !model.summary
          ? h.span.attr("hidden", "").onMount(AutoReply().pipe(Mount.map(delta => Message.Step({ delta })))) : null,
        arriving ? h.span.attr("hidden", "").onMount(Arrival({ length: leadSteps }).pipe(Mount.map(index => Message.Arrival({ index })))) : null,
        h.p.class("puzzle-meta puzzle-eyebrow" + (!receipt && context ? " puzzle-origin" : "")).children(
          retrying && assignment.source === "lichess" ? "Practice · After " + assignment.lastMove.san : exercise ? "Their reply" : tradeStep ? "Example" : receipt ? (opponentMoved ? "Opponent" : model.line === "punishLine" ? "In your game" : model.line === "candidateLine" ? (atStart ? "Your line" : "You played") : "Solution")
            : context ? gameLabel(context) : "Lichess",
          retrying ? "" : exercise ? ` · ${step!.san} · Move ${replayIndex}/${replay.length}` : receipt ? (step ? " · " + step.san : "") : previewing >= 0 ? " · Game moves" : ` · ${root.turn() === "b" ? "Black" : "White"} to move`,
          context && (receipt || model.original) ? h.span.class("compact-origin").attr("title", `vs ${context.opponent} · Move ${context.moveNumber}`).children(
            !receipt && model.original ? h.span.class("original-move").children(`Played ${context.playedSan}`)
              : queue.total > 1 ? `Move ${context.moveNumber}` : `vs ${context.opponent} · Move ${context.moveNumber}`,
          ) : null,
          queue.total > 1 ? h.span.class("set-n").children(
            `Puzzle ${Math.min(queue.total, queue.completed + 1)} of ${queue.total}`,
          ) : null),
        h.h2.attr("role", "status").class("puzzle-heading").children(
          previewing >= 0 ? "How the position arose" : receipt ? verdict
            : revealed ? `Answer · ${revealed.san}` : heading,
        ),
        revealed ? h.p.class("puzzle-answer").children(
          naming ? `First mark ${assignment.hints.square}. ` : "",
          `Move your ${PIECE[revealed.piece]} from ${revealed.from} to ${revealed.to}`,
          revealed.promotion ? ` and promote to a ${PIECE[revealed.promotion]}.` : ".",
        ) : null,
        context && (receipt || model.original) ? h.p.class("puzzle-meta puzzle-origin").children(
          `vs ${context.opponent} · Move ${context.moveNumber}`,
          !receipt && model.original ? h.span.class("original-move").children(` · You played ${context.playedSan}`) : null,
        ) : null,
      ),
      receipt ? h.div.class("puzzle-explanation").attr("aria-live", "polite").children(
        h.p.class(model.followMiss ? "puzzle-candidate practice-miss" : "puzzle-candidate").children(reviewText),
        recap ? h.div.class("tactic-steps").attr("role", "group").attr("aria-label", recap.replay).children(
          ...line.slice(-3).map((move, i) => {
            const index = line.length - 2 + i;
            return h.button.attr("type", "button").class(index === replayIndex + 1 ? "tactic-forward" : "")
              .attr("aria-pressed", index === replayIndex ? "true" : "false")
              .on("click", () => Message.Recap({ index })).children(
                h.span.children(i === 0 ? recap.replay : i === 1 ? "Their reply" : "Capture"),
                h.b.children(move.san),
              );
          }),
        ) : null,
        balance !== null ? h.div.class("line-balance").attr("data-negative", String(balance < 0))
          .attr("style", "--change:" + Math.min(50, Math.abs(balance) * 50 / 9) + "%").children(
            h.span.children("Material change"), h.i, h.b.children((balance > 0 ? "+" : "") + balance)) : null,
        ownResult?.squarePassed === false ? h.p.children(`The threatened piece was on ${ownResult.threatenedSquare}.`) : null,
      ) : null,
      h.div.class(cleared || tradeStep !== null ? "puzzle-board exchange-target" : fork || reply || forkTarget || idea?.rays.length ? "puzzle-board tactic-target" : payoff ? "puzzle-board tactic-capture" : "puzzle-board").children(Board(h, {
        fen: previewing === 0 ? leadIn!.start : previewMove?.fen ?? step?.fen ?? startFen,
        flipped: root.turn() === "b", selected: model.selected,
        ...(model.selected && (exercise || !receipt) ? { targets: legalTargets(exercise ? active ?? root : root, model.selected) } : {}),
        lastMove,
        slide, back: stepBack, previousFen: slide ? before : undefined,
        pending: !receipt && chosen && previewing < 0 ? { from: chosen.from, to: chosen.to, after: chosen.after, slide: model.tapped } : null,
        verdict: model.corrected ? "good" : passed === null || !model.move ? null : passed ? "good" : "bad",
        hint: exercise ? guided ? exercise.to : clue ? exercise.from : null
          : previewing >= 0 ? null : receipt ? ownResult?.threatenedSquare ?? null : shownHints.findIndex(hint => hint.label === "Square") < model.hint && hintPiece ? assignment.hints.square : model.square,
        rays: cleared ? (opponentMoved && cleared.block
          ? [cleared.take, { from: cleared.check.to, to: cleared.reply.to }] : [cleared.take]) : (tradeStep === 0 || tradeStep === 1) && arrow ? [{ from: arrow.from, to: arrow.to }] : fork ? [] : showClue && combination && step && (combination.skewer || guided && !"np".includes(exercise.piece)) ? [{ from: exercise.from, to: guided ? exercise.to : step.from, through: !guided }]
          : loss && model.index === 1 ? [loss] : stale?.rays ?? mate?.rays ?? idea?.rays ?? [],
        marked: tradeStep === 0 && arrow ? [arrow.from] : tradeStep === 2 && arrow ? [arrow.to] : tradeStep === 1 && arrow ? [arrow.from] : forkTarget ? [forkTarget] : reply ? [reply.threat.to] : fork ? [fork.threat.to] : payoff && step && !mate ? [step.to] : mate?.marked ?? idea?.rays.map(ray => ray.to) ?? [],
        arrows: revealed ? [{ from: revealed.from, to: revealed.to, tone: "good" }] : tradeStep === 2 && arrow && shown ? [
          { from: shown.from, to: shown.to, tone: "good" }, { from: arrow.from, to: arrow.to, tone: "bad" },
        ] : tradeStep === 3 && shown ? [{ from: shown.from, to: shown.to, tone: "bad" }]
          : !receipt && assignment.source === "own" && lastMove && !model.selected && !chosen && !model.hint && previewing < 0
          ? [{ from: lastMove.from, to: lastMove.to, tone: "history" }]
          : !receipt && assignment.source === "lichess" && assignment.step > 0 && !model.selected && !chosen && !model.hint
          ? [{ from: assignment.lastMove.from, to: assignment.lastMove.to, tone: "history" }]
          : retrying && guided && exercise && !model.selected ? [{ from: exercise.from, to: exercise.to, tone: "good" }]
          : cleared && opponentMoved ? [{ from: cleared.reply.from, to: cleared.reply.to, tone: "history" }]
          : tradeStep === 1 && shown ? [{ from: shown.from, to: shown.to, tone: "history" }]
          : catalogCapture ? [{ from: catalogCapture.from, to: catalogCapture.to, tone: "good" }]
          : response && model.index === 2 ? [{ from: response.from, to: response.to, tone: "bad" }]
          : missedCatalogMove && shown ? [{ from: shown.from, to: shown.to, tone: "bad" }]
          : reply ? [{ ...reply.threat, tone: "threat" }] : fork ? [...fork.checks.map(ray => ({ ...ray, tone: "good" as const })), { ...fork.threat, tone: "threat" }]
          : mate ? mate.checkers.map(from => ({from, to: mate.king, tone: active!.turn() === root.turn() ? "bad" : "good"}))
          : loss ? [loss.arrow] : idea ? idea.arrows
          : showClue && guided && exercise && exercise.piece === "n" ? [{ from: exercise.from, to: exercise.to, tone: "good" }]
          : showClue ? [] : exercise && step ? [{ from: step.from, to: step.to, tone: "history" }]
          : cue?.from && cue.targets.length ? cue.targets.map(to => ({ from: cue.from!, to, tone: to === forkTarget ? "threat" : cue.tone === "good" ? "good" : "threat" }))
          : step && !arrow && shown?.captured ? [{ from: step.from, to: step.to, tone }]
          : receipt && arrow && !followup ? [{ ...arrow, tone }] : played ? [{ from: played.from, to: played.to, tone: "bad" }] : [],
        drag: model.drag as { from: string } | null,
        badge: idea || fork || forkTarget ? null : badge, readOnly: model.busy || Boolean(receipt && !exercise), squareOnly: !exercise && (naming || previewing >= 0),
        input: {
          pointer: boardInput,
          key: (square) => boardInput({ _tag: "Tap", square }),
        },
      })),
      retrying ? h.div.class("puzzle-actions practice-controls").children(
        promotion,
        model.summary ? button("Back to results", Message.Summary(), "control") : button("Back to moves", Message.Line({ name: "candidateLine" }), "control"),
        guided ? button("Show solution", Message.Line({ name: "bestLine" }), "control")
          : button(clue ? "Show target" : "Show hint", Message.FollowHint(), "control"),
      ) : finishedLine ? null : picker,
      !arriving && !finishedLine && replay.length && (!receipt || replay.length > 1 || atStart) ? h.div.class("puzzle-steps").attr("role", "group")
        .attr("aria-label", receipt ? "Replay the line" : "Replay your game").children(
          pendingReply && retry ? retry : stepButton(replayIndex === 1 ? "Start position" : "Previous move", -1),
          exercise ? null : h.span.class("puzzle-meta replay-position").attr("title", "Use ← and → to step through moves").children(
            shown ? h.span.key(shown.lan).class("replay-path").children(
              h.img.attr("src", `/drills/pieces/${shown.color}${shown.piece.toUpperCase()}.svg`).attr("alt", PIECE[shown.piece]),
              `${shown.from}–${shown.to}`,
            ) : null,
            `Move ${replayIndex}/${replay.length}`,
          ),
          exercise && guided ? button("Play for me", Message.Step({ delta: 1 }), "control follow-reveal")
          : exercise ? button(clue ? "Show target" : "Show hint", Message.FollowHint(), "control follow-hint")
          : receipt && replayIndex === replay.length ? button("Replay", Message.Replay({ index: 0 }), "control")
          : stepButton(tradeStep === 0 ? "See exchange" : tradeStep === 1 ? "Recapture" : (tradeStep === 2 && arrow) || seeReply ? "See their reply" : "Next move",
              1, Boolean(continueLine || seeReply || reviewingSolution)),
          receipt ? null : h.p.attr("role", "status").children(caption),
        ) : null,
      h.div.key("panel").class("puzzle-panel").attr("aria-busy", model.busy ? "true" : "false").children(
        !receipt && model.feedback ? h.p.key(model.feedback).class("puzzle-feedback").attr("role", "status").children(model.feedback) : null,
        !receipt && model.square ? h.div.class("puzzle-actions").children(
          h.span.children(`Marked ${model.square}`), button("Change square", Message.ClearSquare(), "", model.busy),
        ) : null,
        !receipt ? promotion : null,
        !receipt && leadIn?.moves.length ? h.div.class(`puzzle-leadin${model.leadInOpen ? " is-open" : ""}`).children(
          h.button.attr("type", "button").class("puzzle-leadin-toggle").attr("aria-expanded", model.leadInOpen ? "true" : "false")
            .attr("aria-controls", "puzzle-leadin-moves").on("click", () => Message.ToggleLeadIn())
            .children(h.span.class("chev").attr("aria-hidden", "true"), "How the position arose",
              h.span.class("puzzle-meta").children(` · ${leadIn.moves.length} ${leadIn.moves.length === 1 ? "move" : "moves"}`)),
          model.leadInOpen ? h.div.key("moves").attr("id", "puzzle-leadin-moves").class("puzzle-actions puzzle-replay replay").attr("aria-label", "Replay the game").children(
            replayButton("Start", 0),
            ...leadIn.moves.map((move, index) => replayButton(move.san, index + 1)),
            previewing >= 0 ? button("Back to puzzle", Message.Preview({ index: -1 }), "puzzle-primary") : null,
          ) : null,
        ) : null,
        !receipt && model.busy ? h.p.class("puzzle-meta puzzle-checking").attr("role", "status").children("Checking your move…") : null,
        !arriving && !receipt && !model.busy && model.hint < shownHints.length ? h.div.class("puzzle-actions").children(
          context && !model.hint && !naming && previewing < 0 ? h.button.attr("type", "button").class("puzzle-original")
            .attr("aria-pressed", model.original ? "true" : "false").on("click", () => Message.ToggleOriginal())
            .children(model.original ? "Hide game move" : "Show game move") : null,
          button(model.hint === 0 ? "Show hint" : shownHints[model.hint]?.label === "Square" ? "Show square hint" : "Show answer", Message.Hint(), "puzzle-quiet"),
        ) : null,
        !receipt && model.hint && !revealed ? h.dl.class("puzzle-hints").attr("aria-live", "polite").children(
          shownHints.slice(0, model.hint).map(({ label, text }) =>
            h.div.key(label).children(h.dt.children(label === "Square" ? "Piece" : label), h.dd.children(text))),
        ) : null,
        receipt && !retrying ? h.div.class("puzzle-review").children(
          finishedLine && !recap ? button("Replay line", Message.Replay({ index: 0 }), "tactic-replay") : null,
          exercise && guided ? button("Hide hint", Message.FollowHint(), "puzzle-next follow-hide") : null,
          pendingReply ? null : retry,
          model.counts ? h.p.class("puzzle-meta practice-counts").children(model.counts) : null,
          exercise || pendingReply ? null : continueLine ? button("Skip to end", Message.Replay({ index: replay.length }), "puzzle-next")
          : model.summary ? button("Back to results", Message.Summary(), retry || reviewingSolution ? "puzzle-next" : inReplay ? "replay-exit" : "puzzle-primary")
          : practice ? h.div.class("puzzle-actions").children(
              model.nextMoment ? h.a.class("button-primary")
                .attr("href", practiceUrl(model.nextMoment)).children("Next position") : null,
              button("Try again", Message.Next(), model.nextMoment ? "ui-button control" : "puzzle-primary"), back)
            : button(progress === queue.total ? "Finish daily set" : "Next puzzle", Message.Next(), retry || reviewingSolution ? "puzzle-next" : inReplay ? "replay-exit" : "puzzle-primary"),
          context?.origin && !continueLine && !pendingReply ? h.div.class("puzzle-actions puzzle-followup").children(
            button(model.busy ? "Opening game…" : "Play Nemesis from this puzzle", Message.Play(), "puzzle-nemesis", model.busy),
          ) : null,
          continueLine || pendingReply ? null : h.details.key(receipt.attemptId).class("puzzle-notes").children(
            h.summary.children(finishedLine && picker ? "Compare lines & details" : "Move details"),
            finishedLine ? picker : null,
            h.p.class("tag puzzle-theme").children(h.span.class("sym-slot").attr("aria-hidden", "true").onMount(SymbolMount({ key: theme })), h.b.children(symbolLabel[theme])),
            clean ? h.p.class("puzzle-meta").children(vocab.solved) : passed ? h.p.class("puzzle-meta").children("Solved with a hint") : null,
            solvedReason ? h.p.children(solvedReason) : null,
            ...gameNotes.map(sentence => h.p.children(sentence)),
            ...(!ownResult ? explanations.map(sentence => h.p.children(sentence)) : []),
            answer && !explanations.length ? h.p.children(`Try ${answer.san}.`) : null,
            line.length ? h.div.class("puzzle-actions puzzle-replay replay").attr("aria-label", "Replay moves").children(
              replayButton("Start", 0),
              ...line.map((move, index) => replayButton(move.san, index + 1)),
            ) : null,
          ),
        ) : back,
        error, model.indeterminate && !practice ? h.div.class("puzzle-actions").children(
          button("Defer for today", Message.Defer(), "", model.busy),
        ) : model.error ? button("Try again", Message.Next()) : null,
      ),
    );
  },
});

export function puzzlesApp(credentials: Credentials, refresh: () => Promise<PlayerProgress["ownPractice"]>) {
  const momentId = new URLSearchParams(location.search).get("moment");
  const nextPath = momentId ? `/next?${new URLSearchParams({ momentId })}` : "/next";
  const request = Request.toLayer(({ submission }) => Effect.promise(async () => {
    try {
      if (submission && typeof submission === "object" && "progressFor" in submission) {
        // The grade is already visible. A failed queue refresh must never ask for another submission.
        const queue = await refresh();
        return Message.PracticeProgress({ attemptId: String(submission.progressFor), next: queue?.nextMomentId ?? null, counts: queueText(queue) });
      }
      if (submission && typeof submission === "object" && "study" in submission) {
        try {
          await playFromGame(credentials, submission.study as import("../../domain/study.ts").StudyOrigin);
          return Message.Received({value:{error:""}});
        } catch { return Message.Received({value:{error:"Couldn’t open this game. Try again."}}); }
      }
      const base = `/api/players/${encodeURIComponent(credentials.player)}/drills`;
      const response = await fetch(base + (submission ? "/attempts" : nextPath), {
        method: submission ? "POST" : "GET",
        headers: { authorization: `Bearer ${credentials.token}`, "content-type": "application/json" },
        ...(submission ? { body: JSON.stringify(submission) } : {}),
        signal: AbortSignal.timeout(PATIENCE_MS),
      });
      if (response.status === 503) throw new Error(puzzleUnavailable);
      if (!response.ok) throw new Error(response.status === 401 ? "Check your owner token." : stateWords.failed);
      const result = await response.json();
      if (!submission) return Message.Received({ value: { queue: result, player: credentials.player } });
      if (result.status === "deferred") return Message.Received({ value: { deferred: true } });
      if ("defer" in (submission as Submission | Deferral)) {
        return Message.Received({ value: { error: "Could not defer this position. Try again." } });
      }
      if (result.status === "puzzle-complete" && !result.solved && !result.reply && result.candidate?.fen) {
        // The catalog has no branch for this move. Preserve the completed
        // grade if the optional engine explanation is temporarily unavailable.
        const reply = await search(credentials, result.candidate.fen).catch(() => null);
        if (reply?.line[0]) result.reply = reply.line[0];
      }
      if (["graded", "continue", "puzzle-complete"].includes(result.status)) {
        return Message.Received({ value: { receipt: result, player: credentials.player } });
      }
      const error = result.status === "illegal" ? "That move is illegal."
        : result.status === "expired" || result.status === "consumed" || result.status === "conflict"
          ? "This position changed. Reload the puzzle."
          : "The engine could not grade this attempt. Try again or choose another move.";
      return Message.Received({ value: { error, indeterminate: result.status === "indeterminate" } });
    } catch (error) {
      return Message.Received({ value: { error: error instanceof Error ? error.message : stateWords.failed } });
    }
  }));
  return makeApp(personalMount(credentials, refresh)).pipe(Component.provide(request));
}

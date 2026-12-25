import { position, reviewCatalog, solvePersonal } from "./personal.ts";
import { comeback, gameLabel } from "./line.ts";
import { el, link } from "../games/dom.ts";
import { uiButton, uiLinkButton } from "../ui/button.ts";
import { legalTargets } from "../boardTargets.ts";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Chess, type Square } from "chess.js";
import { Effect, Queue, Schema, Stream } from "effect";
import type { Submission } from "../../drill/judge.ts";
import type { AttemptReceipt, DailyQueue, Deferral } from "../../puzzles/types.ts";
import { moveSound, playSound } from "../boardTools.ts";
import { PATIENCE_MS, puzzleUnavailable } from "../games/api.ts";
import type { PlayerProgress } from "../../progress/query.ts";
import { practiceUrl } from "../practice.ts";
import { stateWords } from "../ui/state.ts";
import { gameUrl, practiceReturn } from "../games/routes.ts";
import { Board, type BoardEvent } from "../Board.ts";
import { moveCaption, PIECE } from "../moveCaption.ts";
import "../motion.css";
import "./puzzles.css";

const Message = UiSchema.TaggedEnum({
  SelectResult: { at: Schema.Number },
  ToggleOriginal: {}, Next: {}, More: {}, Review: { at: Schema.Number, solution: Schema.Boolean }, Summary: {}, Submit: {}, Defer: {}, Hint: {}, Changed: { event: Schema.Unknown },
  Received: { value: Schema.Unknown }, Promote: { piece: Schema.String },
  Preview: { index: Schema.Number },
  Arrival: { index: Schema.Number }, Step: { delta: Schema.Number }, ToggleLeadIn: {},
});
const Model = Schema.Struct({
  resultAt: Schema.Number, history: Schema.Unknown, summary: Schema.Unknown, queue: Schema.Unknown, receipt: Schema.Unknown, busy: Schema.Boolean, error: Schema.String,
  indeterminate: Schema.Boolean,
  selected: Schema.NullOr(Schema.String), square: Schema.NullOr(Schema.String),
  move: Schema.NullOr(Schema.String), attemptId: Schema.NullOr(Schema.String),
  promotion: Schema.NullOr(Schema.String), drag: Schema.Unknown, hint: Schema.Number,
  original: Schema.Boolean, feedback: Schema.String,
  /** A finished position tells its result on its own board: what happened, another try, or the answer. */
  open: Schema.String,
  /** Lead-in replay: -1 shows the puzzle, 0 the position before the first lead-in move, k after move k. */
  preview: Schema.Number,
  /** The lead-in step shown before the current one, so the board knows which way to move. */
  stepFrom: Schema.Number,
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

/** Practice for one opening instead of today's puzzles. */
const openingId = new URLSearchParams(location.search).get("opening");
const noOpening = "There is no opening with this address.";

class Request extends Command.Service<Request>()("puzzles/Request", {
  args: { submission: Schema.Unknown }, success: Message,
}) {}

const fresh = {
  selected: null, square: null, move: null, attemptId: null, drag: null, promotion: null,
  error: "", indeterminate: false, hint: 0, open: "", feedback: "", preview: -1,
  original: false, stepFrom: -9, tapped: false, intro: false, leadInOpen: false,
};

/** The answer to send once a legal move is on the board: moves submit as soon as they are made. */
function submissionFor(model: { queue: unknown; square: string | null; hint: number }, move: string, attemptId: string) {
  const assignment = (model.queue as DailyQueue | null)?.assignment;
  if (!assignment) return null;
  const submission: Submission = { assignmentId: assignment.id, attemptId, move, square: model.square ?? (assignment.source === "own" ? assignment.danger ?? null : null),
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
          if (target?.closest(".puzzle-steps, .puzzle-replay")) e.preventDefault();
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

const hintsFor = (assignment: NonNullable<DailyQueue["assignment"]>) => (assignment.level ?? 0) > 1 ? 2 : 1;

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

const Def = Html.component({ name: "Puzzles", model: Model, message: Message });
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
        owner, assignment, board, prompt, keyboard: byKey, hinted: args.hinted, initial: args.initial as { move: string | null; square: string | null; tapped: boolean },
        reload: () => send(Message.Next()),
        ...(!queue.practice && { defer: () => send(Message.Defer()) }),
        onHint() {
          try { sessionStorage.setItem(hintKey(assignment), "1"); } catch { /* optional */ }
        },
        onGrade(receipt) {
          counts = refresh();
          send(Message.Received({ value: { receipt, player: owner.player, live: true } }));
        },
        finish(host) {
          const actions = el("div");
          actions.className = "line-actions";
          const next = () => send(Message.Next());
          const links = queue.practice?.gameId && practiceReturn(queue.practice.gameId, assignment.context.origin?.ply, new URLSearchParams(location.search));
          if (!queue.practice) actions.append(uiButton(queue.completed + 1 === queue.total ? "See today’s result" : "Next", next, "primary"));
          else {
            if (links && links.next) actions.append(uiLinkButton("Next mistake", links.next, "primary"));
            actions.append(link(links ? "Back to game" : "Back to games", links ? links.back : "/games", "review-link"));
            if (!(links && links.next)) void counts.then(data => {
              if (data?.nextMomentId && data.nextMomentId !== assignment.context.momentId)
                actions.prepend(uiLinkButton("Next position", practiceUrl(data.nextMomentId), "primary"));
            }).catch(() => {});
          }
          host.replaceChildren(actions);
        },
      });
    })));

/** The end of a Lichess puzzle: same board, same words and same way on as your own positions. */
const catalogMount = (owner: Credentials) =>
  Mount.makeStream("CatalogResult", { args: { queue: Schema.Unknown, receipt: Schema.Unknown, open: Schema.String, summary: Schema.Boolean } },
    (node: HTMLElement, args) => Stream.callback<typeof Message.Type>(events => Effect.sync(() => {
      const { assignment, completed, total, opening } = args.queue as DailyQueue, receipt = args.receipt as Reviewed["receipt"];
      if (assignment?.source !== "lichess" || receipt.status !== "puzzle-complete") return;
      const board = position(assignment.fen), prompt = el("div");
      node.replaceChildren(board.frame.el, prompt);
      reviewCatalog({ owner, assignment, receipt, board, prompt, keyboard: byKey, open: args.open as "result" | "retry" | "answer",
        next: args.summary ? uiButton(opening ? "Back to the result" : "Back to today’s result", () => Queue.offerUnsafe(events, Message.Summary()), "primary")
          : uiButton(completed + 1 < total ? "Next" : opening ? "See the result" : "See today’s result", () => Queue.offerUnsafe(events, Message.Next()), "primary") });
    })));

const makeApp = (Personal: ReturnType<typeof personalMount>, Catalog: ReturnType<typeof catalogMount>) => Def.make({
  init: ($) => $.set({ ...fresh, resultAt: -1, history: [], summary: null, busy: true, queue: null, receipt: null })
    .run(Request.make({ submission: null })),
  update: {
    Arrival: ($, { index }) => $.model.intro && $.model.preview >= 0
      ? $.evolve({ preview: index, stepFrom: $.model.preview, intro: index >= 0 }) : $.model,
    ToggleOriginal: ($) => $.evolve({ original: !$.model.original, selected: null, drag: null }),
    SelectResult: ($, { at }) => $.evolve({ resultAt: at }),
    Review: ($, { at, solution }) => {
      const item = ($.model.history as Reviewed[])[at];
      if (!item || $.model.busy) return $.model;
      return $.evolve({ ...fresh, queue: item.queue, summary: $.model.queue, receipt: item.receipt,
        open: item.receipt.status === "puzzle-complete" && item.receipt.solved ? "result" : solution ? "answer" : "retry" });
    },
    Summary: ($) => $.evolve({ ...fresh, queue: $.model.summary, receipt: null, summary: null }),
    Next: ($) => $.model.busy ? $.model : $.evolve({ ...fresh, busy: true, receipt: null, queue: null })
      .run(Request.make({ submission: null })),
    More: ($) => $.model.busy ? $.model : $.evolve({ ...fresh, busy: true, receipt: null, queue: null, history: [], resultAt: -1 })
      .run(Request.make({ submission: "more" })),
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
          feedback: `${move.san} is right. They played ${assignment.lastMove.san}.` });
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
      return $.evolve({ receipt: reply.receipt, open: "result", busy: false, error: "", indeterminate: false, intro: false, history });
    },
    Hint: ($) => {
      const assignment = ($.model.queue as DailyQueue | null)?.assignment;
      if (!assignment || $.model.busy) return $.model;
      // One hint, or two for a strong player: what kind of move it is, then the piece. The answer is only offered after a try.
      const hint = Math.min($.model.hint + 1, hintsFor(assignment));
      try {
        sessionStorage.setItem(hintKey(assignment), String(hint));
      } catch { /* The active model still tracks hints when tab storage is unavailable. */ }
      return $.evolve({ hint, preview: -1, leadInOpen: false, original: false, selected: null });
    },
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
      if (!$.model.promotion || $.model.busy || $.model.receipt) return $.model;
      const move = $.model.promotion + piece;
      const assignment = ($.model.queue as DailyQueue).assignment!;
      moveSound(new Chess(assignment.fen).move(move).san);
      if (assignment.source === "own") return $.evolve({ move, promotion: null });
      const attemptId = crypto.randomUUID();
      const submission = submissionFor($.model, move, attemptId);
      return submission ? $.evolve({ move, attemptId, promotion: null, busy: true, error: "" })
        .run(Request.make({ submission })) : $.model;
    },
    Preview: ($, { index }) => $.evolve({ preview: index, selected: null, drag: null,
      stepFrom: previewStep($.model), intro: false }),
    Step: ($, { delta }) => {
      const assignment = ($.model.queue as DailyQueue | null)?.assignment;
      const moves = assignment?.source === "own" ? assignment.context.leadIn?.moves.length ?? 0 : 0;
      if (!moves || $.model.busy || $.model.receipt) return $.model;
      // The puzzle itself is the position after the last lead-in move.
      const from = previewStep($.model, moves);
      const to = Math.max(0, Math.min(moves, from + delta));
      return to === from ? $.model : $.evolve({ leadInOpen: true, preview: to === moves ? -1 : to, stepFrom: from,
        selected: null, drag: null, intro: false });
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
    const receipt = model.receipt as Reviewed["receipt"] | null;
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
      assignment ? null : h.a.class("button-primary").attr("href", "/drills").children("Practice your mistakes"),
      h.a.class("review-link").attr("href", links?.back ?? "/games").children(links ? "Back to game" : "Back to games"),
      links?.next ? h.a.class("review-link").attr("href", links.next).children("Next mistake") : null,
    ) : null;
    const opening = queue?.opening;
    const catalogMessage = queue?.catalog === "missing" ? "Load the Lichess catalog to add matched puzzles."
      : queue?.catalog === "error" ? "Could not read the Lichess catalog. Check the catalog file and try again." : "";
    if (!assignment && !queue && model.busy && !practice) {
      // Hold the puzzle's geometry while it loads: an empty board where the board will be.
      return h.section.class("puzzle-layout puzzle-loading").attr("aria-busy", "true").children(
        h.div.class("puzzle-instruction").children(
          h.p.class("puzzle-meta puzzle-eyebrow").children(openingId ? "Puzzles from this opening" : "Today’s puzzles"),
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
        model.error === noOpening ? h.a.class("ui-button control").attr("data-kind", "secondary").attr("href", "/progress?view=openings").children("All openings")
          : h.button.attr("type", "button").class("ui-button control").attr("data-kind", "secondary")
            .on("click", () => Message.Next()).children(stateWords.tryAgain),
      );
    }
    if (!assignment || !queue) {
      const heading = model.busy ? openingId ? "Loading the puzzles…" : "Loading today’s puzzles…" : model.error ? "Could not load puzzles"
        : practice ? "This move is no longer a puzzle"
        : opening ? queue.completed ? opening.name : `No puzzles from the ${opening.name}`
        : queue?.completed ? "Puzzles done" : "No puzzles available";
      // Open the first miss. Returning from a replay preserves the selected position.
      const at = history[model.resultAt] ? model.resultAt : Math.max(0, history.findIndex(item => !solved(item)));
      const item = !practice && queue?.completed ? history[at] : undefined;
      const decision = item?.queue.assignment;
      const result = item?.receipt;
      const played = result?.status === "graded" ? result.candidateLine[0] : result?.candidate;
      const retry = result?.status === "puzzle-complete" && !result.solved;
      const source = decision?.source === "own" ? `vs ${decision.context.opponent} · Move ${decision.context.moveNumber}` : opening ? "Puzzles" : "Lichess";
      const learn = opening && `/drills?learn=${opening.moves.join(".")}&color=${opening.color}`;
      return h.section.class(decision ? "puzzle-finish with-diagram" : "puzzle-finish hero").attr("aria-busy", model.busy ? "true" : "false").children(
        item ? h.div.class("puzzle-instruction").children(
          h.p.class("puzzle-meta puzzle-eyebrow").children(
            h.span.class("result-source").children(source),
            history.length > 1 ? h.span.class("set-n").children(`${item.queue.completed + 1} of ${item.queue.total}`) : null,
          ),
          h.h2.attr("role", "status").children(heading),
        ) : h.h2.attr("role", "status").children(heading),
        queue?.completed ? h.p.class("puzzle-score").children(
          `You solved ${queue.clean} of ${queue.completed} without help.`,
          queue.again ? ` ${queue.again === queue.completed ? queue.again === 1 ? "It comes" : "They all come"
            : queue.clean + queue.again === queue.completed ? `The other ${queue.again === 1 ? "one comes" : queue.again + " come"}`
            : `${queue.again} of the others ${queue.again === 1 ? "comes" : "come"}`} back tomorrow.` : "",
        ) : null,
        !practice && catalogMessage ? h.p.children(catalogMessage) : null, error,
        opening && !catalogMessage ? h.p.children(!opening.puzzles ? "Lichess has none that start from it. You can still learn its moves."
          : opening.unseen ? "" : `That was every puzzle from this opening${opening.puzzles < 20 ? `. There ${opening.puzzles === 1 ? "is only one" : `are only ${opening.puzzles}`}` : ""}.`) : null,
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
            decision.source === "own" ? [
              decision.context.momentId && !solved(item) ? h.a.class("button-primary missed-position").attr("href", practiceUrl(decision.context.momentId)).children("Try again") : null,
              decision.context.origin ? h.a.class("review-link").attr("href", gameUrl(decision.context.origin.gameId, decision.context.origin.ply)).children("See it in the game") : null,
            ] : [
              button(retry ? "Try again" : "See moves", Message.Review({ at, solution: false }), retry ? "button-primary missed-position" : "control"),
              retry ? h.button.attr("type", "button").class("result-solution")
                .attr("aria-label", `Show the answer of puzzle ${item.queue.completed + 1}`)
                .on("click", () => Message.Review({ at, solution: true })).children("Show answer") : null,
            ],
          ),
        ) : null,
        opening && !model.error ? h.div.class("puzzle-actions").children(
          opening.puzzles ? button(opening.unseen ? `${Math.min(8, opening.unseen)} more` : "Again", Message.More(), "button-primary") : null,
          h.a.class(opening.puzzles ? "review-link" : "button-primary").attr("href", learn!).children("Learn the moves"),
          opening.instead ? h.a.class("review-link").attr("href", `/drills?${new URLSearchParams({ opening: opening.instead.id, color: opening.color })}`).children(`Puzzles from the ${opening.instead.name}`) : null,
          h.a.class("review-link").attr("href", `/rematch?opening=${opening.moves.join(".")}&color=${opening.color}`).children("Play it against Nemesis"),
        ) : !practice && !model.error ? h.div.class("puzzle-actions").children(
          h.a.class("review-link").attr("href","/drills?mode=blitz").children("Timed puzzles"),
          h.a.class("review-link").attr("href","/rematch").children("Play Nemesis"),
        ) : null,
        back || (!model.busy && !queue?.completed && (!opening || catalogMessage)) ? h.div.class("puzzle-actions").children(
          back, model.busy || practice && !model.error ? null : button(model.error ? "Try again" : "Check again", Message.Next()),
        ) : null,
      );
    }
    if (assignment.source === "own" && (model.move || model.square || receipt)) {
      return h.section.key(assignment.id).class("personal-board").onMount(Personal({ queue,
        initial: { move: model.move, tapped: model.tapped, square: model.square }, hinted: model.hint > 0 }));
    }
    if (assignment.source === "lichess" && receipt) {
      return h.section.key(assignment.id + model.open).class("personal-board").onMount(Catalog({ queue, receipt, open: model.open, summary: !!model.summary }));
    }
    const root = new Chess(assignment.fen);
    const context = assignment.source === "own" ? assignment.context : null;
    const leadIn = context?.leadIn;
    const leadSteps = leadIn?.moves.length ?? 0;
    const previewing = leadIn && model.preview >= 0 ? model.preview : -1;
    const previewMove = previewing > 0 ? leadIn!.moves[previewing - 1] : undefined;
    const chosen = model.move
      ? root.moves({ square: model.move.slice(0, 2) as Square, verbose: true }).find(move => move.lan === model.move)
      : undefined;
    const naming = assignment.source === "own" && assignment.needsSquare;
    const opened = assignment.source === "lichess" ? assignment.lastMove : leadIn?.moves.at(-1);
    const lastMove = previewing >= 0 ? previewMove ?? null : chosen ?? opened ?? null;
    // Which way the board moves in this render. Each flag is tied to a step the user (or server) just took.
    const shownStep = previewing >= 0 ? previewing : leadSteps;
    const arriving = model.intro && previewing >= 0;
    const replay = (arriving || model.leadInOpen) && !model.busy ? leadIn?.moves ?? [] : [];
    const replayButton = (label: string, index: number) => h.button.attr("type", "button")
      .attr("aria-pressed", shownStep === index ? "true" : "false")
      .on("click", () => Message.Preview({ index: index === leadSteps ? -1 : index }))
      .children(label);
    const stepButton = (label: string, delta: -1 | 1) => h.button.attr("type", "button")
      .class(`control ${delta < 0 ? "step-back" : "step-forward"}`)
      .attr("disabled", (delta < 0 ? shownStep === 0 : shownStep === replay.length) ? "" : undefined)
      .attr("aria-keyshortcuts", delta < 0 ? "ArrowLeft" : "ArrowRight")
      .attr("title", `${label} (${delta < 0 ? "←" : "→"})`)
      .on("click", () => Message.Step({ delta })).children(label);
    const replayMove = replay[shownStep - 1];
    const before = replay[shownStep - 2]?.fen ?? leadIn?.start;
    const shown = replayMove && before ? new Chess(before).move(replayMove.uci) : null;
    const caption = shown ? moveCaption(shown, root.turn()) : "Starting position";
    const fromPreview = model.stepFrom >= 0 && model.stepFrom !== shownStep;
    const slide = previewing >= 0 || fromPreview ? fromPreview && shownStep > model.stepFrom && Boolean(lastMove) : model.intro && !chosen;
    const stepBack = fromPreview && shownStep === model.stepFrom - 1 ? leadIn?.moves[model.stepFrom - 1] ?? null : null;
    const heading = assignment.source === "lichess" && assignment.step > 0 ? "How do you go on?"
      : naming ? "What are they attacking?"
      : assignment.source === "own" ? (assignment.clearAnswer ? "Find the best move" : "Find a better move")
      : assignment.kind === "defend" ? "Find a defense" : "Find the best move";
    const hintPiece = assignment.hints.square && model.hint === hintsFor(assignment) ? root.get(assignment.hints.square as Square) : undefined;
    const played = model.original && context && previewing < 0 && !model.selected && !chosen && !model.hint && !naming
      ? root.moves({ verbose: true }).find(m => m.san === context.playedSan) : null;
    const promotion = model.promotion ? h.div.class("puzzle-actions puzzle-promote").attr("role", "group")
      .attr("aria-label", "Promote pawn").children(
        ...([["q", "Queen"], ["r", "Rook"], ["b", "Bishop"], ["n", "Knight"]] as const).map(([piece, label]) =>
          button(label, Message.Promote({ piece }))),
      ) : null;
    const boardInput = (event: BoardEvent) => Message.Changed({ event });
    return h.section.class("puzzle-layout").onMount(StepKeys().pipe(Mount.map((delta) => Message.Step({ delta })))).children(
      h.div.class("puzzle-instruction").children(
        arriving ? h.span.attr("hidden", "").onMount(Arrival({ length: leadSteps }).pipe(Mount.map(index => Message.Arrival({ index })))) : null,
        h.p.class("puzzle-meta puzzle-eyebrow" + (context ? " puzzle-origin" : "")).children(
          context ? gameLabel(context) : opening?.name ?? "Lichess puzzle",
          // In your own game you are the side at the bottom.
          previewing >= 0 || context ? "" : ` · ${root.turn() === "b" ? "Black" : "White"} to move`,
          queue.total > 1 ? h.span.class("set-n").children(
            `${Math.min(queue.total, queue.completed + 1)} of ${queue.total}`,
          ) : null),
        h.h2.attr("role", "status").class("puzzle-heading").children(previewing >= 0 ? "The moves before this" : heading),
        naming ? h.p.class("puzzle-meta").children("Tap your piece in danger.") : null,
        context?.last ? h.p.class("puzzle-meta puzzle-again").children(comeback(context.last)) : null,
      ),
      h.div.class("puzzle-board").children(Board(h, {
        fen: previewing === 0 ? leadIn!.start : previewMove?.fen ?? assignment.fen,
        flipped: root.turn() === "b", selected: model.selected,
        ...(model.selected ? { targets: legalTargets(root, model.selected) } : {}),
        lastMove,
        slide, back: stepBack, previousFen: slide ? before : undefined,
        pending: chosen && previewing < 0 ? { from: chosen.from, to: chosen.to, after: chosen.after, slide: model.tapped } : null,
        hint: previewing < 0 && model.hint && hintPiece ? assignment.hints.square : null,
        arrows: played ? [{ from: played.from, to: played.to, tone: "bad" }]
          : opened && lastMove === opened && !model.selected && !model.hint && previewing < 0 ? [{ from: opened.from, to: opened.to, tone: "history" }] : [],
        drag: model.drag as { from: string } | null,
        badge: null, readOnly: model.busy, squareOnly: naming || previewing >= 0,
        input: {
          pointer: boardInput,
          key: (square) => boardInput({ _tag: "Tap", square }),
        },
      })),
      !arriving && replay.length ? h.div.class("puzzle-steps").attr("role", "group")
        .attr("aria-label", "Replay your game").children(
          stepButton(shownStep === 1 ? "Start position" : "Previous move", -1),
          h.span.class("puzzle-meta replay-position").attr("title", "Use ← and → to step through moves").children(
            shown ? h.span.key(shown.lan).class("replay-path").children(
              h.img.attr("src", `/drills/pieces/${shown.color}${shown.piece.toUpperCase()}.svg`).attr("alt", PIECE[shown.piece]),
              `${shown.from}–${shown.to}`,
            ) : null,
            `Move ${shownStep}/${replay.length}`,
          ),
          stepButton("Next move", 1),
          h.p.attr("role", "status").children(caption),
        ) : null,
      h.div.key("panel").class("puzzle-panel").attr("aria-busy", model.busy ? "true" : "false").children(
        model.feedback ? h.p.key(model.feedback).class("puzzle-feedback").attr("role", "status").children(model.feedback) : null,
        promotion,
        leadIn?.moves.length && !arriving ? h.div.class(`puzzle-leadin${model.leadInOpen ? " is-open" : ""}`).children(
          h.button.attr("type", "button").class("puzzle-leadin-toggle").attr("aria-expanded", model.leadInOpen ? "true" : "false")
            .attr("aria-controls", "puzzle-leadin-moves").on("click", () => Message.ToggleLeadIn())
            .children(h.span.class("chev").attr("aria-hidden", "true"), "The moves before this"),
          model.leadInOpen ? h.div.key("moves").attr("id", "puzzle-leadin-moves").class("puzzle-actions puzzle-replay replay").attr("aria-label", "Replay the game").children(
            replayButton("Start", 0),
            ...leadIn.moves.map((move, index) => replayButton(move.san, index + 1)),
            previewing >= 0 ? button("Back to puzzle", Message.Preview({ index: -1 }), "puzzle-primary") : null,
          ) : null,
        ) : null,
        model.busy ? h.p.class("puzzle-meta puzzle-checking").attr("role", "status").children("Checking your move…") : null,
        !arriving && !model.busy && model.hint < hintsFor(assignment) ? h.div.class("puzzle-actions").children(
          context && !naming && previewing < 0 && !model.hint ? h.button.attr("type", "button").class("puzzle-original")
            .attr("aria-pressed", model.original ? "true" : "false").on("click", () => Message.ToggleOriginal())
            .attr("title", "Show it on the board").children("You played " + context.playedSan) : null,
          button("Show hint", Message.Hint(), "puzzle-quiet"),
        ) : null,
        model.hint ? h.p.class("puzzle-hints").attr("aria-live", "polite").children(
          hintPiece ? `${naming ? "Look at" : "Move"} your ${PIECE[hintPiece.type]} on ${assignment.hints.square}.` : assignment.hints.threat) : null,
        back,
        error, model.indeterminate && !practice ? h.div.class("puzzle-actions").children(
          button("Leave it for today", Message.Defer(), "", model.busy),
        ) : model.error ? button("Try again", Message.Next()) : null,
      ),
    );
  },
});

export function puzzlesApp(credentials: Credentials, refresh: () => Promise<PlayerProgress["ownPractice"]>) {
  const momentId = new URLSearchParams(location.search).get("moment");
  const color = new URLSearchParams(location.search).get("color");
  const nextPath = momentId ? `/next?${new URLSearchParams({ momentId })}`
    : openingId ? `/next?${new URLSearchParams({ opening: openingId, ...(color && { color }) })}` : "/next";
  const request = Request.toLayer(({ submission: sent }) => Effect.promise(async () => {
    const more = sent === "more", submission = more ? null : sent;
    try {
      const base = `/api/players/${encodeURIComponent(credentials.player)}/drills`;
      const response = await fetch(base + (submission ? "/attempts" : nextPath + (more ? "&more" : "")), {
        method: submission ? "POST" : "GET",
        headers: { authorization: `Bearer ${credentials.token}`, "content-type": "application/json" },
        ...(submission ? { body: JSON.stringify(submission) } : {}),
        signal: AbortSignal.timeout(PATIENCE_MS),
      });
      if (response.status === 503) throw new Error(puzzleUnavailable);
      if (response.status === 404 && openingId) throw new Error(noOpening);
      if (!response.ok) throw new Error(response.status === 401 ? "Check your owner token." : stateWords.failed);
      const result = await response.json();
      if (!submission) return Message.Received({ value: { queue: result, player: credentials.player } });
      if (result.status === "deferred") return Message.Received({ value: { deferred: true } });
      if ("defer" in (submission as Submission | Deferral)) {
        return Message.Received({ value: { error: "Could not defer this position. Try again." } });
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
  return makeApp(personalMount(credentials, refresh), catalogMount(credentials)).pipe(Component.provide(request));
}

import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Chess, type Square } from "chess.js";
import { Effect, Schema } from "effect";
import type { Submission } from "../../drill/judge.ts";
import { lineTactics } from "../../domain/motifs.ts";
import type { LineStep } from "../../domain/types.ts";
import type { AttemptReceipt, DailyQueue, Deferral } from "../../puzzles/types.ts";
import { reportUrl } from "../games/copy.ts";
import { Board, type BoardEvent } from "../Board.ts";
import "./puzzles.css";

const Message = UiSchema.TaggedEnum({
  Next: {}, Submit: {}, Defer: {}, Hint: {}, ClearSquare: {}, Changed: { event: Schema.Unknown },
  Received: { value: Schema.Unknown }, Promote: { piece: Schema.String },
  Replay: { index: Schema.Number }, Line: { name: Schema.String },
});
const Model = Schema.Struct({
  queue: Schema.Unknown, receipt: Schema.Unknown, busy: Schema.Boolean, error: Schema.String,
  indeterminate: Schema.Boolean,
  selected: Schema.NullOr(Schema.String), square: Schema.NullOr(Schema.String),
  move: Schema.NullOr(Schema.String), attemptId: Schema.NullOr(Schema.String),
  promotion: Schema.NullOr(Schema.String), drag: Schema.Unknown, hint: Schema.Number,
  index: Schema.Number, line: Schema.String, feedback: Schema.String,
});
type Reply = { queue: DailyQueue } | { receipt: AttemptReceipt } | { error: string; indeterminate?: boolean } | { deferred: true };
type Credentials = { player: string; token: string };

class Request extends Command.Service<Request>()("puzzles/Request", {
  args: { submission: Schema.Unknown }, success: Message,
}) {}

type ReviewLine = "candidateLine" | "bestLine" | "punishLine";

function whyMoveWorks(root: Chess, receipt: Extract<AttemptReceipt, { status: "graded" }>, kind: string) {
  const move = receipt.candidateLine[0];
  if (!move) return "Your move passed the engine check.";
  if (move.san.endsWith("#")) return `${move.san} works because it gives checkmate.`;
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
  return `${move.san} keeps your win chance within five percentage points of the engine’s best move.`;
}

function gameFeedback(played: string, explanations: readonly string[]) {
  const lead = `You played ${played}`;
  const [first, ...rest] = explanations;
  if (first === lead || first?.startsWith(`${lead}.`) || first?.startsWith(`${lead} `)) {
    return [`In the game you${first.slice(3)}`, ...rest];
  }
  return [`In the game you played ${played}.`, ...explanations];
}

const fresh = {
  selected: null, square: null, move: null, attemptId: null, drag: null, promotion: null,
  error: "", indeterminate: false, hint: 0, index: 0, line: "bestLine", feedback: "",
};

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
const App = Def.make({
  init: ($) => $.set({ ...fresh, busy: true, queue: null, receipt: null })
    .run(Request.make({ submission: null })),
  update: {
    Next: ($) => $.model.busy ? $.model : $.evolve({ ...fresh, busy: true, receipt: null, queue: null })
      .run(Request.make({ submission: null })),
    Received: ($, { value }) => {
      const reply = value as Reply;
      if ("queue" in reply) return $.evolve({ queue: reply.queue, busy: false, hint: savedHint(reply.queue.assignment) });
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
        return $.evolve({ ...fresh, queue: { ...queue, assignment }, busy: false,
          feedback: `${move.san} is right. Opponent played ${assignment.lastMove.san}.` });
      }
      const index = reply.receipt.status === "puzzle-complete" && reply.receipt.solved ? reply.receipt.line.length : 0;
      const line = reply.receipt.status === "graded" && reply.receipt.movePassed ? "candidateLine" : "bestLine";
      return $.evolve({ receipt: reply.receipt, busy: false, index, line, error: "", indeterminate: false });
    },
    Hint: ($) => {
      const assignment = ($.model.queue as DailyQueue | null)?.assignment;
      if (!assignment || $.model.busy) return $.model;
      const hint = Math.min(3, $.model.hint + 1);
      try {
        sessionStorage.setItem(hintKey(assignment), String(hint));
      } catch { /* The active model still tracks hints when tab storage is unavailable. */ }
      return $.evolve({ hint });
    },
    ClearSquare: ($) => $.evolve({ square: null, move: null, attemptId: null, promotion: null, selected: null }),
    Submit: ($) => {
      const assignment = ($.model.queue as DailyQueue | null)?.assignment;
      if (!assignment || !$.model.move || !$.model.attemptId || $.model.busy || $.model.receipt) return $.model;
      const submission: Submission = { assignmentId: assignment.id, attemptId: $.model.attemptId,
        move: $.model.move, square: $.model.square,
        ...($.model.hint > 0 ? { hinted: true } : {}),
        ...(assignment.source === "lichess" ? { step: assignment.step } : {}),
      };
      return $.evolve({ busy: true, error: "" }).run(Request.make({ submission }));
    },
    Defer: ($) => {
      const queue = $.model.queue as DailyQueue | null;
      if (queue?.assignment?.source !== "own" || !$.model.indeterminate || $.model.busy) return $.model;
      const submission: Deferral = { assignmentId: queue.assignment.id, day: queue.day, defer: true };
      return $.evolve({ busy: true, error: "" }).run(Request.make({ submission }));
    },
    Promote: ($, { piece }) => $.model.promotion
      ? $.evolve({ move: $.model.promotion + piece, attemptId: crypto.randomUUID(), promotion: null })
      : $.model,
    Replay: ($, { index }) => $.evolve({ index }),
    Line: ($, { name }) => $.evolve({ line: name, index: 0 }),
    Changed: ($, { event }) => {
      const input = event as BoardEvent;
      const assignment = ($.model.queue as DailyQueue | null)?.assignment;
      if (!assignment || $.model.busy || $.model.receipt) return $.model;
      if (assignment.source === "own" && assignment.needsSquare && !$.model.square) {
        return input._tag === "Tap" ? $.evolve({ square: input.square }) : $.model;
      }
      if (input._tag === "Lift") return $.evolve({ drag: { from: input.from, dx: 0, dy: 0 } });
      if (input._tag === "Drag") {
        const drag = $.model.drag as { from: string } | null;
        return drag ? $.evolve({ drag: { ...drag, dx: input.dx, dy: input.dy } }) : $.model;
      }
      const from = input._tag === "Drop" ? input.from : $.model.selected;
      const to = input._tag === "Drop" ? input.to : input.square;
      const board = new Chess(assignment.fen);
      const legal = from && to ? board.moves({ verbose: true }).filter((move) => move.from === from && move.to === to) : [];
      if (legal.length > 1) return $.evolve({
        promotion: from! + to!, move: null, drag: null, selected: null,
      });
      if (legal[0]) return $.evolve({
        move: legal[0].lan, attemptId: legal[0].lan === $.model.move ? $.model.attemptId : crypto.randomUUID(),
        promotion: null, drag: null, selected: null,
      });
      const own = to && board.get(to as Square)?.color === board.turn();
      return $.evolve({ drag: null, selected: input._tag === "Tap" && own ? to : null });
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
    const back = practice ? h.a.class("review-link").attr("href", practice.gameId ? reportUrl(practice.gameId) : "/games")
      .children(practice.gameId ? "Back to game review" : "Back to games") : null;
    const catalogMessage = queue?.catalog === "missing" ? "Load the Lichess catalog to add matched puzzles."
      : queue?.catalog === "error" ? "Could not read the Lichess catalog. Check the catalog file and try again." : "";
    if (!assignment || !queue) {
      const heading = model.busy ? "Loading today’s puzzles…" : model.error ? "Could not load puzzles"
        : practice ? queue?.nextDueAt ? "Practice is scheduled" : "This position is unavailable"
        : queue?.completed ? "Daily set complete" : "No puzzles available";
      const next = queue?.nextDueAt;
      return h.section.class("puzzle-finish drill-card").attr("aria-busy", model.busy ? "true" : "false").children(
        h.h2.attr("role", "status").children(heading),
        queue?.completed ? h.dl.class("puzzle-totals").children(
          h.div.children(h.dt.children("Practiced"), h.dd.children(String(queue.completed))),
          h.div.children(h.dt.children("Solved unaided"), h.dd.children(String(queue.clean))),
          h.div.children(h.dt.children("Current streak"), h.dd.children(String(queue.streak))),
        ) : null,
        next ? h.p.class("puzzle-meta").children(`Next mistake review ${new Date(next).toLocaleString()}`) : null,
        !practice && catalogMessage ? h.p.children(catalogMessage) : null, error, back,
        model.busy ? null : button("Check again", Message.Next()),
      );
    }
    const root = new Chess(assignment.fen);
    const chosen = root.moves({ verbose: true }).find((move) => move.lan === model.move);
    const line: readonly LineStep[] = catalogResult?.line ??
      ownResult?.[model.line as ReviewLine] ?? [];
    const step = line[model.index - 1];
    const arrow = line[model.index];
    const tone = model.line === "punishLine" || (model.line === "candidateLine" && ownResult?.movePassed === false)
      ? "bad" : "good";
    const targets = model.selected ? root.moves({ square: model.selected as Square, verbose: true }).map((move) => move.to) : [];
    const naming = assignment.source === "own" && assignment.needsSquare && !model.square;
    const lastMove = step ?? (receipt ? null : chosen ?? (assignment.source === "lichess" ? assignment.lastMove : null));
    const clean = ownResult ? ownResult.clean ?? (ownResult.movePassed && ownResult.squarePassed !== false)
      : catalogResult?.clean;
    const heading = ownResult ? ownResult.movePassed ? "Good move" : "Review this mistake"
      : catalogResult ? catalogResult.solved ? "Puzzle solved" : "Review the solution"
      : naming ? "Name the threatened square"
      : assignment.kind === "thrown-win" ? "Keep the win"
      : assignment.kind === "missed-tactic" ? "Find the tactic"
      : assignment.kind === "missed-threat" || assignment.kind === "defend" ? "Find a defense"
      : assignment.source === "own" ? "Find a better move" : "Find the best move";
    const shownHints = [
      { label: "Threat", text: assignment.hints.threat },
      ...(assignment.hints.square ? [{ label: "Square", text: assignment.hints.square }] : []),
      ...(assignment.hints.answer ? [{ label: "Answer", text: assignment.hints.answer }] : []),
    ];
    const streak = receipt ? clean ? queue.streak + 1 : 0 : queue.streak;
    const progress = queue.completed + (receipt ? 1 : 0);
    const context = assignment.source === "own" ? assignment.context : null;
    const explanations = ownResult?.explanation ?? catalogResult?.explanation ?? [];
    const solvedReason = ownResult?.movePassed ? whyMoveWorks(root, ownResult, assignment.kind) : null;
    const gameNotes = ownResult && context ? gameFeedback(context.playedSan, explanations) : [];
    const answer = ownResult && !ownResult.movePassed ? ownResult.bestLine[0]
      : catalogResult && !catalogResult.solved ? catalogResult.line[assignment.source === "lichess" ? assignment.step : 0] : null;
    return h.section.class("puzzle-layout").children(
      h.div.class("puzzle-instruction").children(
        h.p.class("puzzle-meta").children(context ? "From your game" : "Matched Lichess puzzle",
          receipt ? "" : ` · ${root.turn() === "b" ? "Black" : "White"} to move`),
        h.h2.attr("role", "status").children(heading),
        context ? h.p.class("puzzle-meta").children(`vs ${context.opponent}, move ${context.moveNumber}.`,
          receipt ? "" : ` You played ${context.playedSan}.`) : null,
      ),
      receipt && (solvedReason || gameNotes.length || explanations.length || answer || ownResult?.squarePassed === false)
        ? h.div.class("puzzle-explanation").attr("aria-live", "polite").children(
          solvedReason ? h.p.class("puzzle-candidate").children(solvedReason) : null,
          ...gameNotes.map((sentence, index) => h.p.class(index === 0 ? "puzzle-game-move" : "").children(sentence)),
          ...(!ownResult ? explanations.map((sentence) => h.p.children(sentence)) : []),
          answer && !explanations.length ? h.p.children(`Try ${answer.san}.`) : null,
          ownResult?.squarePassed === false ? h.p.children(`The threatened square was ${ownResult.threatenedSquare}.`) : null,
        ) : null,
      h.div.class("puzzle-board").children(Board(h, {
        fen: step?.fen ?? catalogResult?.rootFen ?? assignment.fen,
        flipped: root.turn() === "b", selected: model.selected, targets, lastMove,
        slide: Boolean(step || (lastMove && !chosen)),
        hint: ownResult?.threatenedSquare ?? (model.hint >= 2 ? assignment.hints.square : model.square),
        arrows: receipt && arrow ? [{ ...arrow, tone }] : [],
        drag: model.drag as { from: string; dx: number; dy: number } | null,
        badge: null, readOnly: model.busy || Boolean(receipt),
        input: {
          pointer: (event) => Message.Changed({ event }),
          key: (square) => Message.Changed({ event: { _tag: "Tap", square } }),
        },
      })),
      h.div.class("puzzle-panel").attr("aria-busy", model.busy ? "true" : "false").children(
        h.div.class("puzzle-status puzzle-meta").children(
          h.span.children(`${progress} of ${queue.total} complete`), practice ? null : h.span.children(`Streak ${streak}`)),
        h.progress.attr("max", String(queue.total)).attr("value", String(progress)).attr("aria-label", practice ? "Review puzzle progress" : "Daily set progress"),
        !receipt && model.feedback ? h.p.attr("role", "status").children(model.feedback) : null,
        !receipt && model.square ? h.div.class("puzzle-actions").children(
          h.span.children(`Marked ${model.square}`), button("Change square", Message.ClearSquare(), "", model.busy),
        ) : null,
        !receipt && model.promotion ? h.div.class("puzzle-actions").attr("role", "group")
          .attr("aria-label", "Promote pawn").children(
            ...[["q", "Queen"], ["r", "Rook"], ["b", "Bishop"], ["n", "Knight"]].map(([piece, label]) =>
              button(label!, Message.Promote({ piece: piece! }))),
          ) : null,
        !receipt ? h.div.class("puzzle-actions").children(
          button(model.busy ? "Checking…" : chosen ? `Play ${chosen.san}` : "Play move", Message.Submit(),
            "puzzle-primary", model.busy || !chosen),
          model.hint < shownHints.length ? button(
            ["Show hint", "Show square hint", "Show answer"][model.hint]!, Message.Hint(), "", model.busy,
          ) : null,
        ) : null,
        !receipt && model.hint ? h.dl.class("puzzle-hints").attr("aria-live", "polite").children(
          shownHints.slice(0, model.hint).map(({ label, text }) =>
            h.div.children(h.dt.children(label), h.dd.children(text))),
        ) : null,
        receipt ? h.div.class("puzzle-review").children(
          clean === false && (catalogResult?.solved || (ownResult?.movePassed && ownResult.squarePassed !== false))
            ? h.p.class("puzzle-meta").children("Solved with a hint") : null,
          ownResult ? h.div.class("puzzle-actions").attr("aria-label", "Choose a line").children(
            [["bestLine", "Best line"], ["candidateLine", "Your line"], ["punishLine", "Game move"]]
              .map(([name, label]) => ownResult[name as ReviewLine]?.length ? h.button
                .attr("type", "button").attr("aria-pressed", model.line === name ? "true" : "false")
                .on("click", () => Message.Line({ name: name! })).children(label!) : null),
          ) : null,
          line.length ? h.div.class("puzzle-actions puzzle-replay replay").attr("aria-label", "Replay moves").children(
            button("Start", Message.Replay({ index: 0 })),
            ...line.map((move, index) => h.button.attr("type", "button")
              .attr("aria-pressed", model.index === index + 1 ? "true" : "false")
              .on("click", () => Message.Replay({ index: index + 1 })).children(move.san)),
          ) : null,
          ownResult ? h.p.class("puzzle-meta").children(`Review again ${new Date(ownResult.dueAt).toLocaleDateString()}`) : null,
          practice ? back : button(progress === queue.total ? "Finish daily set" : "Next puzzle", Message.Next(), "puzzle-primary"),
        ) : back,
        error, model.indeterminate && !practice ? h.div.class("puzzle-actions").children(
          button("Defer for today", Message.Defer(), "", model.busy),
        ) : model.error ? button("Reload puzzle", Message.Next()) : null,
      ),
    );
  },
});

export function puzzlesApp(credentials: Credentials) {
  const momentId = new URLSearchParams(location.search).get("moment");
  const nextPath = momentId ? `/next?${new URLSearchParams({ momentId })}` : "/next";
  const request = Request.toLayer(({ submission }) => Effect.promise(async () => {
    try {
      const base = `/api/players/${encodeURIComponent(credentials.player)}/drills`;
      const response = await fetch(base + (submission ? "/attempts" : nextPath), {
        method: submission ? "POST" : "GET",
        headers: { authorization: `Bearer ${credentials.token}`, "content-type": "application/json" },
        ...(submission ? { body: JSON.stringify(submission) } : {}),
        signal: AbortSignal.timeout(submission ? 50_000 : 15_000),
      });
      if (!response.ok) throw new Error(response.status === 401 ? "Check your owner token." : "Request failed. Try again.");
      const result = await response.json();
      if (!submission) return Message.Received({ value: { queue: result } });
      if (result.status === "deferred") return Message.Received({ value: { deferred: true } });
      if ("defer" in (submission as Submission | Deferral)) {
        return Message.Received({ value: { error: "Could not defer this position. Try again." } });
      }
      if (["graded", "continue", "puzzle-complete"].includes(result.status)) {
        return Message.Received({ value: { receipt: result } });
      }
      const error = result.status === "illegal" ? "That move is illegal."
        : result.status === "expired" || result.status === "consumed" || result.status === "conflict"
          ? "This position changed. Reload the puzzle."
          : "The engine could not grade this attempt. Try again or choose another move.";
      return Message.Received({ value: { error, indeterminate: result.status === "indeterminate" } });
    } catch (error) {
      return Message.Received({ value: { error: error instanceof Error ? error.message : "Request failed." } });
    }
  }));
  return App.pipe(Component.provide(request));
}

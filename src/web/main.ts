import { openProgress } from "./progress/App.ts";
import { rematchApp } from "./rematch/App.ts";
import { Command, Component, UiSchema } from "@effect/ui";
import { BrowserHost, Html } from "@effect/ui/html";
import { Chess, type Square } from "chess.js";
import { Effect, Layer, Schema } from "effect";
import { Board, type BoardEvent } from "./Board.ts";
import type { Receipt, Submission } from "../drill/judge.ts";

type Queue = { due: number; nextDueAt: number | null; assignment: { id: string; fen: string; kind: string } | null };
type Reply = { queue: Queue } | { receipt: Receipt } | { error: string };
let credentials: { player: string; token: string };

const Message = UiSchema.TaggedEnum({
  Next: {}, Submit: {}, Changed: { event: Schema.Unknown }, Received: { value: Schema.Unknown },
  Promote: { piece: Schema.String }, Replay: { index: Schema.Number }, Line: { name: Schema.String },
});
const Model = Schema.Struct({
  queue: Schema.Unknown, receipt: Schema.Unknown, busy: Schema.Boolean, error: Schema.String,
  selected: Schema.NullOr(Schema.String), square: Schema.NullOr(Schema.String),
  move: Schema.NullOr(Schema.String), attemptId: Schema.NullOr(Schema.String),
  promotion: Schema.NullOr(Schema.String), drag: Schema.Unknown,
  index: Schema.Number, line: Schema.String, completed: Schema.Number,
});

class Request extends Command.Service<Request>()("drill/Request", {
  args: { submission: Schema.Unknown }, success: Message,
}) {
  static readonly layer = this.toLayer(({ submission }) => Effect.promise(async () => {
    try {
      const base = `/api/players/${encodeURIComponent(credentials.player)}/drills`;
      const response = await fetch(base + (submission ? "/attempts" : "/next"), {
        method: submission ? "POST" : "GET",
        headers: { authorization: `Bearer ${credentials.token}`, "content-type": "application/json" },
        ...(submission ? { body: JSON.stringify(submission) } : {}),
      });
      if (!response.ok) throw new Error(response.status === 401 ? "Check your owner token." : "Request failed. Try again.");
      const result = await response.json();
      if (!submission) return Message.Received({ value: { queue: result } });
      if (result.status === "graded") return Message.Received({ value: { receipt: result } });
      const error = result.status === "illegal" ? "That move is illegal."
        : result.status === "expired" || result.status === "consumed" ? "This assignment ended. Open the next drill."
        : "The engine could not grade this attempt. Try again or choose another move.";
      return Message.Received({ value: { error } });
    } catch (error) {
      return Message.Received({ value: { error: error instanceof Error ? error.message : "Request failed." } });
    }
  }));
}

const fresh = { selected: null, square: null, move: null, attemptId: null, drag: null, promotion: null,
  error: "", index: 0, line: "candidateLine" };
const Def = Html.component({ name: "Drill", model: Model, message: Message });
const App = Def.make({
  init: ($) => $.set({ ...fresh, busy: true, queue: null, receipt: null, completed: 0 })
    .run(Request.make({ submission: null })),
  update: {
    Next: ($) => $.evolve({ ...fresh, busy: true, receipt: null, queue: null,
      completed: $.model.completed >= 5 ? 0 : $.model.completed }).run(Request.make({ submission: null })),
    Received: ($, { value }) => {
      const reply = value as Reply;
      if ("queue" in reply) return $.evolve({ queue: reply.queue, busy: false });
      if ("receipt" in reply) return $.evolve({ receipt: reply.receipt, busy: false, error: "", completed: $.model.completed + 1 });
      return $.evolve({ busy: false, error: reply.error });
    },
    Submit: ($) => {
      const assignment = ($.model.queue as Queue | null)?.assignment;
      if (!assignment || !$.model.move || !$.model.attemptId || $.model.busy || $.model.receipt) return $.model;
      const submission: Submission = { assignmentId: assignment.id, attemptId: $.model.attemptId,
        move: $.model.move, square: $.model.square };
      return $.evolve({ busy: true, error: "" }).run(Request.make({ submission }));
    },
    Promote: ($, { piece }) => $.model.promotion
      ? $.evolve({ move: $.model.promotion + piece, attemptId: crypto.randomUUID(), promotion: null })
      : $.model,
    Replay: ($, { index }) => $.evolve({ index }),
    Line: ($, { name }) => $.evolve({ line: name, index: 0 }),
    Changed: ($, { event }) => {
      const input = event as BoardEvent;
      const assignment = ($.model.queue as Queue | null)?.assignment;
      if (!assignment || $.model.busy || $.model.receipt) return $.model;
      if (assignment.kind === "missed-threat" && !$.model.square) {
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
      if (legal.length > 1) return $.evolve({ promotion: from! + to!, move: null, drag: null, selected: null });
      if (legal[0]) return $.evolve({ move: legal[0].lan, attemptId: crypto.randomUUID(), promotion: null, drag: null, selected: null });
      const own = to && board.get(to as Square)?.color === board.turn();
      return $.evolve({ drag: null, selected: input._tag === "Tap" && own ? to : null });
    },
  },
  view: (h, model) => {
    const queue = model.queue as Queue | null;
    const receipt = model.receipt as Receipt | null;
    const button = (label: string, message: typeof Message.Type) => h.button.on("click", () => message).children(label);
    const error = model.error ? h.p.attr("role", "alert").children(model.error) : null;
    if (!queue?.assignment) {
      const next = queue?.nextDueAt;
      return h.section.class("drill-card").children(
        h.h2.children(model.busy ? "Loading drills…" : queue ? "Done for today" : "Could not load drills"),
        next ? h.p.children(`Next review ${new Date(next).toLocaleString()}`) : null,
        error, model.busy ? null : button("Check again", Message.Next()),
      );
    }
    const { fen, kind } = queue.assignment;
    const root = new Chess(fen);
    const chosen = root.moves({ verbose: true }).find((move) => move.lan === model.move);
    const line = receipt?.[model.line as "candidateLine" | "bestLine" | "punishLine"] ?? [];
    const step = line[model.index - 1];
    const arrow = line[model.index];
    const tone = model.line === "punishLine" || (model.line === "candidateLine" && receipt?.movePassed === false)
      ? "bad" : "good";
    const targets = model.selected ? root.moves({ square: model.selected as Square, verbose: true }).map((move) => move.to) : [];
    const naming = kind === "missed-threat" && !model.square;
    return h.section.class("drill-layout").children(
      Board(h, {
        fen: step?.fen ?? fen, flipped: root.turn() === "b", selected: model.selected, targets,
        lastMove: step ?? chosen ?? null, slide: Boolean(step), hint: receipt?.threatenedSquare ?? model.square,
        arrows: receipt && arrow ? [{ ...arrow, tone }] : [],
        drag: model.drag as { from: string; dx: number; dy: number } | null,
        badge: receipt && model.index === 0 && chosen ? { square: chosen.to, kind: receipt.movePassed ? "good" : "mistake" } : null,
        input: model.busy || receipt ? null : {
          pointer: (event) => Message.Changed({ event }),
          key: (square) => Message.Changed({ event: { _tag: "Tap", square } }),
        },
      }),
      h.div.class("drill-card").children(
        h.p.class("drill-meta").children(`${queue.due} due · ${root.turn() === "b" ? "Black" : "White"} to move`),
        h.h2.children(receipt ? receipt.movePassed ? "Move passed" : "Try this position tomorrow"
          : naming ? "Name the threatened square" : kind === "thrown-win" ? "Keep the win"
          : kind === "missed-threat" ? "Play a defense" : "Find a better move"),
        model.square && !receipt ? h.p.children(`Marked ${model.square}`) : null,
        receipt?.squarePassed != null ? h.p.children(receipt.squarePassed ? "Threatened square correct"
          : `Threatened square: ${receipt.threatenedSquare}`) : null,
        receipt ? h.div.class("replay").children(
          h.div.class("drill-controls").children(
            button("Your line", Message.Line({ name: "candidateLine" })),
            button("Engine line", Message.Line({ name: "bestLine" })),
            receipt.punishLine.length ? button("Original punishment", Message.Line({ name: "punishLine" })) : null,
          ),
          h.div.class("drill-controls").children(button("Start", Message.Replay({ index: 0 })),
            ...line.map((move, index) => h.button.attr("aria-pressed", model.index === index + 1 ? "true" : "false")
              .on("click", () => Message.Replay({ index: index + 1 })).children(move.san))),
          h.p.class("drill-meta").children(`Review again ${new Date(receipt.dueAt).toLocaleString()}`),
          model.completed >= 5 ? h.p.children("Daily session complete.") : null,
          button(model.completed >= 5 ? "Keep practicing" : "Next drill", Message.Next()),
        ) : null,
        !receipt && model.promotion ? h.div.class("drill-controls").children(
          ...[["q", "Queen"], ["r", "Rook"], ["b", "Bishop"], ["n", "Knight"]].map(([piece, label]) =>
            button(label!, Message.Promote({ piece: piece! }))),
        ) : null,
        !receipt && chosen ? h.p.children(`Selected ${chosen.san}`) : null,
        !receipt && chosen ? h.button.attr("disabled", model.busy ? "" : undefined)
          .on("click", () => Message.Submit()).children(model.busy ? "Judging…" : "Submit move") : null,
        error,
        model.error && queue ? button("Open next drill", Message.Next()) : null,
      ),
    );
  },
}).pipe(Component.provide(Request.layer));

const login = document.querySelector<HTMLFormElement>("#login")!;
const mount = document.querySelector<HTMLElement>("#app")!;
const routes = {
  "/drills": { title: "Puzzles from your mistakes", action: "Open puzzles" },
  "/rematch": { title: "Play your nemesis", action: "Open rematch" },
  "/progress": { title: "Training progress", action: "Open progress" },
  "/nemesis": { title: "How your nemesis changed", action: "Open nemesis" },
  "/timeline": { title: "Game review", action: "Open game review" },
};
const path = location.pathname as keyof typeof routes;
const route = routes[path] ?? routes["/drills"];
document.querySelector(`.app-nav a[href="${routes[path] ? path : "/drills"}"]`)?.setAttribute("aria-current", "page");
document.title = `${route.title} · Chess Rivet`;
document.querySelector("h1")!.textContent = route.title;
login.querySelector("button")!.textContent = route.action;
const switchAccount = document.querySelector<HTMLButtonElement>("#switch-account")!;
switchAccount.addEventListener("click", () => location.reload());

async function openOwnerView(path: "/nemesis" | "/timeline") {
  mount.replaceChildren();
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.textContent = "Loading view…";
  mount.append(status);
  try {
    const response = await fetch(`/api/players/${encodeURIComponent(credentials.player)}/views${path}${path === "/timeline" ? location.search : ""}`, {
      headers: { authorization: `Bearer ${credentials.token}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(response.status === 401 ? "Check your owner token." : "Could not load the view.");
    const frame = document.createElement("iframe");
    frame.title = route.title;
    frame.className = "owner-frame";
    frame.setAttribute("sandbox", "");
    frame.srcdoc = await response.text();
    mount.replaceChildren(frame);
  } catch (error) {
    status.setAttribute("role", "alert");
    status.textContent = error instanceof Error ? error.message : "Could not load the view.";
    const retry = document.createElement("button");
    retry.className = "control";
    retry.textContent = "Try again";
    retry.addEventListener("click", () => { void openOwnerView(path); });
    mount.append(retry);
  }
}

login.addEventListener("submit", (event) => {
  event.preventDefault();
  const values = new FormData(login);
  credentials = { player: String(values.get("player")).trim().toLowerCase(), token: String(values.get("token")).trim() };
  if (!credentials.token) {
    const token = login.querySelector<HTMLInputElement>("[name=token]")!;
    token.value = "";
    token.reportValidity();
    return;
  }
  login.querySelector<HTMLInputElement>("[name=token]")!.value = "";
  login.hidden = true;
  switchAccount.hidden = false;
  mount.focus({ preventScroll: true });
  if (path === "/rematch") Layer.launch(BrowserHost.mount(rematchApp(credentials), {}, mount)).pipe(Effect.runFork);
  else if (path === "/progress") void openProgress(mount, credentials);
  else if (path === "/nemesis" || path === "/timeline") void openOwnerView(path);
  else Layer.launch(BrowserHost.mount(App, {}, mount)).pipe(Effect.runFork);
});

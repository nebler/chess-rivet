import { Command, Component, Subscription, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Chess, type Square } from "chess.js";
import { Effect, Queue, Schema, Stream } from "effect";
import type { MatchState, NemesisStyle } from "../../domain/types.ts";
import { Board, type BoardEvent } from "../Board.ts";
import { watchMatch } from "./events.ts";
import "./rematch.css";

type Credentials = { player: string; token: string };
type Operation = "start" | "move" | "resign" | "get" | "review" | "profile" | "open";
type Drag = { from: string; dx: number; dy: number };
type Optimistic = { fen: string; uci: string; san: string };
const Message = UiSchema.TaggedEnum({
  Start: { color: Schema.String }, Resign: {}, ConfirmResign: {}, Cancel: {},
  Board: { event: Schema.Unknown }, Promote: { piece: Schema.String },
  Reply: { operation: Schema.String, value: Schema.Unknown, error: Schema.String, revision: Schema.Number },
  Live: { value: Schema.Unknown, revision: Schema.Number },
  Disconnected: { revision: Schema.Number },
  Open: { path: Schema.String }, Close: {},
});

class Request extends Command.Service<Request>()("rematch/Request", {
  args: { operation: Schema.String, path: Schema.String, body: Schema.Unknown, delay: Schema.Boolean, revision: Schema.Number },
  success: Message,
}) {}

const Model = Schema.Struct({
  match: Schema.Unknown, optimistic: Schema.Unknown, drag: Schema.Unknown,
  busy: Schema.Boolean, error: Schema.String, syncError: Schema.String,
  selected: Schema.NullOr(Schema.String), promotion: Schema.NullOr(Schema.String),
  confirming: Schema.Boolean, reviewed: Schema.Boolean, weakness: Schema.String,
  document: Schema.String, opening: Schema.Boolean, reconcile: Schema.Boolean, revision: Schema.Number,
});
const clearInput = { selected: null, promotion: null, drag: null, confirming: false };
const initial = {
  ...clearInput, match: null, optimistic: null, busy: false, error: "", syncError: "",
  reviewed: false, weakness: "", document: "", opening: false, reconcile: false, revision: 0,
};
const request = (operation: Operation, path: string, body: unknown = null, delay = false, revision = 0) =>
  Request.make({ operation, path, body, delay, revision });
const matchPath = (match: MatchState) => `/matches/${encodeURIComponent(match.matchId)}`;
const query = (match: MatchState) => `?gameId=${encodeURIComponent(`rematch:${match.matchId}`)}`;
const refresh = (match: MatchState, revision: number) => match.status === "ongoing"
  ? request("get", matchPath(match), null, true, revision)
  : request("review", "/review" + query(match), null, true, revision);
const canPlay = (match: MatchState, model: typeof Model.Type) =>
  match.status === "ongoing" && !match.botThinking && !model.busy && !model.confirming && !model.reconcile
  && match.fen.split(" ")[1] === match.ownerColor[0];

function optimisticMove(match: MatchState, uci: string): Optimistic {
  const chess = new Chess(match.fen);
  const move = chess.move(uci);
  return { fen: chess.fen(), uci, san: move.san };
}

const weaknessLabels: Readonly<Record<string, string>> = {
  "missed-threat": "missed threats", "thrown-win": "trouble converting winning positions",
  "hung-material": "hanging pieces", "allowed-mate": "missed mating threats", "missed-mate": "missed mates",
};

function weaknessFromProfile(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const section = Array.from(doc.querySelectorAll("section"))
    .find((item) => item.querySelector("h2")?.textContent === "style.json");
  const json = section?.querySelector("pre")?.textContent;
  if (!json) return "";
  const style = JSON.parse(json) as NemesisStyle | null;
  const target = style?.targetPatterns?.[0];
  return target ? weaknessLabels[target.kind] ?? "" : "";
}

export function rematchApp(credentials: Credentials) {
  const base = `/api/players/${encodeURIComponent(credentials.player)}`;
  const layer = Request.toLayer(({ operation, path, body, delay, revision }) => Effect.promise(async (signal) => {
    try {
      const isView = operation === "profile" || operation === "open";
      const response = await fetch(base + path, {
        method: body === null ? "GET" : "POST",
        headers: { authorization: `Bearer ${credentials.token}`, "content-type": "application/json" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        ...(body === null ? {} : { body: JSON.stringify(body) }),
      });
      if (operation === "review" && response.status === 404) {
        return Message.Reply({ operation, revision, value: null, error: "" });
      }
      if (!response.ok) {
        const reply = isView ? null : await response.json().catch(() => null);
        throw new Error(response.status === 401 ? "Check your owner token."
          : reply?.error ?? "Request failed. Try again.");
      }
      const value = isView ? await response.text() : await response.json();
      return Message.Reply({ operation, revision, value: operation === "profile" ? weaknessFromProfile(value) : value, error: "" });
    } catch (error) {
      return Message.Reply({ operation, revision, value: null, error: error instanceof Error ? error.message : "Request failed." });
    }
  }).pipe(Effect.delay(delay ? "1 second" : "0 millis")));

  const subscribe = (match: MatchState, revision: number) => Subscription.make("match", [match.matchId, revision],
    () => Stream.callback<typeof Message.Type>((queue) => Effect.promise(async (signal) => {
      try {
        await watchMatch(base + matchPath(match) + "/events", credentials.token, signal, (value) => {
          Queue.offerUnsafe(queue, Message.Live({ value, revision }));
        });
      } catch {
        // A missing or interrupted stream switches this match to the HTTP snapshots.
      }
      if (!signal.aborted) Queue.offerUnsafe(queue, Message.Disconnected({ revision }));
    })));

  return Html.component({ name: "Rematch", model: Model, message: Message }).make({
    init: ($) => $.set(initial).run(request("profile", "/views/nemesis")),
    subscriptions: ({ model }) => {
      const match = model.match as MatchState | null;
      return match?.status === "ongoing" && !model.busy ? [subscribe(match, model.revision)] : [];
    },
    update: {
      Start: ($, { color }) => $.model.busy || ($.model.match as MatchState | null)?.status === "ongoing"
        ? $.model
        : $.evolve({ ...initial, busy: true, revision: $.model.revision + 1, weakness: $.model.weakness })
          .run(request("start", "/matches", { ownerColor: color })),
      Resign: ($) => $.evolve({ ...clearInput, confirming: true }),
      Cancel: ($) => $.evolve(clearInput),
      ConfirmResign: ($) => {
        const match = $.model.match as MatchState | null;
        return !match || match.status !== "ongoing" || $.model.busy || !$.model.confirming ? $.model
          : $.evolve({ ...clearInput, busy: true, revision: $.model.revision + 1, error: "" }).run(request("resign", matchPath(match) + "/resign", {}));
      },
      Board: ($, { event }) => {
        const match = $.model.match as MatchState | null;
        if (!match || !canPlay(match, $.model) || $.model.promotion) return $.model;
        const input = event as BoardEvent;
        if (input._tag === "Lift") return $.evolve({ drag: { from: input.from, dx: 0, dy: 0 } });
        if (input._tag === "Drag") {
          const drag = $.model.drag as Drag | null;
          return drag ? $.evolve({ drag: { ...drag, dx: input.dx, dy: input.dy } }) : $.model;
        }
        const from = input._tag === "Drop" ? input.from : $.model.selected;
        const to = input._tag === "Drop" ? input.to : input.square;
        const chess = new Chess(match.fen);
        const legal = from && to ? chess.moves({ square: from as Square, verbose: true }).filter((move) => move.to === to) : [];
        if (legal.length > 1) return $.evolve({ ...clearInput, promotion: from! + to! });
        const move = legal[0];
        if (move) return $.evolve({ ...clearInput, busy: true, revision: $.model.revision + 1, error: "", optimistic: optimisticMove(match, move.lan) })
          .run(request("move", matchPath(match) + "/moves", {
            ply: match.history.length, uci: move.lan, clientMoveId: crypto.randomUUID(),
          }));
        const own = to && chess.get(to as Square)?.color === chess.turn();
        return $.evolve({ drag: null, selected: input._tag === "Tap" && own ? to : null });
      },
      Promote: ($, { piece }) => {
        const match = $.model.match as MatchState | null;
        if (!match || !$.model.promotion || !canPlay(match, $.model)) return $.model;
        const uci = $.model.promotion + piece;
        return $.evolve({ ...clearInput, busy: true, revision: $.model.revision + 1, error: "", optimistic: optimisticMove(match, uci) })
          .run(request("move", matchPath(match) + "/moves", {
            ply: match.history.length, uci, clientMoveId: crypto.randomUUID(),
          }));
      },
      Live: ($, { value, revision }) => {
        const current = $.model.match as MatchState | null;
        const match = value as MatchState;
        if ($.model.busy || revision !== $.model.revision || current?.status !== "ongoing" ||
          match.matchId !== current.matchId || match.history.length < current.history.length) return $.model;
        const next = $.evolve({ ...(match.fen !== current.fen || match.status !== current.status ? clearInput : {}),
          match, syncError: "", reconcile: false });
        return match.status === "ongoing" ? next : next.run(refresh(match, revision));
      },
      Disconnected: ($, { revision }) => {
        const match = $.model.match as MatchState | null;
        return match?.status === "ongoing" && !$.model.busy && revision === $.model.revision
          ? $.evolve({}).run(refresh(match, revision)) : $.model;
      },
      Open: ($, { path }) => $.evolve({ opening: true, error: "" }).run(request("open", path)),
      Close: ($) => $.evolve({ document: "" }),
      Reply: ($, { operation, value, error, revision }) => {
        const current = $.model.match as MatchState | null;
        if (operation === "profile") return error ? $.model : $.evolve({ weakness: value as string });
        if (operation === "open") return $.evolve({ opening: false, document: value as string ?? "", error });
        // A poll belongs to the match that scheduled it. Mutations start a new poll chain when they settle.
        if (operation === "get" || operation === "review") {
          const reply = value as { matchId?: string; review?: { phase?: string } } | null;
          if (!current || $.model.busy || revision !== $.model.revision) return $.model;
          if (operation === "review") {
            if (current.status === "ongoing" || $.model.reviewed) return $.model;
            return reply?.review?.phase === "completed" ? $.evolve({ reviewed: true })
              : $.evolve({}).run(refresh(current, $.model.revision));
          }
          if (current.status !== "ongoing" || (reply && reply.matchId !== current.matchId)) return $.model;
          if (error) return $.evolve({ syncError: "Connection interrupted. Retrying…" }).run(refresh(current, $.model.revision));
          const match = value as MatchState;
          if (match.history.length < current.history.length) return $.model;
          return $.evolve({ ...(match.fen !== current.fen || match.status !== current.status ? clearInput : {}),
            match, syncError: "", reconcile: false }).run(refresh(match, $.model.revision));
        }
        if (error) {
          return $.evolve({ busy: false, optimistic: null, error, reconcile: Boolean(current) });
        }
        const match = value as MatchState;
        const next = $.evolve({ match, optimistic: null, busy: false, error: "", syncError: "", reconcile: false });
        return match.status === "ongoing" ? next : next.run(refresh(match, $.model.revision));
      },
    },
    view: (h, model) => {
      const match = model.match as MatchState | null;
      const optimistic = model.optimistic as Optimistic | null;
      const button = (label: string, message: typeof Message.Type, disabled = false) =>
        h.button.attr("disabled", disabled ? "" : undefined).on("click", () => message).children(label);
      const viewLink = (path: string, label: string) => h.a.attr("href", base + path)
        .on("click", () => Message.Open({ path }), { preventDefault: true }).children(label);
      const error = model.error ? h.p.attr("role", "alert").children(model.error) : null;
      const history = match?.history ?? [];
      const last = optimistic ?? history.at(-1);
      const chess = new Chess(optimistic?.fen ?? match?.fen);
      const playable = match !== null && canPlay(match, model) && !model.promotion;
      const finished = match !== null && match.status !== "ongoing";
      const reason = match?.status === "resigned" ? "Resigned" : match?.status === "checkmate" ? "Checkmate"
        : match?.status === "stalemate" ? "Stalemate" : "Draw";
      const won = match?.result === (match?.ownerColor === "white" ? "1-0" : "0-1");
      const result = match?.result === "1/2-1/2" ? "Draw" : won ? "You won" : "Nemesis won";
      const choices = h.div.class("drill-controls").children(
        button("White", Message.Start({ color: "white" }), model.busy),
        button("Black", Message.Start({ color: "black" }), model.busy),
        button("Random", Message.Start({ color: "random" }), model.busy),
      );
      return h.div.class("rematch").children(
        h.p.class("rematch-intro").children(model.weakness
          ? `Your nemesis uses your games to target ${model.weakness}.`
          : "Your nemesis uses your games to target your weaknesses."),
        h.div.class("drill-layout").children(
          Board(h, {
            fen: chess.fen(), flipped: match?.ownerColor === "black", selected: model.selected,
            targets: model.selected ? chess.moves({ square: model.selected as Square, verbose: true }).map((move) => move.to) : [],
            lastMove: last ? { from: last.uci.slice(0, 2), to: last.uci.slice(2, 4) } : null,
            arrows: [], badge: null, slide: !optimistic && history.at(-1)?.by === "bot",
            drag: model.drag as Drag | null,
            input: playable ? {
              pointer: (event) => Message.Board({ event }),
              key: (square) => Message.Board({ event: { _tag: "Tap", square } }),
            } : null,
          }),
          h.section.class("drill-card rematch-score").children(
            match ? h.p.class("drill-meta").children(`You play ${match.ownerColor}`) : null,
            h.h2.attr("aria-live", "polite").children(!match ? model.busy ? "Starting match…" : "Choose your side"
              : finished ? result : optimistic ? "Sending move…" : model.reconcile || model.syncError ? "Syncing game…"
              : match.botThinking || chess.turn() !== match.ownerColor[0] ? "Nemesis is thinking…" : "Your move"),
            !match ? choices : null,
            finished ? h.p.children(`${reason} · ${match.result ?? ""}`) : null,
            match ? h.div.class("rematch-moves").children(
              h.h3.children("Moves"),
              history.length || optimistic ? h.ol.children(...Array.from(
                { length: Math.ceil((history.length + Number(!!optimistic)) / 2) },
                (_, index) => h.li.children(
                  h.span.class("drill-meta").children(`${index + 1}.`),
                  h.span.children(history[index * 2]?.san ?? optimistic?.san ?? ""),
                  h.span.children(history[index * 2 + 1]?.san ?? (index * 2 + 1 === history.length ? optimistic?.san ?? "" : "")),
                ),
              )) : h.p.class("drill-meta").children("No moves yet"),
            ) : null,
            model.promotion ? h.div.children(
              h.h3.children("Promote pawn"),
              h.div.class("drill-controls").children(
                ...Object.entries({ q: "Queen", r: "Rook", b: "Bishop", n: "Knight" })
                  .map(([piece, label]) => button(label, Message.Promote({ piece }))),
                button("Cancel", Message.Cancel()),
              ),
            ) : null,
            model.confirming ? h.div.class("drill-controls").children(
              button("Confirm resignation", Message.ConfirmResign()), button("Cancel", Message.Cancel()),
            ) : match?.status === "ongoing" ? button("Resign", Message.Resign(), model.busy || model.reconcile) : null,
            finished ? model.reviewed ? viewLink("/views/timeline" + query(match), "Review this game")
              : h.p.class("drill-meta").children("Waiting for game review…") : null,
            finished ? h.div.children(h.h3.children("Play again"), choices) : null,
            h.p.children(viewLink("/views/nemesis", "Nemesis profile")),
            model.opening ? h.p.attr("role", "status").children("Opening view…") : null,
            model.syncError ? h.p.attr("role", "status").children(model.syncError) : null,
            error,
          ),
        ),
        model.document ? h.section.class("drill-card rematch-document").children(
          button("Close view", Message.Close()),
          h.iframe.attr("title", "Match details").attr("sandbox", "").attr("srcdoc", model.document).children(),
        ) : null,
      );
    },
  }).pipe(Component.provide(layer));
}

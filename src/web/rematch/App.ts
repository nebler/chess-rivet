import { Command, Component, Mount, Subscription, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Chess, type Square } from "chess.js";
import { Effect, Queue, Schema, Stream } from "effect";
import type { MatchState, NemesisStyle } from "../../domain/types.ts";
import { Board, type BoardEvent } from "../Board.ts";
import { watchMatch } from "./events.ts";
import "./rematch.css";

type Credentials = { player: string; token: string };
type Operation = "start" | "restore" | "move" | "resign" | "get" | "review" | "profile" | "open";
type Drag = { from: string; dx: number; dy: number };
type Optimistic = { fen: string; uci: string; san: string };
const Message = UiSchema.TaggedEnum({
  Start: { color: Schema.String }, Resign: {}, ConfirmResign: {}, Cancel: {},
  Board: { event: Schema.Unknown }, Promote: { piece: Schema.String },
  Reply: { operation: Schema.String, value: Schema.Unknown, error: Schema.String, revision: Schema.Number },
  Live: { value: Schema.Unknown, revision: Schema.Number },
  Disconnected: { revision: Schema.Number }, RetryReview: {}, RetryRestore: {},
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
  confirming: Schema.Boolean, reviewed: Schema.Boolean, reviewChecks: Schema.Number, weakness: Schema.String,
  polling: Schema.Boolean, restoreId: Schema.NullOr(Schema.String),
  document: Schema.String, opening: Schema.Boolean, reconcile: Schema.Boolean, revision: Schema.Number,
});
const clearInput = { selected: null, promotion: null, drag: null, confirming: false };
const initial = {
  ...clearInput, match: null, optimistic: null, busy: false, error: "", syncError: "",
  reviewed: false, reviewChecks: 0, polling: false, restoreId: null, weakness: "", document: "", opening: false, reconcile: false, revision: 0,
};
const request = (operation: Operation, path: string, body: unknown = null, delay = false, revision = 0) =>
  Request.make({ operation, path, body, delay, revision });
const matchPath = (match: MatchState) => `/matches/${encodeURIComponent(match.matchId)}`;
const query = (match: MatchState) => `?gameId=${encodeURIComponent(`rematch:${match.matchId}`)}`;
const refresh = (match: MatchState, revision: number) => match.status === "ongoing"
  ? request("get", matchPath(match), null, true, revision)
  : request("review", "/review" + query(match), null, true, revision);
const canPlay = (match: MatchState, model: typeof Model.Type) =>
  match.status === "ongoing" && !match.botThinking && !model.busy && !model.confirming && !model.reconcile && !model.syncError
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
  const focus = doc.querySelector("[data-nemesis-focus]")?.textContent?.trim();
  if (focus) return focus;
  const section = Array.from(doc.querySelectorAll("section"))
    .find((item) => item.querySelector("h2")?.textContent === "style.json");
  const json = section?.querySelector("pre")?.textContent;
  if (!json) return "";
  const style = JSON.parse(json) as NemesisStyle | null;
  const target = style?.targetPatterns?.[0];
  return target ? weaknessLabels[target.kind] ?? "" : "";
}

const OpenDialog = Mount.make("RematchDialog", {}, (node: HTMLDialogElement) =>
  Effect.sync(() => {
    node.showModal();
    return Component.noop;
  }));

const FollowMoves = Mount.make("FollowMoves", { args: { count: Schema.Number } }, (node: HTMLElement, _, changes) =>
  changes.pipe(Stream.runForEach(() => Effect.sync(() => { node.scrollTop = node.scrollHeight; })), Effect.as(Component.noop)));

const reviewLimit = 45;
const promotions = { q: "Queen", r: "Rook", b: "Bishop", n: "Knight" } as const;

export function rematchApp(credentials: Credentials) {
  const base = `/api/players/${encodeURIComponent(credentials.player)}`;
  const savedMatchKey = `chess-rivet:rematch:${credentials.player}`;
  const restoreId = sessionStorage.getItem(savedMatchKey);
  const restore = (id: string) => request("restore", `/matches/${encodeURIComponent(id)}`);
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
      if (operation === "restore" && response.status === 404) {
        sessionStorage.removeItem(savedMatchKey);
        return Message.Reply({ operation, revision, value: null, error: "" });
      }
      if (!response.ok) {
        const reply = isView ? null : await response.json().catch(() => null);
        throw new Error(response.status === 401 ? "Check your owner token."
          : reply?.error ?? "Request failed. Try again.");
      }
      const value = isView ? await response.text() : await response.json();
      if (operation === "start") sessionStorage.setItem(savedMatchKey, (value as MatchState).matchId);
      return Message.Reply({ operation, revision, value: operation === "profile" ? weaknessFromProfile(value) : value, error: "" });
    } catch (error) {
      return Message.Reply({ operation, revision, value: null, error: error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError")
        ? "Could not reach the server. Try again." : error instanceof Error ? error.message : "Request failed." });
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
    init: ($) => {
      const state = $.set({ ...initial, restoreId, busy: Boolean(restoreId) }).run(request("profile", "/views/nemesis"));
      return restoreId ? state.run(restore(restoreId)) : state;
    },
    subscriptions: ({ model }) => {
      const match = model.match as MatchState | null;
      return match?.status === "ongoing" && !model.busy && !model.polling ? [subscribe(match, model.revision)] : [];
    },
    update: {
      Start: ($, { color }) => $.model.busy || $.model.restoreId || ($.model.match as MatchState | null)?.status === "ongoing"
        ? $.model
        : $.evolve({ ...initial, busy: true, revision: $.model.revision + 1, weakness: $.model.weakness })
          .run(request("start", "/matches", { ownerColor: color })),
      Resign: ($) => $.evolve({ ...clearInput, confirming: true }),
      Cancel: ($) => $.evolve(clearInput),
      ConfirmResign: ($) => {
        const match = $.model.match as MatchState | null;
        return !match || match.status !== "ongoing" || $.model.busy || !$.model.confirming ? $.model
          : $.evolve({ ...clearInput, busy: true, polling: false, revision: $.model.revision + 1, error: "" }).run(request("resign", matchPath(match) + "/resign", {}));
      },
      Board: ($, { event }) => {
        const match = $.model.match as MatchState | null;
        if (!match || !canPlay(match, $.model) || $.model.promotion) return $.model;
        const input = event as BoardEvent;
        if (input._tag === "Lift") return $.evolve({ selected: input.from, drag: { from: input.from, dx: 0, dy: 0 } });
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
        if (move) return $.evolve({ ...clearInput, busy: true, polling: false, revision: $.model.revision + 1, error: "", optimistic: optimisticMove(match, move.lan) })
          .run(request("move", matchPath(match) + "/moves", {
            ply: match.history.length, uci: move.lan, clientMoveId: crypto.randomUUID(),
          }));
        const own = to && chess.get(to as Square)?.color === chess.turn();
        return $.evolve({ drag: null, selected: input._tag === "Tap" && own ? to : null });
      },
      Promote: ($, { piece }) => {
        const match = $.model.match as MatchState | null;
        if (!match || !$.model.promotion || !Object.hasOwn(promotions, piece) || !canPlay(match, $.model)) return $.model;
        const uci = $.model.promotion + piece;
        return $.evolve({ ...clearInput, busy: true, polling: false, revision: $.model.revision + 1, error: "", optimistic: optimisticMove(match, uci) })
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
        return match.status !== "ongoing" && match.history.length ? next.run(refresh(match, revision)) : next;
      },
      Disconnected: ($, { revision }) => {
        const match = $.model.match as MatchState | null;
        return match?.status === "ongoing" && !$.model.busy && revision === $.model.revision
          ? $.evolve({ polling: true }).run(refresh(match, revision)) : $.model;
      },
      RetryReview: ($) => {
        const match = $.model.match as MatchState | null;
        return match && match.status !== "ongoing" && $.model.reviewChecks >= reviewLimit
          ? $.evolve({ reviewChecks: 0 }).run(refresh(match, $.model.revision)) : $.model;
      },
      RetryRestore: ($) => $.model.restoreId && !$.model.busy
        ? $.evolve({ busy: true, error: "" }).run(restore($.model.restoreId)) : $.model,
      Open: ($, { path }) => $.model.opening ? $.model
        : $.evolve({ opening: true, error: "", document: "" }).run(request("open", path)),
      Close: ($) => $.evolve({ document: "" }),
      Reply: ($, { operation, value, error, revision }) => {
        const current = $.model.match as MatchState | null;
        if (operation === "profile") return error ? $.model : $.evolve({ weakness: value as string });
        if (operation === "open") return $.evolve({ opening: false, document: value as string ?? "", error });
        if (operation === "restore") {
          if (error || !value) return $.evolve({ busy: false, restoreId: error ? $.model.restoreId : null, error });
        }
        // A poll belongs to the match that scheduled it. Mutations start a new poll chain when they settle.
        if (operation === "get" || operation === "review") {
          const reply = value as { matchId?: string; review?: { phase?: string } } | null;
          if (!current || $.model.busy || revision !== $.model.revision) return $.model;
          if (operation === "review") {
            if (current.status === "ongoing" || $.model.reviewed) return $.model;
            if (reply?.review?.phase === "completed") return $.evolve({ reviewed: true });
            const reviewChecks = $.model.reviewChecks + 1;
            return reviewChecks >= reviewLimit ? $.evolve({ reviewChecks })
              : $.evolve({ reviewChecks }).run(refresh(current, revision));
          }
          if (current.status !== "ongoing" || (reply && reply.matchId !== current.matchId)) return $.model;
          if (error) return $.evolve({ syncError: "Connection interrupted. Retrying…" }).run(refresh(current, $.model.revision));
          const match = value as MatchState;
          if (match.history.length < current.history.length) return $.evolve({}).run(refresh(current, revision));
          const next = $.evolve({ ...(match.fen !== current.fen || match.status !== current.status ? clearInput : {}),
            match, syncError: "", reconcile: false });
          return match.status === "ongoing" || match.history.length ? next.run(refresh(match, revision)) : next;
        }
        if (error) {
          const next = $.evolve({ busy: false, optimistic: null, error, reconcile: Boolean(current), polling: Boolean(current) });
          return current ? next.run(request("get", matchPath(current), null, false, $.model.revision)) : next;
        }
        const match = value as MatchState;
        const next = $.evolve({ match, optimistic: null, busy: false, error: "", syncError: "", reconcile: false, restoreId: null });
        return match.status !== "ongoing" && match.history.length ? next.run(refresh(match, $.model.revision)) : next;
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
      const reason = match?.status === "resigned" ? "You resigned" : match?.status === "checkmate" ? "Checkmate"
        : match?.status === "stalemate" ? "Stalemate"
        : chess.isInsufficientMaterial() ? "Insufficient material"
        : chess.isDrawByFiftyMoves() ? "Fifty-move rule" : "Drawn position";
      const won = match?.result === (match?.ownerColor === "white" ? "1-0" : "0-1");
      const result = match?.result === "1/2-1/2" ? "Draw" : won ? "You won" : "Nemesis won";
      const plies = [...history.map((move) => move.san), ...(optimistic ? [optimistic.san] : [])];
      const firstPly = (chess.moveNumber() - 1) * 2 + Number(chess.turn() === "b") - plies.length;
      const firstMove = Math.floor(firstPly / 2);
      const lead = firstPly % 2;
      const choices = h.div.class("drill-controls").children(
        button("White", Message.Start({ color: "white" }), model.busy),
        button("Black", Message.Start({ color: "black" }), model.busy),
        button("Random", Message.Start({ color: "random" }), model.busy),
      );
      return h.div.class("rematch").children(
        h.p.class("rematch-intro").children(model.weakness
          ? `Your nemesis’s current focus is ${model.weakness}.`
          : "Play a practice game against the nemesis that learns from your reviews."),
        h.div.class("drill-layout").children(
          h.section.class("drill-card rematch-score").children(
            h.div.class("match-status").children(
              match ? h.p.class("drill-meta").children(`You play ${match.ownerColor}`) : null,
              h.h2.attr("role", "status").children(!match
                ? model.restoreId ? model.busy ? "Restoring match…" : "Could not restore match"
                  : model.busy ? "Starting match…" : "Choose your side"
                : finished ? result : optimistic ? "Sending move…" : model.reconcile || model.syncError ? "Syncing game…"
                : model.busy ? "Resigning…" : match.botThinking || chess.turn() !== match.ownerColor[0] ? "Nemesis is thinking…"
                : chess.inCheck() ? "Your move · Check" : "Your move"),
              finished ? h.p.class("match-result").children(reason, h.strong.children(match.result === "1/2-1/2" ? "½–½" : (match.result ?? "").replace("-", "–"))) : null,
            ),
            !match && !model.restoreId ? choices : null,
            finished ? h.div.class("rematch-replay").children(h.h3.children("Play again"), choices) : null,
            error,
            model.restoreId && !model.busy ? button("Retry restore", Message.RetryRestore()) : null,
            model.syncError ? h.p.attr("role", "status").children(model.syncError) : null,
          ),
          Board(h, {
            fen: chess.fen(), flipped: match?.ownerColor === "black", selected: model.selected,
            targets: model.selected ? chess.moves({ square: model.selected as Square, verbose: true }).map((move) => move.to) : [],
            lastMove: last ? { from: last.uci.slice(0, 2), to: last.uci.slice(2, 4) } : null,
            arrows: [], badge: null, slide: !optimistic && history.at(-1)?.by === "bot",
            drag: model.drag as Drag | null,
            readOnly: !playable,
            input: match ? {
              pointer: (event) => Message.Board({ event }),
              key: (square) => Message.Board({ event: { _tag: "Tap", square } }),
            } : null,
          }),
          h.div.class("drill-card rematch-details").children(
            match ? h.div.class("rematch-moves").children(
              h.h3.attr("id", "move-list-heading").children("Moves"),
              plies.length ? h.ol.attr("aria-labelledby", "move-list-heading").attr("tabindex", "0")
                .onMount(FollowMoves({ count: plies.length }))
                .children(...Array.from(
                  { length: Math.ceil((plies.length + lead) / 2) },
                  (_, index) => h.li.key(String(index)).children(
                    h.span.class("drill-meta").children(`${firstMove + index + 1}.`),
                    h.span.children(plies[index * 2 - lead] ?? ""),
                    h.span.children(plies[index * 2 + 1 - lead] ?? ""),
                  ),
                )) : h.p.class("drill-meta").children("No moves yet"),
            ) : null,
            model.promotion ? h.dialog.class("promotion-dialog drill-card")
              .attr("aria-labelledby", "promotion-title")
              .on("cancel", () => Message.Cancel(), { preventDefault: true })
              .onMount(OpenDialog()).children(
                h.h3.attr("id", "promotion-title").children("Promote pawn"),
                h.div.class("promotion-options").children(
                  ...Object.entries(promotions).map(([piece, label]) => h.button.attr("type", "button")
                    .on("click", () => Message.Promote({ piece })).children(
                      h.img.attr("alt", "").attr("src", `/drills/pieces/${match?.ownerColor[0]}${piece.toUpperCase()}.svg`),
                      label,
                    )),
                ),
                button("Cancel", Message.Cancel()),
              ) : null,
            model.confirming ? h.div.class("drill-controls").children(
              button("Confirm resignation", Message.ConfirmResign()), button("Cancel", Message.Cancel()),
            ) : match?.status === "ongoing" ? button("Resign", Message.Resign(), model.busy || model.reconcile) : null,
            finished && history.length > 0 ? model.reviewed ? viewLink("/views/timeline" + query(match), "Review this game")
              : model.reviewChecks >= reviewLimit ? h.div.children(
                h.p.class("drill-meta").children("This review is taking longer than usual."),
                button("Check for review", Message.RetryReview()),
              ) : h.p.class("drill-meta").children("Waiting for game review…") : null,
            h.p.children(viewLink("/views/nemesis", "Nemesis profile")),
            match?.nemesisCommit ? h.p.class("drill-meta").children("Opponent profile ", h.code
              .attr("title", match.nemesisCommit).children(match.nemesisCommit.slice(0, 8))) : null,
            model.opening ? h.p.attr("role", "status").children("Opening view…") : null,
          ),
        ),
        model.document ? h.dialog.class("drill-card rematch-document")
          .attr("aria-label", "Match details")
          .on("cancel", () => Message.Close(), { preventDefault: true })
          .onMount(OpenDialog()).children(
            button("Close view", Message.Close()),
            h.iframe.class("owner-frame").attr("title", "Match details").attr("sandbox", "").attr("srcdoc", model.document).children(),
          ) : null,
      );
    },
  }).pipe(Component.provide(layer));
}

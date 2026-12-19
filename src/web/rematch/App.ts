import { vocab } from "../vocab.ts";
import { legalTargets } from "../boardTargets.ts";
import { Command, Component, Mount, Subscription, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Chess, type Square } from "chess.js";
import { Effect, Queue, Schema, Stream, SubscriptionRef } from "effect";
import type { ProfilePreview } from "../nemesis.ts";
import type { MatchState } from "../../domain/types.ts";
import { moveSound } from "../boardTools.ts";
import { Board, type BoardEvent } from "../Board.ts";
import { matchCopy } from "./planCopy.ts";
import { plainPlan, planHit } from "./plan.ts";
import { watchMatch } from "./events.ts";
import { planSymbol } from "../symbols.ts";
import { SymbolMount } from "../symbolMount.ts";
import { withTheme } from "../theme.ts";
import "../motion.css";
import "./rematch.css";

type Credentials = { player: string; token: string };
type Operation = "start" | "restore" | "move" | "resign" | "get" | "review" | "open";
type Drag = { from: string };
/** A move shown before the server confirms it. `slide` is off for a piece the user dropped in place. */
type Optimistic = { fen: string; uci: string; san: string; slide: boolean };
const Example = Schema.NullOr(Schema.Struct({
  fen: Schema.String, flipped: Schema.Boolean, move: Schema.String, href: Schema.String,
  caption: Schema.String, arrow: Schema.String,
}));
const Message = UiSchema.TaggedEnum({
  Start: { color: Schema.String }, Resign: {}, ConfirmResign: {}, Cancel: {},
  Board: { event: Schema.Unknown }, Promote: { piece: Schema.String },
  Reply: { operation: Schema.String, value: Schema.Unknown, error: Schema.String, revision: Schema.Number },
  Profile: { weakness: Schema.String, symbol: Schema.String, counter: Schema.String, example: Example, ready: Schema.Boolean },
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
  confirming: Schema.Boolean, reviewed: Schema.Boolean, reviewChecks: Schema.Number, weakness: Schema.String, focusSymbol: Schema.String,
  counter: Schema.String, example: Example, planReady: Schema.Boolean,
  polling: Schema.Boolean, restoreId: Schema.NullOr(Schema.String),
  document: Schema.String, opening: Schema.Boolean, reconcile: Schema.Boolean, revision: Schema.Number,
});
const clearInput = { selected: null, promotion: null, drag: null, confirming: false };
const initial = {
  ...clearInput, match: null, optimistic: null, busy: false, error: "", syncError: "",
  counter: "", example: null, planReady: false,
  reviewed: false, reviewChecks: 0, polling: false, restoreId: null, weakness: "", focusSymbol: "mistake", document: "", opening: false, reconcile: false, revision: 0,
};
const request = (operation: Operation, path: string, body: unknown = null, delay = false, revision = 0) =>
  Request.make({ operation, path, body, delay, revision });
const matchPath = (match: MatchState) => `/matches/${encodeURIComponent(match.matchId)}`;
const query = (match: MatchState) => `?gameId=${encodeURIComponent(`rematch:${match.matchId}`)}`;
// Finish following the actor before asking the bank for the review.
const following = (match: MatchState) => match.status === "ongoing" ||
  match.importStatus?.state === "pending" || match.importStatus?.state === "retrying";
const readyForReview = (match: MatchState) => !match.study && !following(match) &&
  match.importStatus?.state !== "failed" && match.history.length > 0;
const refresh = (match: MatchState, revision: number) => following(match)
  ? request("get", matchPath(match), null, true, revision)
  : request("review", "/review" + query(match), null, true, revision);
// A reconnect snapshot can race with a newer retry on the same board.
function olderSnapshot(match: MatchState, current: MatchState) {
  if (current.status !== "ongoing") {
    if (match.status === "ongoing") return true;
    if (current.importStatus?.state === "retrying") {
      if (match.importStatus?.state === "pending") return true;
      if (match.importStatus?.state === "retrying") return match.importStatus.failures < current.importStatus.failures;
    }
  }
  return match.history.length < current.history.length ||
    (match.status === "ongoing" && match.history.length === current.history.length &&
      (match.botRetry?.failures ?? 0) < (current.botRetry?.failures ?? 0));
}

const canPlay = (match: MatchState, model: typeof Model.Type) =>
  match.status === "ongoing" && !match.botThinking && !model.busy && !model.confirming && !model.reconcile && !model.syncError
  && match.fen.split(" ")[1] === match.ownerColor[0];

function optimisticMove(match: MatchState, uci: string, slide: boolean): Optimistic {
  const chess = new Chess(match.fen);
  const move = chess.move(uci);
  return { fen: chess.fen(), uci, san: move.san, slide };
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

export function rematchApp(credentials: Credentials, preview: SubscriptionRef.SubscriptionRef<ProfilePreview>,
  study?: { matchId: string; update: (match: MatchState) => void }) {
  const base = `/api/players/${encodeURIComponent(credentials.player)}`;
  const savedMatchKey = `chess-rivet:rematch:${credentials.player}`;
  const restoreId = study?.matchId ?? sessionStorage.getItem(savedMatchKey);
  const restore = (id: string) => request("restore", `/matches/${encodeURIComponent(id)}`);
  const layer = Request.toLayer(({ operation, path, body, delay, revision }) => Effect.promise(async (signal) => {
    try {
      const isView = operation === "open";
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
        if (!study) sessionStorage.removeItem(savedMatchKey);
        return Message.Reply({ operation, revision, value: null, error: "" });
      }
      if (!response.ok) {
        const reply = isView ? null : await response.json().catch(() => null);
        throw new Error(response.status === 401 ? "Check your owner token."
          : reply?.error ?? "Request failed. Try again.");
      }
      const value = isView ? await response.text() : await response.json();
      if (study && !isView && value?.study) study.update(value);
      if (operation === "start") sessionStorage.setItem(savedMatchKey, (value as MatchState).matchId);
      return Message.Reply({ operation, revision, value, error: "" });
    } catch (error) {
      return Message.Reply({ operation, revision, value: null, error: error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError")
        ? "Could not reach the server. Try again." : error instanceof Error ? error.message : "Request failed." });
    }
  }).pipe(Effect.delay(delay ? "1 second" : "0 millis")));

  const subscribe = (match: MatchState, revision: number) => Subscription.make("match", [match.matchId, revision],
    () => Stream.callback<typeof Message.Type>((queue) => Effect.promise(async (signal) => {
      try {
        await watchMatch(base + matchPath(match) + "/events", credentials.token, signal, (value) => {
          study?.update(value);
          Queue.offerUnsafe(queue, Message.Live({ value, revision }));
        });
      } catch {
        // A missing or interrupted stream switches this match to the HTTP snapshots.
      }
      if (!signal.aborted) Queue.offerUnsafe(queue, Message.Disconnected({ revision }));
    })));

  const previewUpdates = Subscription.make("profile", [], () =>
    SubscriptionRef.changes(preview).pipe(Stream.map(value => Message.Profile({
      ...value, counter: value.counter ?? "", example: value.example ?? null, ready: value.ready ?? false,
    }))));
  let lastEvidence: { key: string; hit: ReturnType<typeof planHit> } | undefined;
  const soundReply = (match: MatchState, previous: MatchState | null) => {
    const reply = match.history.at(-1);
    if (reply?.by === "bot" && (!previous || previous.matchId !== match.matchId || previous.history.length < match.history.length)) moveSound(reply.san);
  };
  return Html.component({ name: "Rematch", model: Model, message: Message }).make({
    init: ($) => {
      const state = $.set({ ...initial, restoreId, busy: Boolean(restoreId) });
      return restoreId ? state.run(restore(restoreId)) : state;
    },
    subscriptions: ({ model }) => {
      const match = model.match as MatchState | null;
      if (!match) return study ? [] : [previewUpdates];
      return following(match) && !model.busy && !model.polling ? [subscribe(match, model.revision)] : [];
    },
    update: {
      Profile: ($, { weakness, symbol, counter, example, ready }) => $.model.match ? $.model
        : $.evolve({ weakness, focusSymbol: symbol, counter, example, planReady: ready }),
      Start: ($, { color }) => $.model.busy || $.model.restoreId || ($.model.match as MatchState | null)?.status === "ongoing"
        ? $.model
        : $.evolve({ ...initial, busy: true, revision: $.model.revision + 1, weakness: $.model.weakness,
          focusSymbol: $.model.focusSymbol, counter: $.model.counter, example: $.model.example, planReady: $.model.planReady })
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
        if (input._tag === "Deselect") return $.evolve({ selected: null, drag: null });
        if (input._tag === "Lift") return $.evolve({ selected: input.from, drag: { from: input.from } });
        const from = input._tag === "Drop" ? input.from : $.model.selected;
        const to = input._tag === "Drop" ? input.to : input.square;
        const chess = new Chess(match.fen);
        const legal = from && to ? chess.moves({ square: from as Square, verbose: true }).filter((move) => move.to === to) : [];
        if (legal.length > 1) return $.evolve({ ...clearInput, promotion: from! + to! });
        const move = legal[0];
        if (move) moveSound(move.san);
        if (move) return $.evolve({ ...clearInput, busy: true, polling: false, revision: $.model.revision + 1, error: "", optimistic: optimisticMove(match, move.lan, input._tag !== "Drop") })
          .run(request("move", matchPath(match) + "/moves", {
            ply: match.history.length, uci: move.lan, clientMoveId: crypto.randomUUID(),
          }));
        const own = to && chess.get(to as Square)?.color === chess.turn();
        return $.evolve({ drag: null, selected: input._tag === "Tap" && own && from !== to ? to : null });
      },
      Promote: ($, { piece }) => {
        const match = $.model.match as MatchState | null;
        if (!match || !$.model.promotion || !Object.hasOwn(promotions, piece) || !canPlay(match, $.model)) return $.model;
        const uci = $.model.promotion + piece;
        moveSound(new Chess(match.fen).move(uci).san);
        return $.evolve({ ...clearInput, busy: true, polling: false, revision: $.model.revision + 1, error: "", optimistic: optimisticMove(match, uci, true) })
          .run(request("move", matchPath(match) + "/moves", {
            ply: match.history.length, uci, clientMoveId: crypto.randomUUID(),
          }));
      },
      Live: ($, { value, revision }) => {
        const current = $.model.match as MatchState | null;
        const match = value as MatchState;
        if ($.model.busy || revision !== $.model.revision || !current || !following(current) ||
          match.matchId !== current.matchId || olderSnapshot(match, current)) return $.model;
        soundReply(match, current);
        const next = $.evolve({ ...(match.fen !== current.fen || match.status !== current.status ? clearInput : {}),
          match, syncError: "", reconcile: false });
        return readyForReview(match) ? next.run(refresh(match, revision)) : next;
      },
      Disconnected: ($, { revision }) => {
        const match = $.model.match as MatchState | null;
        return match && following(match) && !$.model.busy && revision === $.model.revision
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
        if (operation === "open") return $.evolve({ opening: false, document: value ? withTheme(value as string) : "", error });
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
          if (!following(current) || (reply && reply.matchId !== current.matchId)) return $.model;
          if (error) return $.evolve({ syncError: "Connection interrupted. Retrying…" }).run(refresh(current, $.model.revision));
          const match = value as MatchState;
          if (olderSnapshot(match, current)) return $.evolve({}).run(refresh(current, revision));
          soundReply(match, current);
          const next = $.evolve({ ...(match.fen !== current.fen || match.status !== current.status ? clearInput : {}),
            match, syncError: "", reconcile: false });
          return following(match) || readyForReview(match) ? next.run(refresh(match, revision)) : next;
        }
        if (error) {
          const next = $.evolve({ busy: false, optimistic: null, error, reconcile: Boolean(current), polling: Boolean(current) });
          return current ? next.run(request("get", matchPath(current), null, false, $.model.revision)) : next;
        }
        const match = value as MatchState;
        if (operation !== "restore") soundReply(match, current);
        const next = $.evolve({ match, optimistic: null, busy: false, error: "", syncError: "", reconcile: false, restoreId: null });
        return readyForReview(match) ? next.run(refresh(match, $.model.revision)) : next;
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
      const plan = match?.plan;
      const copy = plan && matchCopy(plan);
      const example = !match && !model.restoreId && !study ? model.example : null;
      // Until the profile answers, the plan and the line above the board keep their place, so the board does not jump down.
      const pendingPlan = !match && !model.restoreId && !study && !model.planReady;
      const counter = match ? copy?.counter : model.counter;
      const weakness = match ? plan?.behavior ?? "" : model.weakness;
      const decision = !optimistic && history.at(-1)?.by === "bot" ? history.at(-1)?.decision : undefined;
      const evidenceKey = match ? JSON.stringify([match.matchId, match.fen, history.length, weakness, decision]) : "";
      if (lastEvidence?.key !== evidenceKey) {
        lastEvidence = { key: evidenceKey, hit: match ? planHit(match, weakness) : null };
      }
      const hit = optimistic ? null : lastEvidence.hit;
      const playable = match !== null && canPlay(match, model) && !model.promotion;
      const finished = match !== null && match.status !== "ongoing";
      const reason = match?.status === "resigned" ? "You resigned" : match?.status === "checkmate" ? "Checkmate"
        : match?.status === "stalemate" ? "Stalemate"
        : match?.repetition ? "Threefold repetition"
        : chess.isInsufficientMaterial() ? "Insufficient material"
        : chess.isDrawByFiftyMoves() ? "Fifty-move rule" : "Drawn position";
      const won = match?.result === (match?.ownerColor === "white" ? "1-0" : "0-1");
      const result = match?.result === "1/2-1/2" ? "Draw" : won ? "You won" : "Nemesis won";
      const plies = [...history.map((move) => move.san), ...(optimistic ? [optimistic.san] : [])];
      const firstPly = (chess.moveNumber() - 1) * 2 + Number(chess.turn() === "b") - plies.length;
      const firstMove = Math.floor(firstPly / 2);
      const lead = firstPly % 2;
      const moveCell = (side: "w" | "b", index: number) => {
        const san = plies[index] ?? "";
        return h.span.key(side + san).attr("aria-current", san && index === plies.length - 1 ? "step" : undefined).children(san);
      };
      const choices = h.div.class("drill-controls side-choices").children(
        button("White", Message.Start({ color: "white" }), model.busy),
        button("Black", Message.Start({ color: "black" }), model.busy),
        button("Random", Message.Start({ color: "random" }), model.busy),
      );
      const statusText = !match
        ? model.restoreId ? model.busy ? "Restoring match…" : "Could not restore match"
          : model.busy ? "Starting match…" : "Choose your side"
        : finished ? result : optimistic ? "Sending move…" : model.reconcile || model.syncError ? "Syncing game…"
        : model.busy ? "Resigning…" : match.botRetry ? "Retrying Nemesis…"
        : match.botThinking || chess.turn() !== match.ownerColor[0] ? "Nemesis is thinking…"
        : chess.inCheck() ? "Your move · Check" : "Your move";
      // The other side is working: a move in flight or the nemesis choosing its reply.
      const retrying = statusText === "Retrying Nemesis…";
      const waiting = retrying || statusText === "Sending move…" || statusText === "Nemesis is thinking…" || statusText === "Starting match…";
      const yourColor = match?.ownerColor ?? "white";
      const seat = (who: "nemesis" | "you") => {
        const color = who === "you" ? yourColor : yourColor === "white" ? "black" : "white";
        return h.p.key(who).class("seat").children(h.i.class(`side ${color === "black" ? "b" : "w"}`).attr("aria-hidden", "true"),
          who === "you" ? "You" : vocab.nemesis, h.span.class("seat-meta").children(who === "you" ? credentials.player : color === "black" ? "plays Black" : "plays White"));
      };
      return h.div.class(`rematch${waiting ? " thinking" : ""}${match ? " in-game" : ""}`).children(
        h.div.class("drill-layout").children(
          h.section.class("rematch-score").children(
            h.div.class("match-status").children(
              h.h2.attr("role", "status").class("status").children(h.span.class("breath").attr("aria-hidden", "true"), statusText),
              match ? h.p.class("drill-meta").children(`You play ${match.ownerColor}`)
                : !model.restoreId && !study ? h.p.class("context").children(example ? `${vocab.nemesisPlan} · New games start from the opening.` : "Nemesis learns from your games.") : null,
              finished ? h.p.class("match-result").children(reason, h.strong.children(match.result === "1/2-1/2" ? "½–½" : (match.result ?? "").replace("-", "–"))) : null,
            ),
            !match && !model.restoreId ? study ? h.p.children("This line is no longer available.") : choices : null,
            finished && !study ? h.div.class("rematch-replay").children(h.h3.children("Play again"), choices) : null,
            error,
            model.restoreId && !model.busy ? button("Retry restore", Message.RetryRestore()) : null,
            retrying && match?.botRetry ? h.p.attr("role", "status").class("drill-meta retry-status").children(
              `Game saved · Retry ${match.botRetry.failures} is automatic`,
            ) : null,
            model.syncError ? h.p.attr("role", "status").children(model.syncError) : null,
          ),
          !study && (weakness || decision) ? h.div.class("plan").children(
            h.span.class("sym-slot").attr("aria-hidden", "true").onMount(SymbolMount({ key: plan ? planSymbol(plan.id, plan.behavior) : model.focusSymbol })),
            h.div.children(h.p.class("plan-v").children(copy?.text ?? plainPlan(weakness || decision!.reason)),
              counter ? h.p.class("plan-counter").children(counter) : null,
              match ? h.p.class("plan-k").children(copy?.label ?? "Last move") : null,
              h.div.class("plan-feedback").attr("role", "status").children(
                hit ? h.p.key(evidenceKey).class("plan-hit").children(hit.caption) : decision && weakness
                  ? h.p.class("plan-hit").children(`${history.at(-1)!.san} · ${plainPlan(decision.reason)}`) : null,
              )),
          ) : pendingPlan ? h.div.class("plan plan-pending").attr("aria-hidden", "true") : null,
          h.div.class("board-col").children(pendingPlan ? h.p.class("example-source").attr("aria-hidden", "true").children("\u00a0") : example
            ? h.p.class("example-source").children("From your game", h.a.attr("href", example.href).children(`${vocab.lesson} · Move ${example.move}`))
            : match ? seat("nemesis") : null, Board(h, {
            fen: example?.fen ?? chess.fen(), flipped: example?.flipped ?? match?.ownerColor === "black", selected: model.selected,
            ...(model.selected ? { targets: legalTargets(chess, model.selected) } : {}),
            previousFen: optimistic ? match?.fen : undefined,
            lastMove: last ? { from: last.uci.slice(0, 2), to: last.uci.slice(2, 4) } : null,
            arrows: hit ? [hit.arrow] : example?.arrow ? [
              { from: example.arrow.slice(0, 2), to: example.arrow.slice(2, 4), tone: "bad" },
            ] : [], ...(hit ? { arrowReveal: evidenceKey } : {}), badge: null, slide: optimistic ? optimistic.slide : history.at(-1)?.by === "bot",
            verdict: finished && won ? "good" : null,
            drag: model.drag as Drag | null,
            readOnly: !playable,
            input: match ? {
              pointer: (event) => Message.Board({ event }),
              key: (square) => Message.Board({ event: { _tag: "Tap", square } }),
            } : null,
          }), match ? seat("you") : example ? h.p.class("example-caption").children(
            example.caption || `You played ${example.flipped ? "Black" : "White"} in this game.`) : null),
          h.div.class("rematch-details").children(
            match ? h.div.class("rematch-moves").children(
              h.h3.attr("id", "move-list-heading").children("Moves"),
              h.ol.attr("aria-labelledby", "move-list-heading").attr("tabindex", "0")
                .onMount(FollowMoves({ count: plies.length }))
                .children(...Array.from(
                  { length: plies.length ? Math.ceil((plies.length + lead) / 2) : 0 },
                  (_, index) => h.li.key(String(index)).children(
                    h.span.key("n").class("drill-meta").children(`${firstMove + index + 1}.`),
                    moveCell("w", index * 2 - lead),
                    moveCell("b", index * 2 + 1 - lead),
                  ),
                ), ...(plies.length ? [] : [h.li.class("drill-meta").children("No moves yet")])),
            ) : null,
            model.promotion ? h.dialog.class("promotion-dialog")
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
            match?.status === "ongoing" ? h.div.class("drill-controls resign-controls").children(
              model.confirming ? button("Cancel", Message.Cancel()) : button("Resign", Message.Resign(), model.busy || model.reconcile),
              model.confirming ? button("Confirm resignation", Message.ConfirmResign()) : null,
            ) : null,
            finished && model.reviewed && !won && match.result !== "1/2-1/2" && history.some(m => m.by === "owner")
              ? h.a.attr("href", `/analysis?game=${encodeURIComponent("rematch:" + match.matchId)}&view=moment`).children("Open lesson") : null,
            finished && match.importStatus?.state === "failed"
              ? h.p.attr("role", "alert").class("drill-meta").children("We couldn’t save this game.")
              : finished && following(match) ? h.p.attr("role", "status").class("drill-meta import-status").children(
                match.importStatus?.state === "retrying" ? "Game saved. Trying the import again…" : "Saving this game…")
              : finished && !study && history.length > 0 ? model.reviewed ? viewLink("/views/timeline" + query(match), "See mistakes")
              : model.reviewChecks >= reviewLimit ? h.div.children(
                h.p.class("drill-meta").children("Checking this game is taking longer than usual."),
                button("Check again", Message.RetryReview()),
              ) : h.p.class("drill-meta").children("Checking the game for mistakes…") : null,
            study ? h.p.class("profile-link").children(h.a.attr("href", "#coach").children("Open saved line"), " · Practice only") : null,
            model.opening ? h.p.attr("role", "status").children("Opening view…") : null,
          ),
        ),
        model.document ? h.dialog.class("rematch-document")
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

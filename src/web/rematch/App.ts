import { vocab } from "../vocab.ts";
import { legalTargets } from "../boardTargets.ts";
import { Command, Component, Mount, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Chess, type Square } from "chess.js";
import { Effect, Queue, Schema, Stream, SubscriptionRef } from "effect";
import type { PlanPreview } from "../nemesis.ts";
import type { MatchState, MomentSummary, ReviewPhase } from "../../domain/types.ts";
import { moveSound } from "../boardTools.ts";
import { Board, type BoardEvent } from "../Board.ts";
import { matchCopy } from "./planCopy.ts";
import { planHit } from "./plan.ts";
import { watchMatch } from "./events.ts";
import { planSymbol } from "../symbols.ts";
import { SymbolMount } from "../symbolMount.ts";
import { PATIENCE_MS } from "../games/api.ts";
import { reviewReady } from "../games/copy.ts";
import { gameUrl, readPly } from "../games/routes.ts";
import { earlyMistake, openingsUrl, openingUrl, unfinishedOpenings, type EarlyMistake, type Opening } from "./opening.ts";
import { learnUrl } from "../puzzles/line-lesson.ts";
import { moveNumber } from "../openings/words.ts";
import "../motion.css";
import "./rematch.css";

type Credentials = { player: string; token: string };
type Operation = "start" | "restore" | "move" | "resign" | "get" | "review";
type Drag = { from: string };
/** A move shown before the server confirms it. `slide` is off for a piece the user dropped in place. */
type Optimistic = { fen: string; uci: string; san: string; slide: boolean };
const Example = Schema.NullOr(Schema.Struct({
  fen: Schema.String, flipped: Schema.Boolean, move: Schema.String, href: Schema.String,
  caption: Schema.String, arrow: Schema.String,
}));
const Message = UiSchema.TaggedEnum({
  Start: { color: Schema.String }, Resign: {}, ConfirmResign: {}, Cancel: {},
  ToggleThreat: {}, ToggleEarly: {}, Board: { event: Schema.Unknown }, Promote: { piece: Schema.String },
  Reply: { operation: Schema.String, value: Schema.Unknown, error: Schema.String, revision: Schema.Number },
  Profile: { weakness: Schema.String, symbol: Schema.String, counter: Schema.String, example: Example, ready: Schema.Boolean },
  Live: { value: Schema.Unknown, revision: Schema.Number },
  /** The next move of the chosen opening goes onto the board. */
  Intro: {},
  Disconnected: { revision: Schema.Number }, RetryReview: {}, RetryRestore: {},
});

class Request extends Command.Service<Request>()("rematch/Request", {
  args: { operation: Schema.String, path: Schema.String, body: Schema.Unknown, delay: Schema.Boolean, revision: Schema.Number },
  success: Message,
}) {}

const Model = Schema.Struct({
  match: Schema.Unknown, optimistic: Schema.Unknown, drag: Schema.Unknown,
  busy: Schema.Boolean, error: Schema.String, syncError: Schema.String,
  selected: Schema.NullOr(Schema.String), promotion: Schema.NullOr(Schema.String),
  /** The move on its way to the server. It is sent until it arrives. */
  sending: Schema.Unknown,
  confirming: Schema.Boolean, reviewed: Schema.Boolean, lesson: Schema.Boolean, reviewChecks: Schema.Number, weakness: Schema.String, focusSymbol: Schema.String,
  counter: Schema.String, example: Example, showThreat: Schema.Boolean, planReady: Schema.Boolean,
  /** The mistake that came out of the chosen opening, and whether the board shows it instead of the end. */
  early: Schema.Unknown, showEarly: Schema.Boolean,
  /** How many moves of the chosen opening are on the board while they are played out. */
  intro: Schema.NullOr(Schema.Number),
  polling: Schema.Boolean, restoreId: Schema.NullOr(Schema.String),
  reconcile: Schema.Boolean, revision: Schema.Number,
});
const clearInput = { selected: null, promotion: null, drag: null, confirming: false };
const initial = {
  ...clearInput, match: null, optimistic: null, sending: null, busy: false, error: "", syncError: "", intro: null,
  early: null, showEarly: false, counter: "", example: null, showThreat: false, planReady: false,
  reviewed: false, lesson: false, reviewChecks: 0, polling: false, restoreId: null, weakness: "", focusSymbol: "mistake", reconcile: false, revision: 0,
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
/** The example comes with the address of its lesson. The review shows the same mistake with the game around it. */
const reviewOf = (href: string) => {
  const at = new URL(href, location.origin).searchParams;
  return gameUrl(at.get("game") ?? "", readPly(at.get("ply")));
};
/** The same move again: its id lets the server count it once, also when only the answer was lost. */
const sendMove = (match: MatchState, sending: unknown, revision: number, again = false) =>
  request("move", matchPath(match) + "/moves", sending, again, revision);
const moveBody = (match: MatchState, uci: string) => ({ ply: match.history.length, uci, clientMoveId: crypto.randomUUID() });
const unreachable = "Could not reach the server. Try again.";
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
  match.status === "ongoing" && model.intro === null && !match.botThinking && !model.busy && !model.confirming && !model.reconcile && !model.syncError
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

export function rematchApp(credentials: Credentials, preview: SubscriptionRef.SubscriptionRef<PlanPreview>,
  study?: { matchId: string; update: (match: MatchState) => void }, chosen?: Opening) {
  const base = `/api/players/${encodeURIComponent(credentials.player)}`;
  const savedMatchKey = `chess-rivet:rematch:${credentials.player}`;
  // This tab shows its own game, also when it is over. A new tab, or a phone that closed the page, finds the one still being played.
  // A game from a chosen opening belongs to its address. The history entry keeps a finished one through a reload; opening the address again starts anew.
  const openings = unfinishedOpenings(credentials.player);
  const address = chosen && openingUrl(chosen);
  const restoreId = study?.matchId ?? (address ? (history.state as { rematch?: string } | null)?.rematch ?? openings.find(address) ?? null
    : sessionStorage.getItem(savedMatchKey) ?? localStorage.getItem(savedMatchKey));
  const startBody = (color: string) => chosen ? { ownerColor: chosen.color, opening: chosen.moves } : { ownerColor: color };
  const remember = (match: MatchState) => {
    if (study) return;
    if (address) {
      history.replaceState({ rematch: match.matchId }, "");
      if (match.status === "ongoing") openings.keep(address, match.matchId);
      else openings.drop(match.matchId);
      return;
    }
    sessionStorage.setItem(savedMatchKey, match.matchId);
    if (match.status === "ongoing") localStorage.setItem(savedMatchKey, match.matchId);
    else if (localStorage.getItem(savedMatchKey) === match.matchId) localStorage.removeItem(savedMatchKey);
  };
  const restore = (id: string) => request("restore", `/matches/${encodeURIComponent(id)}`);
  const layer = Request.toLayer(({ operation, path, body, delay, revision }) => Effect.promise(async (signal) => {
    try {
      const response = await fetch(base + path, {
        method: body === null ? "GET" : "POST",
        headers: { authorization: `Bearer ${credentials.token}`, "content-type": "application/json" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(operation === "move" || operation === "get" ? 12_000 : PATIENCE_MS)]),
        ...(body === null ? {} : { body: JSON.stringify(body) }),
      });
      if (operation === "review" && response.status === 404) {
        return Message.Reply({ operation, revision, value: null, error: "" });
      }
      if (operation === "restore" && response.status === 404) {
        if (address) openings.drop(restoreId!);
        else if (!study) for (const storage of [sessionStorage, localStorage]) storage.removeItem(savedMatchKey);
        return Message.Reply({ operation, revision, value: null, error: "" });
      }
      if (operation === "move" && response.status >= 500) return Message.Reply({ operation, revision, value: null, error: unreachable });
      if (!response.ok) {
        const reply = await response.json().catch(() => null);
        throw new Error(response.status === 401 ? "Check your owner token."
          : reply?.error ?? "Request failed. Try again.");
      }
      const value = await response.json();
      if (study && value?.study) study.update(value);
      if (operation === "start" || operation === "restore" || operation === "move" || operation === "resign") remember(value as MatchState);
      return Message.Reply({ operation, revision, value, error: "" });
    } catch (error) {
      return Message.Reply({ operation, revision, value: null, error: error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError")
        ? unreachable : error instanceof Error ? error.message : "Request failed." });
    }
  }).pipe(Effect.delay(delay ? "1 second" : "0 millis")));

  const subscribe = (match: MatchState, revision: number) => Subscription.make("match", [match.matchId, revision],
    () => Stream.callback<typeof Message.Type>((queue) => Effect.promise(async (signal) => {
      // A phone that changes networks can leave a stream open that never says anything again.
      const silent = new AbortController(), timer = setTimeout(() => silent.abort(), 15_000);
      try {
        await watchMatch(base + matchPath(match) + "/events", credentials.token, AbortSignal.any([signal, silent.signal]), (value) => {
          if (!value.botThinking) clearTimeout(timer);
          study?.update(value);
          Queue.offerUnsafe(queue, Message.Live({ value, revision }));
        });
      } catch {
        // A missing or interrupted stream switches this match to the HTTP snapshots.
      }
      clearTimeout(timer);
      if (!signal.aborted) Queue.offerUnsafe(queue, Message.Disconnected({ revision }));
    })));

  const introMoves = Subscription.make("intro", [], () =>
    Stream.tick(`${Math.min(380, Math.round(2800 / Math.max(1, chosen?.moves.length ?? 1)))} millis`).pipe(Stream.drop(1), Stream.map(() => Message.Intro())));
  const previewUpdates = Subscription.make("profile", [], () =>
    SubscriptionRef.changes(preview).pipe(Stream.map(value => Message.Profile({
      ...value, counter: value.counter ?? "", example: value.example ?? null, ready: value.ready ?? false,
    }))));
  let lastEvidence: { key: string; hit: ReturnType<typeof planHit> } | undefined;
  const onSnapshot = (match: MatchState, previous: MatchState | null) => {
    if (match.status !== "ongoing") remember(match);
    if (previous?.matchId === match.matchId && previous.status === "ongoing" && match.status !== "ongoing") {
      // The result stands above the board, and Resign far below it.
      requestAnimationFrame(() => {
        const status = document.querySelector(".rematch .match-status");
        if (status && status.getBoundingClientRect().top < 0) scrollTo({ top: 0 });
      });
      // The day's session follows its own game, not this one.
      if (!chosen) window.dispatchEvent(study
        ? new CustomEvent("today:study-finished", { detail: { matchId: match.matchId } })
        : new CustomEvent("today:finished", { detail: { gameId: "rematch:" + match.matchId, played: match.history.some(move => move.by === "owner") } }));
    }
    const reply = match.history.at(-1);
    if (reply?.by === "bot" && (!previous || previous.matchId !== match.matchId || previous.history.length < match.history.length)) moveSound(reply.san);
  };
  return Html.component({ name: "Rematch", model: Model, message: Message }).make({
    init: ($) => {
      const state = $.set({ ...initial, restoreId, busy: Boolean(restoreId || chosen) });
      return restoreId ? state.run(restore(restoreId)) : chosen ? state.run(request("start", "/matches", startBody(chosen.color))) : state;
    },
    subscriptions: ({ model }) => {
      const match = model.match as MatchState | null;
      if (!match) return study ? [] : [previewUpdates];
      return [...(model.intro === null ? [] : [introMoves]),
        ...(following(match) && !model.busy && !model.polling ? [subscribe(match, model.revision)] : [])];
    },
    update: {
      Profile: ($, { weakness, symbol, counter, example, ready }) => $.model.match ? $.model
        : $.evolve({ weakness, focusSymbol: symbol, counter, example, planReady: ready,
          showThreat: $.model.showThreat && example?.href === $.model.example?.href &&
            example?.fen === $.model.example?.fen && example?.arrow === $.model.example?.arrow }),
      ToggleEarly: ($) => $.evolve({ showEarly: !$.model.showEarly }),
      ToggleThreat: ($) => $.evolve({ showThreat: !$.model.showThreat }),
      Start: ($, { color }) => $.model.busy || $.model.restoreId || ($.model.match as MatchState | null)?.status === "ongoing"
        ? $.model
        : $.evolve({ ...initial, busy: true, revision: $.model.revision + 1, weakness: $.model.weakness,
          focusSymbol: $.model.focusSymbol, counter: $.model.counter, example: $.model.example, planReady: $.model.planReady })
          .run(request("start", "/matches", startBody(color))),
      Intro: ($) => {
        const match = $.model.match as MatchState | null, shown = $.model.intro;
        const move = shown === null ? undefined : match?.history[shown];
        if (shown === null || !move || shown >= (match?.opening?.moves.length ?? 0)) return $.evolve({ intro: null });
        moveSound(move.san);
        return $.evolve({ intro: shown + 1 });
      },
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
        if (move) {
          const sending = moveBody(match, move.lan), revision = $.model.revision + 1;
          return $.evolve({ ...clearInput, busy: true, polling: false, revision, sending, error: "", optimistic: optimisticMove(match, move.lan, input._tag !== "Drop") })
            .run(sendMove(match, sending, revision));
        }
        const own = to && chess.get(to as Square)?.color === chess.turn();
        return $.evolve({ drag: null, selected: input._tag === "Tap" && own && from !== to ? to : null });
      },
      Promote: ($, { piece }) => {
        const match = $.model.match as MatchState | null;
        if (!match || !$.model.promotion || !Object.hasOwn(promotions, piece) || !canPlay(match, $.model)) return $.model;
        const uci = $.model.promotion + piece, sending = moveBody(match, uci), revision = $.model.revision + 1;
        moveSound(new Chess(match.fen).move(uci).san);
        return $.evolve({ ...clearInput, busy: true, polling: false, revision, sending, error: "", optimistic: optimisticMove(match, uci, true) })
          .run(sendMove(match, sending, revision));
      },
      Live: ($, { value, revision }) => {
        const current = $.model.match as MatchState | null;
        const match = value as MatchState;
        if ($.model.busy || revision !== $.model.revision || !current || !following(current) ||
          match.matchId !== current.matchId || olderSnapshot(match, current)) return $.model;
        onSnapshot(match, current);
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
      Reply: ($, { operation, value, error, revision }) => {
        const current = $.model.match as MatchState | null;
        if (operation === "restore") {
          if (!error && !value && chosen) return $.evolve({ restoreId: null }).run(request("start", "/matches", startBody(chosen.color)));
          if (error || !value) return $.evolve({ busy: false, restoreId: error ? $.model.restoreId : null, error });
        }
        // A poll belongs to the match that scheduled it. Mutations start a new poll chain when they settle.
        if (operation === "get" || operation === "review") {
          const reply = value as { matchId?: string; review?: { phase?: ReviewPhase }; moments?: readonly Partial<MomentSummary>[] } | null;
          if (!current || $.model.busy || revision !== $.model.revision) return $.model;
          if (operation === "review") {
            if (current.status === "ongoing" || $.model.reviewed) return $.model;
            if (reviewReady(reply?.review?.phase)) return $.evolve({ reviewed: true, lesson: Boolean(reply?.moments?.length),
              early: current.opening ? earlyMistake(reply?.moments ?? [], current.opening.moves.length) : null });
            const reviewChecks = $.model.reviewChecks + 1;
            return reviewChecks >= reviewLimit ? $.evolve({ reviewChecks })
              : $.evolve({ reviewChecks }).run(refresh(current, revision));
          }
          if (!following(current) || (reply && reply.matchId !== current.matchId)) return $.model;
          if (error) return $.evolve({ syncError: "Connection interrupted. Retrying…" }).run(refresh(current, $.model.revision));
          const match = value as MatchState;
          if (olderSnapshot(match, current)) return $.evolve({}).run(refresh(current, revision));
          onSnapshot(match, current);
          const next = $.evolve({ ...(match.fen !== current.fen || match.status !== current.status ? clearInput : {}),
            match, syncError: "", reconcile: false });
          return following(match) || readyForReview(match) ? next.run(refresh(match, revision)) : next;
        }
        if (operation === "move" && error === unreachable && current && $.model.sending) {
          return $.evolve({ syncError: "No connection. Your move is kept and sent again." }).run(sendMove(current, $.model.sending, revision, true));
        }
        if (error) {
          const next = $.evolve({ busy: false, optimistic: null, sending: null, error, reconcile: Boolean(current), polling: Boolean(current) });
          return current ? next.run(request("get", matchPath(current), null, false, $.model.revision)) : next;
        }
        const match = value as MatchState;
        if (!study && !chosen && (operation === "start" || operation === "restore") && match.status === "ongoing") {
          window.dispatchEvent(new CustomEvent("today:started", { detail: { matchId: match.matchId } }));
        }
        if (operation !== "restore") onSnapshot(match, current);
        const playedOut = operation === "start" && match.opening && !matchMedia("(prefers-reduced-motion: reduce)").matches;
        const next = $.evolve({ match, ...(operation === "start" ? { intro: playedOut ? 0 : null } : {}), optimistic: null, sending: null, busy: false, error: "", syncError: "", reconcile: false, restoreId: null });
        return readyForReview(match) ? next.run(refresh(match, $.model.revision)) : next;
      },
    },
    view: (h, model) => {
      const match = model.match as MatchState | null;
      const optimistic = model.optimistic as Optimistic | null;
      const setUp = match?.opening?.moves.length ?? 0;
      const intro = model.intro !== null && match ? new Chess() : null;
      for (const { uci } of intro ? match!.history.slice(0, model.intro!) : []) intro!.move(uci);
      const button = (label: string, message: typeof Message.Type, disabled = false) =>
        h.button.attr("disabled", disabled ? "" : undefined).on("click", () => message).children(label);
      const error = model.error ? h.p.attr("role", "alert").children(model.error) : null;
      const history = intro ? match!.history.slice(0, model.intro!) : match?.history ?? [];
      const last = optimistic ?? history.at(-1);
      const chess = intro ?? new Chess(optimistic?.fen ?? match?.fen);
      const plan = match?.plan;
      const copy = plan && matchCopy(plan);
      const example = !match && !model.restoreId && !study && !chosen ? model.example : null;
      // Until it is loaded, the plan and the line above the board keep their place, so the board does not jump down.
      const pendingPlan = !match && !model.restoreId && !study && !chosen && !model.planReady;
      const counter = match ? copy?.counter : chosen ? "" : model.counter;
      const weakness = match ? plan?.behavior ?? "" : chosen ? "" : model.weakness;
      const evidenceKey = match ? JSON.stringify([match.matchId, match.fen, history.length]) : "";
      if (lastEvidence?.key !== evidenceKey) {
        lastEvidence = { key: evidenceKey, hit: match ? planHit(match) : null };
      }
      // Moves that were set up are nobody's mistake.
      const hit = optimistic || intro || history.length <= setUp ? null : lastEvidence.hit;
      const playable = match !== null && canPlay(match, model) && !model.promotion;
      const finished = match !== null && match.status !== "ongoing";
      const early = finished ? model.early as EarlyMistake | null : null, shown = model.showEarly ? early : null;
      const ownMoves = history.slice(setUp).filter(move => move.by === "owner").length;
      const reason = match?.status === "resigned" ? "You resigned" : match?.status === "checkmate" ? "Checkmate"
        : match?.status === "stalemate" ? "Stalemate"
        : match?.repetition ? "Same position three times"
        : chess.isInsufficientMaterial() ? "Too few pieces to checkmate"
        : chess.isDrawByFiftyMoves() ? "50 moves without a capture or pawn move" : "Drawn position";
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
          : model.busy ? "Starting match…" : chosen ? "Could not start the game" : "Choose your side"
        : intro ? "Setting up…" : finished ? result : optimistic ? "Sending move…" : model.reconcile || model.syncError ? "Syncing game…"
        : model.busy ? "Resigning…" : match.botRetry ? "Retrying Nemesis…"
        : match.botThinking || chess.turn() !== match.ownerColor[0] ? "Nemesis is thinking…"
        : chess.inCheck() ? "Your move · Check" : "Your move";
      // The other side is working: a move in flight or the nemesis choosing its reply.
      const retrying = statusText === "Retrying Nemesis…";
      const waiting = retrying || statusText === "Sending move…" || statusText === "Nemesis is thinking…" || statusText === "Starting match…";
      const yourColor = match?.ownerColor ?? "white";
      const game = match ? "rematch:" + match.matchId : "";
      const wait = (text: string, saving = false) => h.p.attr("role", "status").class(`drill-meta${saving ? " import-status" : ""}`).children(text);
      // Your own mistake comes before another game: it is the reason to have played this one.
      const after = !match || !finished ? null
        : match.importStatus?.state === "failed" ? h.p.attr("role", "alert").class("drill-meta").children("We couldn’t save this game.")
        : following(match) ? wait(match.importStatus?.state === "retrying" ? "Game saved. Trying the import again…" : "Saving this game…", true)
        : study || !history.slice(setUp).some(move => move.by === "owner") ? null
        // The review opens on that mistake, as for every other game.
        : model.reviewed ? h.div.class("rematch-next").children(
          h.a.class("button-primary").attr("href", gameUrl(game)).children(model.lesson ? "See your biggest mistake" : "Review game")) : model.reviewChecks >= reviewLimit ? h.div.children(
          h.p.class("drill-meta").children("Checking this game is taking longer than usual."),
          button("Check again", Message.RetryReview()),
        ) : wait("Looking for the move that cost you most…");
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
              match ? finished || !match.opening?.name ? null : h.p.class("drill-meta").children(match.opening.name)
                : !chosen && !model.restoreId && !study ? h.p.class("context").children(`Nemesis is a computer near your level that makes mistakes like a person.${example ? " It aims at your weak spots." : ""}`) : null,
              match?.limit && !finished && !study ? h.p.class("drill-meta").children(match.limit === "strongest"
                ? "Nemesis gets no stronger than this. You may well be better." : "Nemesis gets no easier than this.") : null,
              finished ? h.p.class("match-result").children(reason, h.strong.children(match.result === "1/2-1/2" ? "½–½" : (match.result ?? "").replace("-", "–"))) : null,
            ),
            !match && !model.restoreId ? study ? h.p.children("This line is no longer available.")
              : chosen ? model.busy ? null : h.div.class("drill-controls").children(button("Try again", Message.Start({ color: chosen.color })))
              : h.div.children(choices, h.div.class("rematch-next").children(
                h.a.class("review-link").attr("href", openingsUrl).children("Choose an opening"),
                openings.latest() ? h.a.class("review-link").attr("href", openings.latest()!).children("Go on with your opening game") : null)) : null,
            after,
            finished && !study ? chosen
              ? h.div.class("rematch-replay").children(h.h3.children(match.opening?.name ?? "This opening"),
                early ? h.p.class("early").children(`${moveNumber(early.ply)} ${early.played.san} went wrong. ${early.better.san} was better.`,
                  button(model.showEarly ? "Back to the end" : "Show it", Message.ToggleEarly()))
                  : model.reviewed && ownMoves >= 5 ? h.p.class("early").children(model.lesson ? "The opening went well. What cost you most came later." : "No costly mistake here.") : null,
                h.div.class("rematch-next").children(
                button("Play it again", Message.Start({ color: chosen.color }), model.busy),
                h.a.class("review-link").attr("href", learnUrl(chosen.moves, chosen.color)).children("Learn its moves"),
                h.a.class("review-link").attr("href", openingsUrl).children("All openings")))
              : h.div.class("rematch-replay").children(h.h3.children("Play again"), choices) : null,
            error,
            model.restoreId && !model.busy ? button("Retry restore", Message.RetryRestore()) : null,
            retrying && match?.botRetry ? h.p.attr("role", "status").class("drill-meta retry-status").children(
              `Game saved · Retry ${match.botRetry.failures} is automatic`,
            ) : null,
            model.syncError ? h.p.attr("role", "status").children(model.syncError) : null,
          ),
          !study && (weakness || hit) ? h.div.class("plan").children(
            h.span.class("sym-slot").attr("aria-hidden", "true").onMount(SymbolMount({ key: plan ? planSymbol(plan.id, plan.behavior) : model.focusSymbol })),
            h.div.children(weakness ? h.p.class("plan-v").children(copy?.text ?? weakness) : null,
              counter ? h.p.class("plan-counter").children(counter) : null,
              copy ? h.p.class("plan-k").children(copy.label) : null,
              h.div.class("plan-feedback").attr("role", "status").children(
                hit ? h.p.key(evidenceKey).class("plan-hit").children(hit.caption) : null,
              )),
          ) : pendingPlan ? h.div.class("plan plan-pending").attr("aria-hidden", "true") : null,
          h.div.class("board-col").children(pendingPlan ? h.p.class("example-source").attr("aria-hidden", "true").children("\u00a0") : example
            ? h.p.class("example-source").children(`From your game · Move ${example.move}`, h.a.attr("href", reviewOf(example.href)).children("See the game"))
            : match ? seat("nemesis") : null, Board(h, {
            fen: shown?.fen ?? example?.fen ?? chess.fen(), flipped: example?.flipped ?? match?.ownerColor === "black", selected: model.selected,
            ...(model.selected ? { targets: legalTargets(chess, model.selected) } : {}),
            previousFen: optimistic ? match?.fen : undefined,
            lastMove: shown ? null : last ? { from: last.uci.slice(0, 2), to: last.uci.slice(2, 4) } : null,
            arrows: shown ? [{ from: shown.played.uci.slice(0, 2), to: shown.played.uci.slice(2, 4), tone: "bad" },
              { from: shown.better.uci.slice(0, 2), to: shown.better.uci.slice(2, 4), tone: "good" }] : hit ? [hit.arrow] : example?.arrow && model.showThreat ? [
              { from: example.arrow.slice(0, 2), to: example.arrow.slice(2, 4), tone: "bad" },
            ] : [], ...(shown ? { arrowReveal: "early" + shown.ply } : hit ? { arrowReveal: evidenceKey } : {}), badge: null, slide: optimistic ? optimistic.slide : intro !== null || history.at(-1)?.by === "bot",
            verdict: finished && won && !shown ? "good" : null,
            drag: model.drag as Drag | null,
            readOnly: !playable,
            input: match ? {
              pointer: (event) => Message.Board({ event }),
              key: (square) => Message.Board({ event: { _tag: "Tap", square } }),
            } : null,
          }), match ? seat("you") : example?.arrow ? h.div.class("example-caption").children(
            button(model.showThreat ? "Hide threat" : "Show threat", Message.ToggleThreat()),
            model.showThreat ? h.p.attr("role", "status").children(example.caption) : null,
          ) : example ? h.p.class("example-caption").children(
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
            study ? h.p.class("study-note").children(h.a.attr("href", "#coach").children("Open saved line"), " · Practice only") : null,
          ),
        ),
      );
    },
  }).pipe(Component.provide(layer));
}

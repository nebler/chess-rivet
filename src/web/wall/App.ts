import { Effect, Layer, Queue, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount, Query, Subscription, UiSchema } from "effect/ui";
import { BrowserHost, Html, HtmlSubscription } from "effect/ui/html";
import { Dialog, Select, Slider, ToggleGroup } from "effect/ui/kit";
import type { WallIndex } from "../../server/analysis/wall.ts";
import { ownerJson, type Credentials } from "../games/api.ts";
import { errorText } from "../games/dom.ts";
import { gameUrl } from "../games/routes.ts";
import { Danger } from "./Danger.ts";
import { boardPixels, drawBoards } from "./draw.ts";
import { arrange, blunderCurve, finishChecks, fit, moveOf, Replay, type Order, type Standing } from "./replay.ts";
import { MiniBoard, ReplayRef, Tile } from "./Tile.ts";
import "../motion.css";
import "./wall.css";

const Wall = Schema.Struct({ replays: Schema.Array(ReplayRef), total: Schema.Number });
export class GetWall extends Query.Service<GetWall>()("wall/GetWall", {
  args: {}, success: Wall, error: Schema.String, staleTime: "5 minutes",
}) {
  static readonly live = (credentials: Credentials) => this.toLayer(() => Effect.tryPromise({
    try: async () => {
      const ask = () => ownerJson<WallIndex>(credentials, "analysis/review/wall");
      const { games, total, checking } = await ask();
      const replays = games.map(game => new Replay(game));
      byId = new Map(replays.map(replay => [replay.id, replay]));
      if (checking) void finishChecks(replays, ask);
      return { replays, total };
    },
    catch: errorText,
  }));
}

/** The games on the wall, for the drawn boards. */
let byId: ReadonlyMap<string, Replay> = new Map();

/** Boards this far outside the window are already drawn, so a scroll never shows an empty wall. */
const AHEAD = 200;
const Measures = Schema.Struct({
  width: Schema.Number,
  /** The height between the top of the wall and the bottom of the window, before any scrolling. */
  room: Schema.Number,
  /** The part of the wall worth drawing, from its own top. */
  from: Schema.Number, to: Schema.Number,
});
export const MeasureWall = Mount.makeStream("MeasureWall", {}, (node: HTMLElement) =>
  Stream.callback<typeof Measures.Type>(queue => Effect.acquireRelease(
    Effect.sync(() => {
      let sent = "";
      const report = () => {
        const { top } = node.getBoundingClientRect();
        // In steps, so a scroll redraws the wall now and then instead of on every frame.
        const seen = Math.floor(Math.max(0, -top) / (AHEAD / 2)) * (AHEAD / 2);
        const next = { width: node.clientWidth, room: innerHeight - (top + scrollY), from: seen - AHEAD, to: seen + innerHeight + AHEAD * 1.5 };
        const key = Object.values(next).join();
        if (key !== sent) Queue.offerUnsafe(queue, next);
        sent = key;
      };
      const observer = new ResizeObserver(report);
      observer.observe(node);
      addEventListener("resize", report);
      addEventListener("scroll", report, { passive: true });
      const stopDrawing = drawBoards(node, id => byId.get(id));
      return () => { stopDrawing(); observer.disconnect(); removeEventListener("resize", report); removeEventListener("scroll", report); };
    }),
    stop => Effect.sync(stop),
  )));

export const WallMessage = UiSchema.TaggedEnum({
  Measured: Measures.fields,
  MovedPlayhead: { at: Schema.Number },
  Stepped: { by: Schema.Number },
  Ticked: {},
  ToggledPlay: {},
  PickedResult: { value: Schema.Array(Schema.String) },
  PickedOrder: { value: Schema.Array(Schema.String) },
  ToggledTime: { open: Schema.Boolean },
  PickedTime: { value: Schema.String },
  OpenedGame: { id: Schema.String },
  ClosedGame: {},
  SettledGame: {},
  StartedDanger: {},
  LeftDanger: {},
});

const Model = Schema.Struct({
  ...Measures.fields,
  /** Half-moves played on every board. */
  at: Schema.Number,
  playing: Schema.Boolean,
  result: Schema.String, order: Schema.String, time: Schema.String, timeOpen: Schema.Boolean,
  /** The game in the dialog. It stays set while the dialog closes, so its content does not vanish first. */
  game: Schema.NullOr(Schema.String), open: Schema.Boolean,
  danger: Schema.Boolean,
});

/** A few games run past 100 moves. The slider stops here and then jumps to the end, so the rest keeps its resolution. */
const LONGEST = 120;
const GAP = 6, BAR = 5, TRANSPORT = 132;
/** Boards smaller than this are drawn, and show moves without a slide: it would be a few pixels nobody can see. */
const SLIDE = 64;
const BEAT = "240 millis";

export const shownGames = (replays: readonly Replay[], model: Pick<typeof Model.Type, "result" | "time">) => replays.filter(r =>
  (model.result === "all" || r.game.result === model.result) && (model.time === "all" || r.game.timeClass === model.time));
export const endOf = (replays: readonly Replay[]) => Math.min(LONGEST, Math.max(2, ...replays.map(r => r.length)));
/** The last stop of the slider is the end of every game. */
export const playedAt = (at: number, end: number) => at >= end ? 10_000 : at;

const standings: readonly { key: Standing; label: string }[] = [
  { key: "won", label: "Won" }, { key: "winning", label: "Winning" }, { key: "level", label: "Level" },
  { key: "drawn", label: "Drawn" }, { key: "losing", label: "Losing" }, { key: "lost", label: "Lost" },
];
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

export function headline(replays: readonly Replay[], at: number, end: number) {
  const n = replays.filter(r => r.firstBlunder <= playedAt(at, end)).length;
  if (at === 0) return `${plural(replays.length, "game")}, all at the start. Press play.`;
  if (at >= end) return `You blundered in ${n} of ${plural(replays.length, "game")}.`;
  return n ? `By move ${moveOf(at)} you’d blundered in ${n} of ${plural(replays.length, "game")}.` : `Move ${moveOf(at)}. No blunders yet.`;
}

type Msg = typeof WallMessage.Type;

const Choice = (h: Html.H<Msg>, o: {
  key: string; label: string; value: string; items: readonly { value: string; label: string; count?: number }[];
  pick: (value: readonly string[]) => Msg;
}) => ToggleGroup(h, {
  key: o.key,
  props: { value: [o.value], items: o.items.map(({ value }) => ({ value })) },
  onEmit: ({ value }) => o.pick(value),
  view: group => group.root(h.div.class("ui-seg").attr("aria-label", o.label)).children(o.items.map(item =>
    group.item({ element: h.button.key(item.value).attr("type", "button"), value: item.value })
      .children(item.label, item.count === undefined ? null : h.small.children(String(item.count))))),
});

/** The first-blunder curve, drawn over the slider: where these games start to go wrong. */
const Curve = (h: Html.H<Msg>, counts: readonly number[], at: number) => {
  const top = Math.max(1, ...counts);
  const width = 100 / counts.length;
  return h.svg.class("wl-curve").attrs({ viewBox: "0 0 100 30", preserveAspectRatio: "none", "aria-hidden": "true" }).children(
    counts.map((n, move) => n ? h.rect.key(String(move)).class(move <= moveOf(at) ? "is-past" : "").attrs({
      x: String(move * width + width * 0.12), width: String(width * 0.76),
      y: String(30 - n / top * 30), height: String(n / top * 30),
    }) : null));
};

/** One game's win chance, with its blunders marked and the current move as a line. */
const WinLine = (h: Html.H<Msg>, replay: Replay, at: number) => {
  const x = (i: number) => (i / Math.max(1, replay.length) * 100).toFixed(2);
  const y = (i: number) => (40 - replay.win(i) * 0.4).toFixed(2);
  const points = Array.from({ length: replay.length + 1 }, (_, i) => `${x(i)} ${y(i)}`);
  return h.svg.class("wl-line").attrs({ viewBox: "0 0 100 40", preserveAspectRatio: "none", "aria-hidden": "true" }).children(
    h.path.class("wl-area").attr("d", `M0 40L${points.join("L")}L100 40Z`),
    h.path.class("wl-mid").attr("d", "M0 20H100"),
    replay.game.blunders.map(b => h.path.key(String(b)).class("wl-drop").attr("d", `M${x(b)} 0V40`)),
    h.path.class("wl-now").attr("d", `M${x(replay.clamp(at))} 0V40`),
  );
};

const GameDialog = (h: Html.H<Msg>, model: typeof Model.Type, replay: Replay | undefined, at: number) => Dialog(h, {
  props: { open: model.open && replay !== undefined },
  onEmit: {
    RequestedOpen: () => undefined,
    RequestedClose: () => WallMessage.ClosedGame(),
    Settled: () => model.open ? undefined : WallMessage.SettledGame(),
  },
  view: dialog => h.div.class("wl-dialog-root").children(dialog.portal(h.div)?.children(
    dialog.backdrop(h.div.class("wl-backdrop")),
    dialog.viewport(h.div.class("wl-viewport")).children(
      dialog.popup(h.div.class("wl-popup")).children(...(replay ? GameBody(h, replay, at, dialog.title(h.h2), dialog.close(h.button.class("control quiet"))) : [])),
    ),
  )),
});

function GameBody(h: Html.H<Msg>, replay: Replay, raw: number, heading: ReturnType<typeof h.h2.class>, close: ReturnType<typeof h.button.class>) {
  const at = replay.clamp(raw);
  const san = replay.sans[at - 1];
  const mine = at > 0 && (at % 2 === 1) === (replay.game.color === "white");
  const blunder = replay.game.blunders.includes(at), mistake = replay.game.mistakes.includes(at);
  const number = `${moveOf(at)}${at % 2 ? "." : "…"}`;
  const { result, opponent, blunders } = replay.game;
  const next = blunders.find(b => b > at);
  const jump = next ?? blunders[0];
  return [
    MiniBoard(h, replay, at),
    h.div.class("wl-side").children(
      heading.children(`${result === "win" ? "Won" : result === "loss" ? "Lost" : "Drew"} against ${opponent}`),
      h.p.class("wl-move").attr("data-bad", blunder ? "" : undefined).children(
        at === 0 ? "Starting position" : `${number} ${san}${blunder ? "??" : mistake ? "?" : ""}`,
        h.small.children(at === 0 ? "" : mine ? "You" : "Opponent")),
      h.p.class("wl-chance").children(
        "Win chance ", h.b.children(`${replay.win(at)}%`),
        (blunder || mistake) ? `, down from ${replay.win(at - 1)}%` : ""),
      WinLine(h, replay, at),
      h.div.class("wl-steps").children(
        h.button.class("control").attrs({ type: "button", "aria-label": "Previous move" }).disabled(at === 0)
          .on("click", WallMessage.MovedPlayhead({ at: at - 1 })).children("←"),
        h.button.class("control").attrs({ type: "button", "aria-label": "Next move" }).disabled(at >= replay.length)
          .on("click", WallMessage.MovedPlayhead({ at: at + 1 })).children("→"),
        jump !== undefined && jump !== at && h.button.class("control").attr("type", "button")
          .on("click", WallMessage.MovedPlayhead({ at: jump })).children(next ? "Next blunder" : "First blunder"),
      ),
      h.div.class("wl-foot").children(
        h.a.class("button-primary").attr("href", gameUrl(replay.id, Math.max(0, at - 1))).children("Review this game"),
        close.attr("type", "button").children("Close"),
      ),
    ),
  ];
}

export const WallNoData = Html.component({
  name: "Wall",
  model: Model,
  message: WallMessage,
  queries: { wall: { query: GetWall, args: () => ({}) } },
}).make({
  init: () => ({
    width: 0, room: 600, from: 0, to: 1200, at: 0, playing: false, result: "all", order: "newest", time: "all", timeOpen: false,
    game: null, open: false, danger: false,
  }),
  update: {
    Measured: ($, { width, room, from, to }) => $.evolve({ width, room, from, to }),
    MovedPlayhead: ($, { at }) => $.evolve({ at, playing: false }),
    Stepped: ($, { by }) => $.evolve({ at: Math.max(0, Math.min(limit($), $.model.at + by)), playing: false }),
    Ticked: ($) => {
      const at = Math.min(limit($), $.model.at + 1);
      return $.evolve({ at, playing: at < limit($) });
    },
    // Play again from the start once it has reached the end.
    ToggledPlay: ($) => $.model.playing ? $.evolve({ playing: false })
      : $.evolve({ playing: true, at: $.model.at >= limit($) ? 0 : $.model.at }),
    // Pressing the chosen item again asks for nothing; keep it.
    PickedResult: ($, { value }) => value[0] ? $.evolve({ result: value[0] }) : $.model,
    PickedOrder: ($, { value }) => value[0] ? $.evolve({ order: value[0] }) : $.model,
    ToggledTime: ($, { open }) => $.evolve({ timeOpen: open }),
    PickedTime: ($, { value }) => $.evolve({ time: value, timeOpen: false }),
    OpenedGame: ($, { id }) => $.evolve({ game: id, open: true, playing: false }),
    ClosedGame: ($) => $.evolve({ open: false }),
    SettledGame: ($) => $.evolve({ game: null }),
    StartedDanger: ($) => $.evolve({ danger: true, playing: false }),
    LeftDanger: ($) => $.evolve({ danger: false }),
  },
  subscriptions: ({ model }) => [
    model.playing && Subscription.make("play", [], () => Stream.tick(BEAT).pipe(Stream.drop(1), Stream.map(() => WallMessage.Ticked()))),
    !model.danger && HtmlSubscription.onDocument("keydown", key => {
      // The slider, the menus and the toggles cancel the keys they use.
      if (key.defaultPrevented || key.editable || key.ctrl || key.meta || key.alt) return undefined;
      if (key.key === "ArrowRight") return WallMessage.Stepped({ by: 1 });
      if (key.key === "ArrowLeft") return WallMessage.Stepped({ by: -1 });
      // Space presses the button that has the focus. Anywhere else it plays and pauses.
      return key.key === " " && !model.open && !document.activeElement?.closest("button, a, [role=option]")
        ? WallMessage.ToggledPlay() : undefined;
    }, { preventDefault: true }),
  ],
  view: (h, model) => AsyncResult.match(h.queries.wall, {
    onInitial: () => h.div.class("ui-state").attrs({ "data-state": "loading", role: "status" }).children(
      h.p.class("ui-state-text").children("Setting up every board…")),
    onFailure: () => h.div.class("ui-state").attrs({ "data-state": "error", role: "alert" }).children(
      h.p.class("ui-state-text").children("Couldn’t load your games. Reload the page to try again.")),
    onSuccess: ({ value }) => {
      const all = value.replays;
      if (!all.length) return h.div.class("ui-state").children(h.p.class("ui-state-text").children("Your games appear here once they’ve been checked."));
      if (model.danger) return Danger(h, { props: { replays: all }, onEmit: { Left: () => WallMessage.LeftDanger() } });

      const inTime = shownGames(all, { result: "all", time: model.time });
      const games = shownGames(all, model);
      const end = endOf(games);
      const at = Math.min(model.at, end);
      const now = playedAt(at, end);
      const size = model.width ? fit(games.length, model.width, model.room - TRANSPORT, GAP, BAR, model.width < 700 ? 82 : 48, 220) : 0;
      const columns = Math.max(1, Math.floor((model.width + GAP) / (size + GAP)));
      // Centre the block, so a filter that leaves a few games does not hug the left edge.
      const used = Math.min(columns, Math.max(1, games.length));
      const left = Math.max(0, (model.width - used * (size + GAP) + GAP) / 2);
      const placed = new Map(arrange(games, model.order as Order, now).map((r, i) => [r.id, i]));
      const count = Object.groupBy(games, r => r.standing(now));
      const times = [...new Set(all.map(r => r.game.timeClass).filter(t => t !== null))];
      const timeItems = [{ value: "all", label: "All speeds" }, ...times.map(t => ({ value: t, label: t[0]!.toUpperCase() + t.slice(1) }))];
      const results = (["win", "loss"] as const).map(r => ({ value: r, label: r === "win" ? "Won" : "Lost", count: inTime.filter(g => g.game.result === r).length }));

      return h.div.class("wl").children(
        h.div.class("wl-head").children(
          h.div.class("wl-tools").children(
            Choice(h, { key: "result", label: "Result", value: model.result, pick: value => WallMessage.PickedResult({ value }),
              items: [{ value: "all", label: "All", count: inTime.length }, ...results] }),
            Choice(h, { key: "order", label: "Order", value: model.order, pick: value => WallMessage.PickedOrder({ value }), items: [
              { value: "newest", label: "Newest" }, { value: "standing", label: "Best to worst" }, { value: "blunder", label: "First blunder" }] }),
            Select(h, {
              props: { open: model.timeOpen, value: model.time, items: timeItems },
              onEmit: {
                RequestedOpen: () => WallMessage.ToggledTime({ open: true }),
                RequestedClose: () => WallMessage.ToggledTime({ open: false }),
                Picked: ({ value }) => WallMessage.PickedTime({ value: String(value) }),
                Settled: () => undefined,
              },
              view: select => h.div.class("wl-select").children(
                select.trigger(h.button.class("control").attrs({ type: "button", "aria-label": "Time control" }))
                  .children(select.value(h.span), select.icon(h.span).children("▾")),
                select.positioner(h.div.class("wl-positioner")).children(select.popup(h.div.class("wl-menu")).children(
                  timeItems.map(({ value, label }) => select.item({ element: h.div.class("wl-option"), value })
                    .children(select.itemText(h.div).children(label))))),
              ),
            }),
            h.button.class("button-primary").attr("type", "button").on("click", WallMessage.StartedDanger()).children("Danger check"),
          ),
          h.p.class("wl-headline").children(headline(games, at, end)),
          h.div.class("wl-split").attrs({ role: "img", "aria-label": standings.map(s => `${s.label} ${count[s.key]?.length ?? 0}`).join(", ") }).children(
            standings.map(s => {
              const n = count[s.key]?.length ?? 0;
              return h.span.key(s.key).attr("data-standing", s.key).attr("data-empty", n ? undefined : "").style({ flexGrow: String(n) })
                .children(h.b.children(String(n)), " " + s.label);
            })),
        ),
        h.div.class("wl-wall").onMount(MeasureWall().pipe(Mount.map(m => WallMessage.Measured(m))))
          .style({ height: `${Math.ceil(games.length / columns) * (size + BAR + GAP)}px`, "--size": `${size}px` })
          // Kept in one fixed order, so a new arrangement moves boards instead of rebuilding them.
          .children(size ? games.map(replay => {
            const i = placed.get(replay.id)!;
            const y = Math.floor(i / columns) * (size + BAR + GAP);
            if (y + size + BAR < model.from || y > model.to) return null;
            return h.div.key(replay.id).class("wl-seat")
              .style({ transform: `translate(${left + (i % columns) * (size + GAP)}px, ${y}px)` })
              // Past its last move a board stays as it is, so its props stop changing.
              .children(Tile(h, { key: replay.id, props: { replay, at: Math.min(now, replay.length), pixels: size < SLIDE ? boardPixels(size) : null },
                onEmit: { Opened: () => WallMessage.OpenedGame({ id: replay.id }) } }));
          }) : null),
        Slider(h, {
          props: { value: at, min: 0, max: end, largeStep: 10 },
          onEmit: { Moved: ({ value }) => WallMessage.MovedPlayhead({ at: value as number }), Committed: () => undefined },
          view: slider => slider.root(h.div.class("wl-transport").attr("aria-label", "Playback")).children(
            h.button.class("wl-play").attrs({ type: "button", "aria-label": model.playing ? "Pause" : "Play every game" })
              .on("click", WallMessage.ToggledPlay())
              .children(h.svg.attrs({ viewBox: "0 0 20 20", "aria-hidden": "true" }).children(
                h.path.attr("d", model.playing ? "M5 3h4v14H5zM11 3h4v14h-4z" : "M5 2.5v15L17 10z"))),
            h.div.class("wl-scrub").children(
              h.span.class("wl-caption").children("Your first blunder in each game"),
              slider.control(h.div.class("wl-control")).children(
                Curve(h, blunderCurve(games, moveOf(end)), at),
                slider.track(h.div.class("wl-track")).children(
                  slider.indicator(h.div.class("wl-fill")),
                  slider.thumb({ element: h.div.class("wl-thumb"),
                    input: h.input.attrs({ "aria-label": "Move", "aria-valuetext": at >= end ? "End" : `Move ${moveOf(at)}` }) }),
                )),
            ),
            h.output.class("wl-count").children(at === 0 ? "Start" : at >= end ? "End" : `Move ${moveOf(at)}`),
          ),
        }),
        GameDialog(h, model, all.find(r => r.id === model.game), now),
      );
    },
  }),
});

/** The slider's last stop for the games on show. */
function limit($: { model: typeof Model.Type; queries: { wall: AsyncResult.AsyncResult<typeof Wall.Type, string> } }) {
  const { wall } = $.queries;
  return AsyncResult.isSuccess(wall) ? endOf(shownGames(wall.value.replays, $.model)) : 0;
}

export function openWall(mount: HTMLElement, credentials: Credentials) {
  mount.replaceChildren();
  const wallApp = WallNoData.pipe(Component.provide(GetWall.live(credentials)));
  Layer.launch(BrowserHost.mount(wallApp, {}, mount)).pipe(Effect.runFork);
}

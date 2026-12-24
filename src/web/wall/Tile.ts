import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Replay, squareOf } from "./replay.ts";

/** Compared by reference: a replay never changes once built. */
export const ReplayRef = Schema.declare((u: unknown): u is Replay => u instanceof Replay);

const place = Array.from({ length: 64 }, (_, s) => `translate(${(s % 8) * 100}%, ${Math.floor(s / 8) * 100}%)`);
const seat = (square: number, flipped: boolean) => place[flipped ? 63 - square : square]!;

/** A small board, with an optional reply played on it and drawn as an arrow. All 32
 *  pieces stay in the page for the whole game, so a step only moves the ones that moved. */
export const MiniBoard = <M>(h: Html.H<M>, replay: Replay, at: number, reply: string | null = null) => {
  const { flipped } = replay;
  const arrow = reply ? [squareOf(reply.slice(0, 2)), squareOf(reply.slice(2, 4))] as const : null;
  const last = arrow ?? replay.last(at);
  const point = (square: number) => {
    const s = flipped ? 63 - square : square;
    return { x: (s % 8) + 0.5, y: Math.floor(s / 8) + 0.5 };
  };
  const tip = () => {
    const a = point(arrow![0]), b = point(arrow![1]);
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const angle = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
    // Drawn along the x axis, then turned: a shaft and a head that ends on the square's centre.
    return h.g.attr("transform", `translate(${a.x} ${a.y}) rotate(${angle})`).children(
      h.path.attr("d", `M.3 -.11H${length - 0.45}V-.32L${length} 0L${length - 0.45} .32V.11H.3Z`));
  };
  return h.div.class("wl-board").children(
    last && h.i.key("from").class("wl-last").style({ transform: seat(last[0], flipped) }),
    last && h.i.key("to").class("wl-last").style({ transform: seat(last[1], flipped) }),
    (reply ? replay.after(at, reply) : replay.pieces(at)).map(p => h.i.key(p.id + "")
      .class(p.taken ? `wl-p ${p.code} is-taken` : `wl-p ${p.code}`)
      .style({ transform: seat(p.square, flipped) })),
    arrow && h.svg.key("arrow").class("wl-arrow").attrs({ viewBox: "0 0 8 8", "aria-hidden": "true" }).children(tip()),
  );
};

const TileMessage = UiSchema.TaggedEnum({ ClickedTile: {} });
const TileEvents = UiSchema.TaggedEnum({ Opened: {} });

const words = { won: "won", winning: "winning", level: "level", losing: "losing", lost: "lost", drawn: "drawn" } as const;
const letters = { won: "W", lost: "L", drawn: "D" } as const;

/**
 * One game on the wall. The parent passes a half-move already limited to the game's length,
 * so a finished game's props stop changing and it is not drawn again.
 */
export const Tile = Html.component({
  name: "WallTile",
  /** `pixels`: the width to draw a small board at. Null builds it from elements, so its pieces can slide. */
  props: Schema.Struct({ replay: ReplayRef, at: Schema.Number, pixels: Schema.NullOr(Schema.Number) }),
  model: Schema.Null,
  message: TileMessage,
  events: TileEvents,
}).make({
  init: () => null,
  update: { ClickedTile: $ => $.emit(TileEvents.Opened()) },
  view: (h) => {
    const { replay, at, pixels } = h.props;
    const standing = replay.standing(at);
    const ended = standing === "won" || standing === "lost" || standing === "drawn";
    const blunder = !ended && replay.blundering(at);
    return h.button.class("wl-tile").attrs({
      type: "button",
      "data-standing": standing,
      "data-blunder": blunder ? "" : undefined,
      "aria-label": `Game against ${replay.game.opponent}, ${words[standing]}${blunder ? ", you just blundered" : ""}`,
    }).on("click", TileMessage.ClickedTile()).children(
      pixels === null ? MiniBoard(h, replay, at)
        : h.canvas.key("drawn").class("wl-board").attrs({ width: String(pixels), height: String(pixels), "data-game": replay.id, "data-at": String(at) }),
      h.span.key("bar").class("wl-bar").children(h.i.style(pixels === null ? { transform: `scaleX(${replay.win(at) / 100})` } : { width: `${replay.win(at)}%` })),
      ended ? h.b.key("end").class("wl-end").children(letters[standing]) : null,
      blunder ? h.b.key("bad").class("wl-bad").children("??") : null,
    );
  },
});

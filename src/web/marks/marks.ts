import type { Square } from "chess.js";

/**
 * The drawn language of a replay. Pieces that move show what happened; an arrow takes; a bar holds;
 * a broken bar holds no more; a tilted piece is loose. Colour says who, never good or bad.
 */
export type Mark =
  | { readonly kind: "arrow" | "bar" | "break"; readonly from: Square; readonly to: Square; readonly by: "you" | "them" }
  | { readonly kind: "tilt"; readonly at: Square };

// Geometry in squares: the board is 8 x 8 and the middle of a square is at +.5.
interface Point { readonly x: number; readonly y: number }
const HALF = { arrow: .075, bar: .045 }, HEAD = { half: .21, length: .34 }, END = { half: .23, thick: .13 };

const n = (value: number) => Number(value.toFixed(3));
const shape = (points: readonly Point[]) => `M${points.map(p => `${n(p.x)} ${n(p.y)}`).join("L")}Z`;
const along = (a: Point, u: Point, t: number, side = 0): Point => ({ x: a.x + u.x * t - u.y * side, y: a.y + u.y * t + u.x * side });
const centre = (square: string, flip: boolean): Point => {
  const file = square.charCodeAt(0) - 97, rank = Number(square[1]);
  return flip ? { x: 7.5 - file, y: rank - .5 } : { x: file + .5, y: 8.5 - rank };
};

/** The middle line from one square to another: straight, or a knight's corner with the long leg first. */
function spine(from: string, to: string, flip: boolean, start: number, end: number) {
  const a = centre(from, flip), b = centre(to, flip), dx = b.x - a.x, dy = b.y - a.y;
  if (Math.abs(Math.round(dx * dy)) === 2) {
    const corner = Math.abs(dy) > Math.abs(dx) ? { x: a.x, y: b.y } : { x: b.x, y: a.y };
    const u = { x: Math.sign(corner.x - a.x), y: Math.sign(corner.y - a.y) }, v = { x: Math.sign(b.x - corner.x), y: Math.sign(b.y - corner.y) };
    return { points: [along(a, u, start), corner, along(b, v, -end)], u, v };
  }
  const length = Math.hypot(dx, dy), u = { x: dx / length, y: dy / length };
  return { points: [along(a, u, start), along(b, u, -end)], u, v: u };
}

/** Both edges of a band around that line. */
function band(points: readonly Point[], u: Point, v: Point, half: number) {
  const edge = (side: number) => points.map((p, i) => i === 0 ? along(p, u, 0, side) : i === points.length - 1 ? along(p, v, 0, side)
    : { x: p.x + (-u.y - v.y) * side, y: p.y + (u.x + v.x) * side });
  return [edge(half), edge(-half).reverse()] as const;
}
const near = (from: string, to: string) => Math.max(Math.abs(from.charCodeAt(0) - to.charCodeAt(0)), Math.abs(Number(from[1]) - Number(to[1]))) === 1;

/** The paths of a mark. A break has two: the stub at the guard, and the end that comes off. */
export function markPaths(mark: Exclude<Mark, { kind: "tilt" }>, flip: boolean): { origin: Point; paths: { d: string; turn?: string }[] } {
  const { kind, from, to } = mark, close = near(from, to), origin = centre(from, flip);
  if (kind === "arrow") {
    const { points, u, v } = spine(from, to, flip, close ? .18 : .36, close ? .2 : .28);
    const tip = points.at(-1)!, base = along(tip, v, -HEAD.length);
    const [left, right] = band([...points.slice(0, -1), base], u, v, HALF.arrow);
    return { origin, paths: [{ d: shape([...left, along(base, v, 0, HEAD.half), tip, along(base, v, 0, -HEAD.half), ...right]) }] };
  }
  const { points, u, v } = spine(from, to, flip, close ? .24 : .36, close ? .42 : .46);
  const tip = points.at(-1)!;
  const end = shape([along(tip, v, -END.thick / 2, END.half), along(tip, v, END.thick / 2, END.half), along(tip, v, END.thick / 2, -END.half), along(tip, v, -END.thick / 2, -END.half)]);
  if (kind === "bar") return { origin, paths: [{ d: shape(band(points, u, v, HALF.bar).flat()) + end }] };
  const start = points.at(-2)!, length = Math.hypot(tip.x - start.x, tip.y - start.y), bent = points.length === 3;
  const cut = bent ? length * .15 : length * .42, gap = Math.min(.24, length * .4);
  const stub = shape(band(bent ? [points[0]!, points[1]!] : [start, along(start, v, cut)], u, u, HALF.bar).flat());
  const loose = along(start, v, cut + gap), middle = along(loose, v, (length - cut - gap) / 2);
  return { origin, paths: [{ d: stub }, { d: shape(band([loose, tip], v, v, HALF.bar).flat()) + end,
    turn: `translate(${n(-v.y * .1)}px, ${n(v.x * .1)}px) translate(${n(middle.x)}px, ${n(middle.y)}px) rotate(24deg) translate(${n(-middle.x)}px, ${n(-middle.y)}px)` }] };
}

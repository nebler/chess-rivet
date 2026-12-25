import { Chess } from "chess.js";
import type { Color } from "../../domain/types.ts";
import { button, el } from "../games/dom.ts";
import { ahead, byWeight, type Branch, type FamilyBook, type FamilyStart } from "./book.ts";
import { familyUrl, moveNumber, positionUrl, risk } from "./words.ts";

export interface Pick {
  /** A name was chosen. */
  open(url: string): void;
  /** The side the player has at the board. */
  side(): Color;
  /** A name is pointed at: its position is shown on the board while it is. Null when nothing is any more. */
  look(moves: readonly string[] | null): void;
}
/** Names shown before the rest is asked for. Few for a first move: somebody choosing needs three or four, not forty. */
const FIRST = 4, LINES = 6;

/** `rest` in the way a book prints it, going on from the moves before it. */
function printed(before: readonly string[], rest: readonly string[]) {
  const board = new Chess();
  for (const move of before) board.move(move);
  return rest.map((move, i) => { const ply = before.length + i; return (ply % 2 ? i ? "" : moveNumber(ply) + " " : moveNumber(ply) + " ") + board.move(move).san; }).join(" ");
}

function item(name: string, moves: readonly string[], url: string, pick: Pick, ...more: Node[]) {
  const link = el("a", el("span", name), ...more);
  link.className = "lib-name";
  link.href = url;
  link.addEventListener("click", event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    pick.open(url);
  });
  // A finger has no pointing: there the tap opens it.
  link.addEventListener("pointerenter", event => { if (event.pointerType === "mouse") pick.look(moves); });
  link.addEventListener("pointerleave", event => { if (event.pointerType === "mouse") pick.look(null); });
  link.addEventListener("focus", () => { if (link.matches(":focus-visible")) pick.look(moves); });
  link.addEventListener("blur", () => pick.look(null));
  return link;
}
const small = (text: string) => { const node = el("small", text); return node; };
function family(f: FamilyStart, pick: Pick, moves: readonly string[] = f.moves, more: Node[] = []) {
  const kind = risk(f.eval, f.color), warn = small("risky");
  warn.dataset.kind = "risky";
  // Their opening is looked at from your side of the board.
  return item(f.name, moves, moves === f.moves && f.color === pick.side() ? familyUrl(f.id) : positionUrl(moves, pick.side()), pick, ...more, ...kind === "risky" || kind === "bad" ? [warn] : []);
}

/** The first names, and a button for the others. They come in alphabetical order, to find one by its name. */
function folded<T>(all: readonly T[], first: number, name: (of: T) => string, node: (of: T) => HTMLElement, what: string) {
  const list = el("div"), few = first && all.length <= first + 2 ? all : all.slice(0, first), rest = all.slice(few.length);
  list.className = "lib-names";
  list.append(...few.map(node));
  if (!rest.length) return [list];
  const more = button(`${rest.length} ${first ? "more " : ""}${what}`, () => {
    const others = [...rest].sort((a, b) => name(a).localeCompare(name(b))).map(node), second = el("div", ...others);
    second.className = "lib-names lib-others";
    more.replaceWith(second);
    others[0]!.focus({ preventScroll: true });
  });
  more.classList.add("quiet", "lib-more");
  return first ? [list, more] : [more];
}

/**
 * What this side can choose, by first move: the well-known ones that give nothing away, then a button for the others.
 * What the other side can choose is only looked up, so it waits behind one button.
 */
export function familyIndex(families: readonly FamilyStart[], pick: Pick) {
  const side = pick.side(), mine = families.filter(f => f.color === side), theirs = families.filter(f => f.color !== side);
  const groups = Map.groupBy(mine, f => f.moves[0]!), size = (move: string) => families.reduce((sum, f) => f.moves[0] === move ? sum + f.lines : sum, 0);
  const sorted = [...groups].sort(([a], [b]) => size(b) - size(a)), usual = sorted.filter(([move]) => size(move) >= 100), rare = sorted.filter(([move]) => size(move) < 100);
  const own = (f: FamilyStart) => family(f, pick, f.moves, side === "black" && f.moves.length === 2 ? [small(printed(f.moves.slice(0, 1), f.moves.slice(1)))] : []);
  const withMove = (f: FamilyStart) => family(f, pick, f.moves, [small(printed([], f.moves.slice(0, 1)))]);
  const node = el("div", ...usual.map(([move, all]) => {
    const start = item((side === "black" ? "Against " : "") + printed([], [move]), [move], positionUrl([move], side), pick);
    start.className = "lib-first";
    const known = byWeight(all, families), later = (f: FamilyStart) => Number(risk(f.eval, side) !== "sound" || all.length > FIRST + 2 && f.moves.length === 1);
    const names = [...known].sort((a, b) => later(a) - later(b));
    // The same move back is an answer too, and the one most beginners know, but in the book it is not Black's opening.
    const same = side === "black" && families.find(f => f.moves.length === 1 && f.moves[0] === move), back = move.replace(/[24]/g, rank => rank === "2" ? "7" : "5");
    const nodes = folded(names, same ? FIRST - 1 : FIRST, f => f.name, own, "openings");
    if (same) nodes[0]!.prepend(item(same.name, [move, back], positionUrl([move, back], side), pick, small(printed([move], [back]))));
    return group(el("h3", start), nodes);
  }));
  if (rare.length) node.append(group(el("h3", side === "white" ? "Rare first moves" : "Against a rare first move"), folded(byWeight(rare.flatMap(([, all]) => all), families), side === "white" ? 0 : FIRST, f => f.name, withMove, "openings")));
  node.append(group(el("h3", side === "white" ? "What Black can answer" : "What White can play"), folded(theirs, 0, f => f.name, side === "white" ? f => family(f, pick) : withMove, "openings")));
  node.className = "lib-index";
  return node;
}
function group(title: HTMLElement, nodes: Node[]) {
  return el("section", title, ...nodes);
}

/** The openings that can still come about from here. */
export function familyList(families: readonly FamilyStart[], key: string, before: readonly string[], here: string | undefined, pick: Pick) {
  const reach = byWeight(families).flatMap(f => { const rest = f.id === here ? null : ahead(f, key); return rest ? [{ f, rest }] : []; });
  if (!reach.length) return null;
  // What you can choose yourself comes before what they can make of it.
  reach.sort((a, b) => Number(b.f.color === pick.side()) - Number(a.f.color === pick.side()));
  const node = group(el("h3", reach.length > 4 ? "Openings from here" : "It can also become"),
    folded(reach, LINES, ({ f }) => f.name, ({ f, rest }) => family(f, pick, [...before, ...rest], [small(printed(before, rest))]), "openings"));
  node.dataset.count = String(reach.length);
  node.className = "lib-list";
  return node;
}

/** The named lines of an opening that go on from the board. */
export function branchList(book: FamilyBook, found: readonly Branch[], here: { name: string }, before: readonly string[], pick: Pick) {
  if (!found.length) return null;
  const node = group(el("h3", here.name === book.family.name ? "Its lines" : "Lines from here"), folded(found, LINES, b => b.label, branch => {
    const { rest } = branch, moves = rest ? [...before, ...rest] : branch.moves, more: Node[] = [small(rest ? printed(before, rest) : printed([], moves))];
    if (branch.eval !== null && Math.abs(branch.eval - 50) >= 14) { const word = small(`good for ${branch.eval > 50 ? "White" : "Black"}`); word.dataset.kind = "side"; more.push(word); }
    if (branch.lines > 1) { const count = small(`${branch.lines} lines`); count.className = "lib-count"; more.push(count); }
    return item(branch.label, moves, positionUrl(moves, pick.side()), pick, ...more);
  }, "lines"));
  node.className = "lib-list";
  return node;
}

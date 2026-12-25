import type { OpeningFamilies, OpeningFamily, OpeningFamilyLines, OpeningPosition } from "../../domain/opening.ts";
import { PATIENCE_MS, type Credentials } from "../games/api.ts";

export type Family = OpeningFamily & { eval?: number | null };
export interface Named { name: string; moves: string[]; keys: string[]; eval: number | null }
export interface FamilyBook { family: Family; lines: Named[] }

const FIRST = "rnbqkbnrpppppppp" + ".".repeat(32) + "PPPPPPPPRNBQKBNR";
const at = (square: string) => (8 - Number(square[1])) * 8 + square.charCodeAt(0) - 97;

/** The position after every move: squares and turn, enough to see that two move orders meet. The moves are known to be legal. */
export function positionKeys(moves: readonly string[]) {
  const board = [...FIRST];
  return moves.map((uci, i) => {
    const from = at(uci), to = at(uci.slice(2)), piece = board[from]!;
    if (piece.toLowerCase() === "p" && from % 8 !== to % 8 && board[to] === ".") board[from - from % 8 + to % 8] = ".";
    if (piece.toLowerCase() === "k" && Math.abs(from - to) === 2) {
      const rook = to > from ? to + 1 : to - 2;
      board[(from + to) / 2] = board[rook]!;
      board[rook] = ".";
    }
    board[to] = !uci[4] ? piece : i % 2 ? uci[4] : uci[4].toUpperCase();
    board[from] = ".";
    return board.join("") + i % 2;
  });
}

/** What is still to be played from a position to a named one, or null when it is not on the way. An empty key is the start. */
export function ahead({ moves, keys }: { moves: readonly string[]; keys: readonly string[] }, key: string) {
  const here = key ? keys.lastIndexOf(key) : -1;
  return key && here < 0 || here >= moves.length - 1 ? null : moves.slice(here + 1);
}

/** The server's book of openings. Every answer is kept while the page is open; a failed one can be asked again. */
export function openingBook(credentials: Credentials) {
  const kept = new Map<string, Promise<unknown>>(), positions = new Map<string, OpeningPosition>();
  function ask<T>(path: string, read: (reply: never) => T): Promise<T> {
    const known = kept.get(path);
    if (known) return known as Promise<T>;
    const reply = (async () => {
      const response = await fetch("/api/openings" + path, { headers: { authorization: `Bearer ${credentials.token}` }, signal: AbortSignal.timeout(PATIENCE_MS) });
      if (!response.ok) throw new Error(response.status === 404 ? "There is no opening with this address." : "The openings couldn’t be loaded.");
      return read(await response.json() as never);
    })();
    kept.set(path, reply);
    reply.catch(() => kept.delete(path));
    return reply;
  }
  return {
    families: () => ask("", ({ families }: OpeningFamilies) => families.map(family => ({ ...family as Family, keys: positionKeys(family.moves) }))),
    family: (id: string) => ask("/" + encodeURIComponent(id), ({ family, lines }: OpeningFamilyLines): FamilyBook =>
      ({ family, lines: lines.map(line => ({ ...line, keys: positionKeys(line.moves) })) })),
    at: (path: string) => ask("/at?moves=" + path, (reply: OpeningPosition) => { positions.set(path, reply); return reply; }),
    /** Already here, so the page need not wait. */
    known: (path: string) => positions.get(path),
  };
}
export type Book = ReturnType<typeof openingBook>;
export type FamilyStart = Awaited<ReturnType<Book["families"]>>[number];

/** The name without what is said already: "Sicilian Defense: Najdorf Variation" is "Najdorf Variation" on the Sicilian's page. */
export function shortName(name: string, said: string) {
  const rest = name.startsWith(said) ? name.slice(said.length).replace(/^[\s:,]+/, "") : name.includes(": ") ? name.slice(name.indexOf(": ") + 2) : name;
  return rest || name;
}

export interface Branch {
  label: string; name: string;
  /** What is still to be played from the board. Null when it comes about by other moves; then `moves` start from the beginning. */
  rest: string[] | null;
  moves: string[]; eval: number | null; lines: number;
}
/**
 * The named lines that still lie ahead, one entry per variation: the Najdorf is one entry, and its own lines
 * show up once the board is there. The ones with the most lines come first.
 * `whole`: the board shows the position `said` is the name of. Then what else has that name belongs here too,
 * however it is reached: three lines in ten start from another order of moves.
 */
export function branches(book: FamilyBook, key: string, said: string, whole: boolean): Branch[] {
  const all = whole && said === book.family.name;
  const lines = book.lines.flatMap(line => {
    const rest = ahead(line, key), below = under(line.name, said);
    if (line.name === said || !rest && (line.keys.at(-1) === key || !all && !(whole && below))) return [];
    return [{ ...line, rest, short: shortName(line.name, below ? said : book.family.name) }];
  });
  type Line = typeof lines[number];
  /** The first parts of a name, as many as it takes until one line can stand for all that begin with them. */
  const label = (short: string, parts: number) => short.split(/(?<=[:,]) /).slice(0, parts).join(" ").replace(/[:,]$/, "");
  function group(some: readonly Line[], parts: number): Branch[] {
    return [...Map.groupBy(some, line => label(line.short, parts))].flatMap(([name, own]) => {
      // On the way from here comes first, then the variation's own name, then its shortest line.
      const rank = (line: Line) => (line.rest ? 0 : 1000) + (line.short === name ? 0 : 100) + (line.rest ?? line.moves).length;
      const first = own.reduce((best, line) => rank(line) < rank(best) ? line : best), names = new Set(own.map(line => line.name)), end = first.keys.at(-1)!;
      const leadsOn = first.short === name || own.every(line => line.name === first.name || under(line.name, first.name) || ahead(line, end));
      return leadsOn ? [{ label: name, name: first.name, rest: first.rest, moves: first.moves, eval: first.eval, lines: names.size }] : group(own, parts + 1);
    });
  }
  return group(lines, 1).sort((a, b) => b.lines - a.lines || (a.rest ? 0 : 1) - (b.rest ? 0 : 1) || (a.rest ?? a.moves).length - (b.rest ?? b.moves).length || a.label.localeCompare(b.label));
}
const under = (name: string, said: string) => name.startsWith(said + ":") || name.startsWith(said + ",");

/** How much has been written about an opening, with its accepted and declined forms: the well-known ones come first. */
export function byWeight<T extends Family>(families: readonly T[], all: readonly Family[] = families) {
  const weight = new Map(families.map(f => [f.id, all.reduce((sum, other) => other === f || other.name.startsWith(f.name + " ") ? sum + other.lines : sum, 0)]));
  return [...families].sort((a, b) => weight.get(b.id)! - weight.get(a.id)! || a.name.localeCompare(b.name));
}

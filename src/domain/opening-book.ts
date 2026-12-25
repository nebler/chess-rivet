/**
 * Every named opening. Server only: the book is 660 KB and must never reach the web bundle.
 * Loaded once, when somebody first asks. Built by scripts/openings/build.mjs from the public-domain Lichess list.
 */
import { existsSync, readFileSync } from "node:fs";
import { Chess } from "chess.js";
import type { OpeningFamily } from "./opening.ts";

export interface BookLine { eco: string; name: string; moves: string[]; position: string; family: string }
/**
 * The openings a club player would name. The book splits some over several names (a London is found under three of
 * them) and gives a few odd first moves a family of their own. The first rule that fits decides.
 */
const FAMILIES: [RegExp, string][] = [
  [/London System/, "London System"],
  [/Rapport-Jobava|^Queen's Pawn Game: Barry Attack/, "Jobava London System"],
  [/Torre Attack/, "Torre Attack"],
  [/Colle System|^(Yusupov-)?Rubinstein (Opening|System)/, "Colle System"],
  [/^Queen's Pawn Game: Stonewall Attack/, "Stonewall Attack"],
  [/^Queen's Pawn Game: Veresov|Richter-Veresov/, "Veresov Attack"],
  [/Budapest Gambit/, "Budapest Gambit"],
  [/^Queen's Gambit Declined: Albin/, "Albin Countergambit"],
  [/^Queen's Gambit Declined: Chigorin Defense/, "Chigorin Defense"],
  [/^Queen's Gambit Declined: Tarrasch Defense/, "Tarrasch Defense"],
  [/Evans Gambit/, "Evans Gambit"],
  [/Scotch Gambit/, "Scotch Game"],
  [/Damiano Defense/, "Damiano Defense"],
  [/(Wayward Queen|Napoleon) Attack/, "Wayward Queen Attack"],
  [/^Vienna Gambit/, "Vienna Game"],
  [/^(King's (Knight|Pawn) Opening|Dresden Opening|Gunderam Defense)/, "King's Pawn Game"],
  [/^Zukertort Opening: Tennison/, "Scandinavian Defense"],
  [/^Zukertort Opening: Santasiere/, "Polish Opening"],
  [/^Zukertort Opening: Wade Defense, Chigorin/, "Wade Defense"],
  [/^Zukertort (Opening|Defense)/, "Réti Opening"],
  [/^Queen's Pawn, Mengarini/, "Indian Defense"],
  [/^(Lion Defense: Lion's Jaw|Czech Defense|Rat Defense: (Harmonist|Spike|Petruccioli|Antal|Balogh|Fuller))/, "Pirc Defense"],
  [/^(Robatsch Defense|Rat Defense: Accelerated Gurgenidze|Queen's Pawn Game: Modern Defense)/, "Modern Defense"],
  [/^Modern Defense: .*Pterodactyl/, "Pterodactyl Defense"],
  [/^Rat Defense: Small Center/, "French Defense"],
  [/^East Indian Defense|West Indian Defense|Anti-Grünfeld/, "King's Indian Defense"],
  [/^(Pseudo Queen's Indian Defense|Queen's Indian Accelerated|Marienbad System)/, "Queen's Indian Defense"],
  [/^Neo-Grünfeld/, "Grünfeld Defense"],
  [/^Formation/, "Hippopotamus Attack"],
];

/** "King's Gambit Accepted" is a King's Gambit. Only the Queen's Gambit Accepted and Declined are Black's own choice. */
export function bookFamily(name: string) {
  const known = FAMILIES.find(([rule]) => rule.test(name));
  if (known) return known[1];
  const family = name.split(":")[0]!.split(", ")[0]!;
  return family.startsWith("Queen's Gambit ") ? family : family.replace(/ (Accepted|Declined)$/, "");
}

export const familyId = (name: string) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Openings that Black chooses. */
const BLACK = /Defense|Lasker Simul|Slav Indian|Benko|Budapest|Albin|Blumenfeld|Latvian|Elephant|Englund|Duras|Queen's Gambit (Accepted|Declined)/;

/** Where an opening begins when its own name comes too late or in a rare order. */
const START: Record<string, string> = {
  "King's Indian Defense": "d2d4 g8f6 c2c4 g7g6",
  "Colle System": "d2d4 d7d5 g1f3 g8f6 e2e3",
  "London System": "d2d4 d7d5 c1f4",
  "Torre Attack": "d2d4 g8f6 g1f3 e7e6 c1g5",
  "Pterodactyl Defense": "e2e4 g7g6 d2d4 f8g7 g1f3 c7c5 b1c3 d8a5",
  "Réti Opening": "g1f3",
  "Veresov Attack": "d2d4 g8f6 b1c3 d7d5 c1g5",
};

function load() {
  const rows = JSON.parse(readFileSync(new URL("./opening-book.json", import.meta.url), "utf8")) as [string, string, string, string][];
  const lines = rows.map(([eco, name, moves, position]): BookLine => ({ eco, name, moves: moves.split(" "), position, family: bookFamily(name) }));
  const byPosition = new Map(lines.map(line => [line.position, line]));
  const grouped = Map.groupBy(lines, line => line.family);
  const families = new Map<string, Omit<OpeningFamily, "eval"> & { position: string }>();
  for (const [name, own] of grouped) {
    own.sort((a, b) => a.moves.length - b.moves.length || a.name.length - b.name.length);
    // "King's Gambit" itself is where the King's Gambit begins, not its shortest line.
    const first = own.find(line => line.name === name) ?? own[0]!, id = familyId(name);
    const moves = START[name]?.split(" ") ?? first.moves, board = new Chess();
    for (const uci of moves) board.move(uci);
    families.set(id, { id, name, eco: [...new Set(own.map(line => line.eco))].sort(), color: BLACK.test(name) ? "black" : "white", moves, position: board.fen().split(" ", 4).join(" "), lines: own.length });
  }
  return { lines, byPosition, grouped, families };
}

let book: ReturnType<typeof load> | undefined;
export const openingBook = () => book ??= load();

/** The last named position on the way: what the book calls the game after these positions. */
export function bookLineOf(positions: readonly string[]) {
  const { byPosition } = openingBook();
  for (let at = positions.length - 1; at > 0; at--) {
    const line = byPosition.get(positions[at]!);
    if (line) return line;
  }
  return null;
}

/**
 * What is worth saving of one position, short because there are thousands: White's win chance, the good moves
 * as [win chance, line in UCI], and the moves people are expected to play as [move, win chance, share at 1100, 1500, 1900].
 */
export type Prepared = [number | null, [number, string][], [string, number | null, ...number[]][]];

let moves: Record<string, Prepared> | undefined;
/** The numbers of scripts/openings/prepare.ts, by position (a FEN without its two counters). */
export function preparedMoves() {
  if (moves) return moves;
  const file = new URL("./opening-moves.json", import.meta.url);
  return moves = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Record<string, Prepared> : {};
}

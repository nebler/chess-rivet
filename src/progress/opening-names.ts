/**
 * The names a club player uses, by position and not by move order: 1.d4 e6 2.e4 is a French.
 * "Family: line" names a line of a family. Games are grouped by family; the line only sharpens the name.
 * Written by hand and short on purpose. Every other position of the opening book is known too, named by its
 * family and its first word only: the book has 3865 names, and games split over that many say nothing.
 * The family here is always the one the book gives the same position (tested).
 */
import { Chess } from "chess.js";
import { familyId, openingBook, type BookLine } from "../domain/opening-book.ts";

const LINES = `
e4 | King's Pawn Game
e4 e5 | King's Pawn Game
e4 e5 Nf3 | King's Pawn Game: 2.Nf3
e4 e5 Nf3 Nc6 | King's Pawn Game: 2.Nf3 Nc6
e4 e5 Qh5 | Wayward Queen Attack
e4 e5 Qf3 | Wayward Queen Attack
e4 e5 Bc4 | Bishop's Opening
e4 e5 Bc4 Nc6 | Bishop's Opening: 2...Nc6
e4 e5 Bc4 Nf6 | Bishop's Opening: 2...Nf6
e4 e5 Bc4 Nc6 Qh5 | Wayward Queen Attack
e4 e5 Bc4 Nc6 Qf3 | Wayward Queen Attack
e4 e5 Bc4 Bc5 Qh5 | Wayward Queen Attack
e4 e5 Bc4 Bc5 Qf3 | Wayward Queen Attack
e4 e5 Nc3 | Vienna Game
e4 e5 Nc3 Nf6 f4 | Vienna Game: Vienna Gambit
e4 e5 Nc3 Nc6 f4 | Vienna Game: Vienna Gambit
e4 e5 f4 | King's Gambit
e4 e5 f4 exf4 | King's Gambit: Accepted
e4 e5 f4 d5 | King's Gambit: Falkbeer Countergambit
e4 e5 f4 Bc5 | King's Gambit: Declined
e4 e5 d4 | Center Game
e4 e5 d4 exd4 c3 | Danish Gambit
e4 e5 d3 | King's Pawn Game: 2.d3
e4 e5 c3 | King's Pawn Game: 2.c3
e4 e5 Nf3 d6 | Philidor Defense
e4 e5 Nf3 d6 d4 | Philidor Defense: 3.d4
e4 e5 Nf3 d6 Bc4 | Philidor Defense: 3.Bc4
e4 e5 Nf3 Nf6 | Petrov's Defense
e4 e5 Nf3 Nf6 Nxe5 | Petrov's Defense: 3.Nxe5
e4 e5 Nf3 Nf6 Nxe5 Nc6 | Petrov's Defense: Stafford Gambit
e4 e5 Nf3 f6 | Damiano Defense
e4 e5 Nf3 d5 | Elephant Gambit
e4 e5 Nf3 f5 | Latvian Gambit
e4 e5 Nf3 Qf6 | King's Pawn Game: 2...Qf6
e4 e5 Nf3 Qe7 | King's Pawn Game: 2...Qe7
e4 e5 Nf3 Bc5 | King's Pawn Game: 2...Bc5
e4 e5 Nf3 Nc6 d4 | Scotch Game
e4 e5 Nf3 Nc6 d4 exd4 Nxd4 | Scotch Game: 4.Nxd4
e4 e5 Nf3 Nc6 d4 exd4 Bc4 | Scotch Game: Scotch Gambit
e4 e5 Nf3 Nc6 d4 exd4 c3 | Scotch Game: Göring Gambit
e4 e5 Nf3 Nc6 c3 | Ponziani Opening
e4 e5 Nf3 Nc6 Nc3 | Three Knights Opening
e4 e5 Nf3 Nc6 Nc3 Nf6 | Four Knights Game
e4 e5 Nf3 Nc6 Nc3 Nf6 Bb5 | Four Knights Game: Spanish
e4 e5 Nf3 Nc6 Nc3 Nf6 Bc4 | Four Knights Game: Italian
e4 e5 Nf3 Nc6 Nc3 Nf6 d4 | Four Knights Game: Scotch
e4 e5 Nf3 Nc6 Bb5 | Ruy Lopez
e4 e5 Nf3 Nc6 Bb5 a6 | Ruy Lopez: 3...a6
e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 | Ruy Lopez: Exchange Variation
e4 e5 Nf3 Nc6 Bb5 a6 Ba4 | Ruy Lopez: 4.Ba4
e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 | Ruy Lopez: Closed
e4 e5 Nf3 Nc6 Bb5 Nf6 | Ruy Lopez: Berlin Defense
e4 e5 Nf3 Nc6 Bb5 d6 | Ruy Lopez: 3...d6
e4 e5 Nf3 Nc6 Bb5 Bc5 | Ruy Lopez: 3...Bc5
e4 e5 Nf3 Nc6 Bb5 Nd4 | Ruy Lopez: Bird's Defense
e4 e5 Nf3 Nc6 Bb5 f5 | Ruy Lopez: 3...f5
e4 e5 Nf3 Nc6 Bc4 | Italian Game
e4 e5 Nf3 Nc6 Bc4 Bc5 | Italian Game: 3...Bc5
e4 e5 Nf3 Nc6 Bc4 Bc5 b4 | Evans Gambit
e4 e5 Nf3 Nc6 Bc4 Nf6 | Italian Game: Two Knights Defense
e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 | Italian Game: Knight Attack
e4 e5 Nf3 Nc6 Bc4 Nd4 | Italian Game: 3...Nd4
e4 e5 Nf3 Nc6 Bc4 d6 | Italian Game: 3...d6
e4 e5 Nf3 Nc6 Bc4 h6 | Italian Game: 3...h6
e4 e5 Nf3 Nc6 Bc4 Be7 | Italian Game: Hungarian Defense
e4 c5 | Sicilian Defense
e4 c5 Nf3 | Sicilian Defense: 2.Nf3
e4 c5 Nf3 d6 | Sicilian Defense: 2...d6
e4 c5 Nf3 Nc6 | Sicilian Defense: 2...Nc6
e4 c5 Nf3 e6 | Sicilian Defense: 2...e6
e4 c5 Nf3 d6 d4 cxd4 Nxd4 | Sicilian Defense: Open
e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 | Sicilian Defense: Open
e4 c5 Nf3 e6 d4 cxd4 Nxd4 | Sicilian Defense: Open
e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 | Sicilian Defense: Najdorf
e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6 | Sicilian Defense: Dragon
e4 c5 Nf3 d6 Bb5+ | Sicilian Defense: Moscow Variation
e4 c5 Nf3 Nc6 Bb5 | Sicilian Defense: Rossolimo Variation
e4 c5 c3 | Sicilian Defense: Alapin
e4 c5 Nc3 | Sicilian Defense: Closed
e4 c5 f4 | Sicilian Defense: Grand Prix Attack
e4 c5 Nc3 Nc6 f4 | Sicilian Defense: Grand Prix Attack
e4 c5 Nc3 d6 f4 | Sicilian Defense: Grand Prix Attack
e4 c5 Bc4 | Sicilian Defense: 2.Bc4
e4 c5 d4 | Sicilian Defense: 2.d4
e4 c5 d4 cxd4 c3 | Sicilian Defense: Smith-Morra Gambit
e4 c5 b4 | Sicilian Defense: Wing Gambit
e4 e6 | French Defense
e4 e6 d4 d5 | French Defense: 2.d4 d5
e4 e6 d4 d5 e5 | French Defense: Advance Variation
e4 e6 d4 d5 exd5 | French Defense: Exchange Variation
e4 e6 d4 d5 exd5 exd5 | French Defense: Exchange Variation
e4 e6 d4 d5 Nc3 | French Defense: 3.Nc3
e4 e6 d4 d5 Nc3 Bb4 | French Defense: Winawer Variation
e4 e6 d4 d5 Nc3 Nf6 | French Defense: Classical Variation
e4 e6 d4 d5 Nc3 dxe4 | French Defense: Rubinstein Variation
e4 e6 d4 d5 Nd2 | French Defense: Tarrasch Variation
e4 e6 Nf3 | French Defense: 2.Nf3
e4 c6 | Caro-Kann Defense
e4 c6 d4 d5 | Caro-Kann Defense: 2.d4 d5
e4 c6 d4 d5 e5 | Caro-Kann Defense: Advance Variation
e4 c6 d4 d5 exd5 cxd5 | Caro-Kann Defense: Exchange Variation
e4 c6 d4 d5 exd5 cxd5 c4 | Caro-Kann Defense: Panov Attack
e4 c6 d4 d5 Nc3 | Caro-Kann Defense: 3.Nc3
e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5 | Caro-Kann Defense: Classical Variation
e4 c6 d4 d5 f3 | Caro-Kann Defense: Fantasy Variation
e4 c6 Nf3 d5 Nc3 | Caro-Kann Defense: Two Knights Attack
e4 d5 | Scandinavian Defense
e4 d5 exd5 Qxd5 | Scandinavian Defense: 2...Qxd5
e4 d5 exd5 Nf6 | Scandinavian Defense: 2...Nf6
e4 d5 e5 | Scandinavian Defense: 2.e5
e4 d6 | Pirc Defense
e4 d6 d4 | Pirc Defense: 2.d4
e4 d6 d4 Nf6 | Pirc Defense: 2...Nf6
e4 d6 d4 Nf6 Nc3 | Pirc Defense: 3.Nc3
e4 d6 d4 Nf6 Nc3 g6 | Pirc Defense: 3...g6
e4 d6 d4 Nf6 Nc3 g6 f4 | Pirc Defense: Austrian Attack
e4 d6 d4 Nf6 Nc3 g6 Nf3 | Pirc Defense: Classical Variation
e4 d6 d4 Nf6 Nc3 g6 Be3 | Pirc Defense: 4.Be3
e4 d6 d4 Nf6 Nc3 g6 Bg5 | Pirc Defense: 4.Bg5
e4 d6 d4 Nf6 Bd3 | Pirc Defense: 3.Bd3
e4 d6 Nf3 | Pirc Defense: 2.Nf3
e4 d6 Bc4 | Pirc Defense: 2.Bc4
e4 d6 Nc3 | Pirc Defense: 2.Nc3
e4 g6 | Modern Defense
e4 g6 d4 Bg7 | Modern Defense: 2.d4 Bg7
e4 Nf6 | Alekhine Defense
e4 Nf6 e5 Nd5 | Alekhine Defense: 2.e5
e4 Nf6 Nc3 | Alekhine Defense: 2.Nc3
e4 Nc6 | Nimzowitsch Defense
e4 b6 | Owen Defense
d4 | Queen's Pawn Game
d4 d5 | Queen's Pawn Game
d4 d5 Nf3 | Queen's Pawn Game: 2.Nf3
d4 d5 Nf3 Nf6 | Queen's Pawn Game: 2.Nf3 Nf6
d4 d5 e3 | Queen's Pawn Game: 2.e3
d4 d5 Nc3 | Queen's Pawn Game: 2.Nc3
d4 d5 e4 | Blackmar-Diemer Gambit
d4 d5 Nc3 Nf6 Bg5 | Veresov Attack
d4 d5 Bf4 | London System: 1...d5
d4 Nf6 Bf4 | London System: 1...Nf6
d4 d5 c4 | Queen's Gambit
d4 d5 c4 e6 | Queen's Gambit Declined
d4 d5 c4 e6 Nc3 Nf6 | Queen's Gambit Declined: 3.Nc3 Nf6
d4 d5 c4 e6 Nc3 c5 | Tarrasch Defense
d4 d5 c4 e6 Nc3 Nf6 cxd5 exd5 | Queen's Gambit Declined: Exchange Variation
d4 d5 c4 c6 | Slav Defense
d4 d5 c4 c6 Nc3 Nf6 Nf3 e6 | Semi-Slav Defense
d4 d5 c4 dxc4 | Queen's Gambit Accepted
d4 d5 c4 e5 | Albin Countergambit
d4 d5 c4 Nc6 | Chigorin Defense
d4 d5 c4 Bf5 | Queen's Gambit Declined: 2...Bf5
d4 d5 c4 Nf6 | Queen's Gambit Declined: 2...Nf6
d4 d5 c4 c5 | Queen's Gambit Declined: 2...c5
d4 Nf6 | Indian Defense
d4 Nf6 Bg5 | Trompowsky Attack
d4 Nf6 c4 | Indian Defense: 2.c4
d4 Nf6 c4 e6 | Indian Defense: 2.c4 e6
d4 Nf6 c4 e6 g3 | Catalan Opening
d4 Nf6 c4 e6 Nc3 Bb4 | Nimzo-Indian Defense
d4 Nf6 c4 e6 Nf3 b6 | Queen's Indian Defense
d4 Nf6 c4 e6 Nf3 Bb4+ | Bogo-Indian Defense
d4 Nf6 c4 c5 | Benoni Defense
d4 Nf6 c4 c5 d5 b5 | Benko Gambit
d4 Nf6 c4 e5 | Budapest Gambit
d4 Nf6 c4 d6 | Old Indian Defense
d4 Nf6 c4 g6 | King's Indian Defense
d4 Nf6 c4 g6 Nc3 Bg7 e4 d6 | King's Indian Defense: Main Line
d4 Nf6 c4 g6 Nc3 d5 | Grünfeld Defense
d4 e5 | Englund Gambit
d4 e5 dxe5 Nc6 | Englund Gambit: 2.dxe5 Nc6
d4 e5 dxe5 Nc6 Nf3 Qe7 | Englund Gambit: Main Line
d4 e5 dxe5 d6 | Englund Gambit: 2...d6
d4 c5 | Benoni Defense
d4 c5 d5 | Benoni Defense: 2.d5
d4 c5 dxc5 | Benoni Defense: 2.dxc5
d4 f5 | Dutch Defense
d4 e6 | Horwitz Defense
d4 d6 | Queen's Pawn Game: 1...d6
d4 g6 | Modern Defense
d4 c6 | Queen's Pawn Game: 1...c6
d4 b6 | English Defense
d4 Nc6 | Mikenas Defense
c4 | English Opening
c4 e5 | English Opening: 1...e5
c4 c5 | English Opening: 1...c5
c4 Nf6 | English Opening: 1...Nf6
c4 e6 | English Opening: 1...e6
Nf3 | Réti Opening
Nf3 d5 | Réti Opening: 1...d5
Nf3 Nf6 | Réti Opening: 1...Nf6
Nf3 d5 g3 | King's Indian Attack
Nf3 Nf6 g3 | King's Indian Attack
b3 | Nimzo-Larsen Attack
f4 | Bird Opening
g3 | Hungarian Opening
Nc3 | Van Geet Opening
e3 | Van't Kruijs Opening
b4 | Polish Opening
g4 | Grob Opening
d3 | Mieses Opening
c3 | Saragossa Opening
`;

/** The part of a FEN that makes two positions the same, however they came about. */
export const positionOf = (fen: string) => fen.split(" ", 4).join(" ");

export const BY_HAND = new Map(LINES.trim().split("\n").map(line => {
  const [moves, name] = line.split(" | ") as [string, string];
  const board = new Chess();
  for (const san of moves.split(" ")) board.move(san);
  return [positionOf(board.fen()), name] as const;
}));

/** "Queen's Pawn Game: Torre Attack, Gossip Variation" is a "Torre Attack: Gossip Variation". */
function short({ name, family }: BookLine) {
  const [head, rest = ""] = name.split(": ") as [string, string?], own = head.split(", ")[0]!, variant = / (Accepted|Declined)$/.exec(own)?.[1];
  const parts = rest.split(", ").filter(part => part && !/^with /.test(part));
  if (own === family) return parts.length ? family + ": " + parts[0] : family;
  if (variant && own.startsWith(family)) return family + ": " + (variant === "Declined" ? variant : parts[0] ?? variant);
  // The line names the opening somewhere else: "Italian Game: Evans Gambit Accepted, Lasker Defense".
  const key = family.replace(/ (System|Attack|Game|Gambit|Defense|Opening)$/, ""), left = parts.filter(part => !part.includes(key));
  if (parts.length > left.length) return left.length ? family + ": " + left[0] : family;
  return family + ": " + (parts[0] ?? own);
}

export function nameAt(position: string) {
  const line = openingBook().byPosition.get(position);
  return BY_HAND.get(position) ?? (line ? short(line) : null);
}

/** Waiting names: the players have not shown yet what they are up to, so a set-up may still name the game. */
/** The King's Indian can still become a Grünfeld, and 1.d4 Nf6 2.Nf3 b6 a London. */
const OPEN = /^(King's Indian Defense|Queen's Indian Defense|Queen's Pawn Game|Indian Defense|Horwitz|Modern|English|Mikenas|Wade|Réti|Old Indian|Hungarian|Van't Kruijs|Mieses|Colle System)/;

const standing = (position: string) => {
  const squares = position.split(" ")[0]!.replace(/\d/g, n => ".".repeat(+n)).split("/");
  return (square: string) => squares[8 - +square[1]!]![square.charCodeAt(0) - 97];
};

/** Set-ups that are reached in dozens of move orders, told by where the pieces stand. */
function setUp(on: ReturnType<typeof standing>, c4: boolean, at: number): string | null {
  if (on("d4") !== "P" || on("e4") === "P") return null;
  if (on("c4") === "P") {
    const indian = on("f6") === "n" && on("g6") === "p";
    if (indian) return on("d5") === "p" ? "Grünfeld Defense" : on("d7") === "p" || on("d6") === "p" ? "King's Indian Defense" : null;
    // 1.d4 Nf6 2.Nf3 d5 3.e3 e6 4.c4 is a Queen's Gambit that the book has no name for. Later than this c4 is just a move.
    if (at > 10 || on("d5") !== "p") return null;
    return on("e6") === "p" ? on("c6") === "p" ? "Semi-Slav Defense" : "Queen's Gambit Declined" : on("c6") === "p" ? "Slav Defense" : null;
  }
  // Once White has played c4 the game is no London or Colle any more, even when that pawn is gone again.
  if (c4) return null;
  if (on("f4") === "B") return on("c3") === "N" ? "Jobava London System" : "London System";
  if (on("f4") === "P" && on("e3") === "P") return "Stonewall Attack";
  if (on("g5") === "B" && on("f3") === "N" && on("c3") !== "N") return "Torre Attack";
  return on("e3") === "P" && on("f3") === "N" && on("d3") === "B" ? "Colle System" : null;
}

export const familyOf = (name: string) => name.split(":")[0]!;

/** Every named position of a game in order. The last family is the opening the game became. */
export function namesOf(positions: readonly string[]) {
  const named: { at: number; name: string }[] = [];
  let c4 = false;
  for (let at = 1; at < positions.length; at++) {
    const current = named.at(-1)?.name, on = standing(positions[at]!);
    const name = nameAt(positions[at]!) ?? (!current || OPEN.test(current) ? setUp(on, c4, at) : null);
    c4 ||= on("c4") === "P";
    if (name && name !== current) named.push({ at, name });
  }
  return named;
}

/** The opening of a whole game as the Openings page calls it, with its address there. Null for a set-up position or no moves. */
export function openingOfGame(pgn: string): { name: string; family: string; moves: string[] } | null {
  const board = new Chess();
  try { board.loadPgn(pgn); } catch { return null; }
  const moves = board.history({ verbose: true }).slice(0, 16);
  if (!moves.length || positionOf(moves[0]!.before) !== positionOf(new Chess().fen())) return null;
  const named = namesOf([moves[0]!.before, ...moves.map(m => m.after)].map(positionOf)).at(-1);
  return named ? { name: named.name, family: familyId(familyOf(named.name)), moves: moves.slice(0, named.at).map(m => m.lan) } : null;
}

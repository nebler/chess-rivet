// A made-up reply of GET /api/players/:player/openings, built from real lines so that every claim on the page can be checked on the board.
import { Chess } from "chess.js";
import { bookLineOf, familyId, openingBook } from "../../src/domain/opening-book.ts";

const line = text => { const board = new Chess(); const moves = text.split(" ").map(san => { const m = board.move(san); return { san: m.san, uci: m.lan }; }); return { moves, fen: board.fen() }; };
const at = (fen, san) => { const m = new Chess(fen).move(san); return { san: m.san, uci: m.lan }; };
const opening = (id, name, color, text, [wins, draws, losses], verdict, extra = {}) => {
  const games = wins + draws + losses;
  return { id, name, family: null, color, ...line(text), games, wins, draws, losses, score: (wins + draws / 2) / games, expected: .5, leaves: 50, usual: 50, verdict, leak: null,
    gameIds: Array.from({ length: games }, (_, i) => `chesscom:live/${id}-${i}`), ...extra };
};
const leak = (id, text, played, better, reached, times, cost, replyLine, bestLine, more = {}) => {
  const { moves, fen } = line(text);
  return { ply: moves.length, moves, fen, played: at(fen, played), better: at(fen, better), reached, times, cost, gameId: `chesscom:live/${id}-1`, replyLine: replyLine.split(" "), bestLine: bestLine.split(" "), ...more };
};
export const report = {
  selection: "blitz", games: 97, skipped: 3,
  openings: [
    opening("englund", "Englund Gambit", "white", "d4 e5", [3, 0, 8], "weak", { leaves: 38, usual: 52,
      leak: leak("englund", "d4 e5 dxe5 Nc6 Nf3 Qe7 Bf4 Qb4+ Bd2 Qxb2", "Bc3", "Nc3", 7, 5, 62, "Bb4 Qd2 Bxc3 Qxc3 Qc1#", "Nc3 Bb4 Rb1 Qa3 Rb3", { momentId: "m-englund" }) }),
    opening("pirc", "Pirc Defense", "black", "e4 d6 d4 Nf6 Nc3 g6", [6, 1, 11], "weak", { family: "pirc-defense", leaves: 41, usual: 49,
      leak: leak("pirc", "e4 d6 d4 Nf6 Nc3 g6 e5", "Ng4", "dxe5", 6, 4, 14, "h3 Nh6 Bxh6 Bxh6", "dxe5 dxe5 Qxd1+ Kxd1 Ng4") }),
    opening("benoni", "Old Benoni Defense", "white", "d4 c5 d5", [1, 0, 5], "unlucky"),
    opening("kid", "King’s Indian Defense", "black", "d4 Nf6 c4 g6", [3, 1, 6], "unlucky"),
    opening("london", "London System", "white", "d4 d5 Bf4", [14, 2, 5], "strong"),
    opening("queens-pawn", "Queen’s Pawn Game", "white", "d4 d5 Nf3", [8, 1, 7], "fine"),
    opening("scandinavian", "Scandinavian Defense", "white", "e4 d5", [1, 0, 3], "few"),
    opening("vienna", "Vienna Game", "black", "e4 e5 Nc3", [2, 0, 1], "few"),
    opening("italian", "Italian Game", "black", "e4 e5 Nf3 Nc6 Bc4", [3, 1, 3], "fine"),
  ],
};
/** The list of games, as the game review serves it. Only what the page reads. */
export const games = { total: 1, reviewed: 1, calibration: "", games: report.openings.flatMap((o, n) => o.gameIds.map((gameId, i) => ({ gameId, color: o.color,
  playedAt: 1798000000 - (n * 40 + i) * 90000, opponent: "guest" + (n * 40 + i), opponentRating: 480 + i, myRating: 470, ratingDelta: 8, timeClass: "blitz",
  opening: o.name, accuracy: 70, blunders: 1, mistakes: 2, estimatedRating: null, result: i < o.losses ? "loss" : i < o.losses + o.draws ? "draw" : "win" }))) };

/** The real book with made-up numbers: GET /api/openings, /api/openings/:family and /api/openings/at. Null when there is no such thing. */
const plain = fen => fen.split(" ", 4).join(" ");
const EVAL = { "g2g4": 39, "e2e4.e7e5.g1f3.f7f6": 69, "d2d4.e7e5": 62 };
export function book(url) {
  const { families, grouped } = openingBook(), path = url.pathname.slice("/api/openings".length), weigh = moves => EVAL[moves.join(".")] ?? 51;
  if (!path) return { families: [...families.values()].map(f => ({ ...f, eval: weigh(f.moves) })) };
  if (path !== "/at") {
    const family = families.get(path.slice(1));
    return family ? { family, lines: grouped.get(family.name).map(({ name, eco, moves }) => ({ name, eco, moves, eval: weigh(moves) })) } : null;
  }
  const moves = (url.searchParams.get("moves") ?? "").split(".").filter(Boolean), board = new Chess(), positions = [plain(board.fen())];
  for (const uci of moves) { board.move(uci); positions.push(plain(board.fen())); }
  const line = bookLineOf(positions), legal = board.moves({ verbose: true }), white = weigh(moves);
  // The first legal move is good, the second is what people play, the third is what they lose with.
  const [good, usual, slip] = legal, follow = new Chess(board.fen()), steps = [];
  if (good) { steps.push(follow.move(good.lan).san); while (steps.length < 3 && !follow.isGameOver()) steps.push(follow.move(follow.moves()[0]).san); }
  const human = [usual && { uci: usual.lan, san: usual.san, share: 50, eval: white }, slip && { uci: slip.lan, san: slip.san, share: 25, eval: board.turn() === "w" ? white - 20 : white + 20 }].filter(Boolean);
  return { name: line?.name ?? null, eco: line?.eco ?? null, family: line ? familyId(line.family) : null, fen: board.fen(), eval: white,
    best: good ? [{ uci: good.lan, san: good.san, eval: white, line: steps }] : [], human: [1100, 1500, 1900].map(level => ({ level, moves: level === 1900 ? human.slice(0, 1) : human })) };
}

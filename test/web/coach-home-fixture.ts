// Mock games for the Coach home: a ~500 blitz London player. Each game holds one kind of evidence.
// No account data. Verification confirms every claim except the ones listed in `rejected`.
import type { GameOutcome } from "../../src/domain/types.ts";
const fen = (f: string, moves: string) => '[SetUp "1"]\n[FEN "' + f + '"]\n\n' + moves + " *";
const game = (gameId: string, pgnHash: string, extra: { pgn: string; result?: GameOutcome; opponent: string }) => ({
  gameId,
  provider: "chesscom",
  pgnHash,
  color: "white" as const,
  timeClass: "blitz" as const,
  rated: true,
  result: "loss" as GameOutcome,
  ...extra,
});
export const homeGames = {
  // A London game where Black strikes in the centre: a real position, never a measured miss.
  london: game("london", "c0ffee", {
    result: "win",
    opponent: "Rook",
    pgn: "1. d4 d5 2. Bf4 Nc6 3. e3 f6 4. Ne2 a6 5. h3 a5 6. g4 e5 7. Bg3 *",
  }),
  // Far ahead, and the last move left no legal reply: stalemate.
  stalemate: game("stale", "abcdef", {
    result: "draw",
    opponent: "Bishop",
    pgn: fen("7k/5Q2/4K3/8/8/8/8/8 w - - 0 1", "1. Kf6"),
  }),
  // A forking check that was available and not played.
  fork: game("fork", "abcde0", {
    opponent: "Knight",
    pgn: fen("r3k2r/ppp2ppp/8/3N4/8/8/PPP2PPP/R3K2R w KQkq - 0 15", "15. Kd2 a6"),
  }),
  // A piece moved where it could be taken.
  loose: game("loose", "abcde1", { opponent: "Pawn", pgn: "1. e4 e5 2. Nf3 Nc6 3. Ba6 bxa6 *" }),
  // Rook endings with a passed pawn.
  hold: game("hold", "abcde3", {
    result: "draw",
    opponent: "Queen",
    pgn: fen("8/8/6k1/8/p7/8/5PPP/1R4K1 w - - 0 1", "1. Rb7 a3"),
  }),
};

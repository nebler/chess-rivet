import { Chess } from "chess.js";
import { buildGameSheet } from "../../src/domain/game-sheet.ts";
import { reviewGame } from "../../src/server/analysis/review-game.ts";
import { reviewIndex } from "../../src/server/analysis/review.ts";

// Feed the production grader a deterministic scan. Saved moments override the
// neutral scores, as they do when a real game is opened in the browser.
export async function reviewFixture(records) {
  const entries = [];
  for (const record of records) {
    const { game, moments } = record;
    const board = new Chess();
    board.loadPgn(game.pgn);
    const moves = board.history({ verbose: true });
    const scan = {};
    for (const [ply, move] of moves.entries()) {
      scan["ply:" + ply] = { fen: move.before, eval: { cp: 0, mate: false, pv: [move.lan] } };
    }
    const last = board.moves({ verbose: true })[0];
    scan["ply:" + moves.length] = { fen: board.fen(), eval: { cp: 0, mate: false, pv: last ? [last.lan] : [] } };
    const sheet = buildGameSheet({ pgn: game.pgn, color: game.color, scan, moments, revision: "fixture" });
    if (!sheet) throw Error("Incomplete fixture for " + game.gameId);
    const result = await reviewGame(game, sheet);
    record.summary = result.summary;
    record.timeline ??= [];
    entries.push({ game, state: { state: "done", result } });
  }
  return {
    index: reviewIndex(entries),
    game: id => entries.find(entry => entry.game.gameId === id)?.state,
  };
}

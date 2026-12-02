import { createHash } from "node:crypto";
import { Chess } from "chess.js";
import { computeNemesisUpdate, type CurrentNemesisFiles } from "../../src/actors/nemesis/update.ts";
import { BankStore } from "../../src/actors/bank/store.ts";
import { migrateBankSchema } from "../../src/actors/bank/schema.ts";
import { DEFAULT_ANALYSIS_PROFILE, type Color, type GameInsight, type ImportedGame, type MomentMotif, type MomentRecord } from "../../src/domain/types.ts";
import { open } from "../../test/drill/sqlite.ts";

export const profile = DEFAULT_ANALYSIS_PROFILE;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const day = 86_400_000;
const opponents = ["ranka84", "rookandriver", "silva_chess", "anika_plays_rapid", "castlelong", "nightonb7", "petervoss", "bishoponthelongdiagonal"];

const scenarios = [
  { before: "e4 e5 Bc4 Nc6 Qh5", played: "Nf6", best: "g6", reply: "Qxf7#", rest: "", motif: "mateIn1",
    opening: "Bishop's Opening", explanation: "You played Nf6 and allowed Qxf7#. g6 attacks the queen and blocks its route to f7." },
  { before: "e4 e5 Bc4 Nf6 Qh5", played: "Nc6", best: "Nxh5", reply: "Qxf7#", rest: "", motif: "hangingPiece",
    opening: "Bishop's Opening", explanation: "You played Nc6. Nxh5 would have taken the undefended queen." },
  { before: "e4 e5 Nf3 Nc6 Bc4 Nd4", played: "Nxe5", best: "O-O", reply: "Qg5", rest: "Nxf7 Qxg2 Rf1 Qxe4+ Be2 Nf3#", motif: "hangingPiece",
    opening: "Italian Game: Blackburne Shilling Gambit", explanation: "You played Nxe5. Qg5 attacks both your knight and g2. Castling would have kept your king safe." },
  { before: "d4 d5 c4 e6 Nc3 Nf6 Bg5 Nbd7 cxd5 exd5", played: "Nxd5", best: "e3", reply: "Nxd5", rest: "Bxd8 Bb4+ Qd2 Bxd2+ Kxd2 Kxd8", motif: "pin",
    opening: "Queen's Gambit Declined: Orthodox Defense", explanation: "You played Nxd5. The knight on f6 can move because Bb4+ comes with check after Bxd8." },
  { before: "e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Na5 Bb5+ c6 dxc6 bxc6", played: "Ba4", best: "Be2", reply: "h6", rest: "Nf3 e4", motif: "hangingPiece",
    opening: "Italian Game: Two Knights Defense", explanation: "You played Ba4 and left your pieces without support. Be2 keeps the bishop close to the kingside." },
  { before: "e4 e5 Qh5 Nc6 Bc4 Nf6", played: "Qf3", best: "Qxf7#", reply: "Nd4", rest: "Qd1", motif: "mateIn1",
    opening: "Wayward Queen Attack", explanation: "You played Qf3. Qxf7# would have ended the game immediately." },
] as const;

export const asStep = (move: ReturnType<Chess["move"]>) =>
  ({ uci: move.lan, san: move.san, from: move.from, to: move.to, fen: move.after });

const positions = scenarios.map((example) => {
  const board = new Chess();
  for (const move of example.before.split(" ")) board.move(move);
  const fen = board.fen();
  const color: Color = board.turn() === "w" ? "white" : "black";
  const ply = board.history().length;
  const moveNumber = board.moveNumber();
  const best = new Chess(fen).move(example.best);
  const played = board.move(example.played);
  const reply = board.move(example.reply);
  if (example.rest) for (const move of example.rest.split(" ")) board.move(move);
  return { example, board, fen, color, ply, moveNumber, best, played, reply };
});

function makeExample(player: string, index: number, now: number) {
  const { example, board, fen, color, ply, moveNumber, best, played, reply } = positions[index % positions.length]!;
  const opponent = opponents[index % opponents.length]!;
  const loss = board.isCheckmate() || index % 13 < 7;
  const result = loss ? "loss" : index % 13 === 7 ? "draw" : "win";
  const whiteWon = (result === "win") === (color === "white");
  const score = result === "draw" ? "1/2-1/2" : whiteWon ? "1-0" : "0-1";
  board.setHeader("White", color === "white" ? player : opponent);
  board.setHeader("Black", color === "black" ? player : opponent);
  board.setHeader("Result", score);
  board.setHeader("Opening", example.opening);

  board.setHeader("Round", String(index + 1));
  const pgn = board.pgn();
  const gameId = `chesscom:live/${190000000000 + index}`;
  const game: ImportedGame = {
    gameId, pgn, pgnHash: hash(pgn), provider: "chesscom", externalId: `live/${190000000000 + index}`,
    playedAt: Math.floor((now - index * (player === "rapid30" ? 1.8 * day : 10_800_000)) / 1000),
    color, result, termination: board.isCheckmate() ? "checkmated" : result === "draw" ? "agreed" : result === "win" ? "won" : "resigned",
    rated: true, timeControl: index % 3 ? "600" : "900+10", timeClass: "rapid",
    myRating: 1014 - index % 120, opponentRating: 958 + (index * 27) % 161, opponent, opening: example.opening, url: "",
  };

  const motif: ReadonlyArray<MomentMotif> = [example.motif];
  const beforeWin = 54 + index % 29;
  const afterWin = 3 + index % 25;
  const situation = index % scenarios.length;
  const kind = situation === 1 || situation === 5 ? "missed-tactic" : "blunder";
  const moment: MomentRecord = {
    momentId: `${gameId}:ply:${ply}`, revisionId: `${game.pgnHash}:${profile.profileId}`,
    gameId, pgnHash: game.pgnHash, profileId: profile.profileId, ply, moveNumber,
    kind, tags: [kind], patternKey: `${kind}:${example.motif}`,
    motif, side: index % scenarios.length === 0 || index % scenarios.length === 2 ? "defend" : "attack", phase: "opening",
    beforeWin, afterWin, drop: beforeWin - afterWin, fen, playedUci: played.lan, playedSan: played.san,
    bestUci: best.lan, bestSan: best.san,
    evidence: { bestLine: [asStep(best)], punishLine: [asStep(reply)], explanation: [example.explanation],
      classifierVersion: "dev-seed", cpBefore: 144, cpAfter: -318, mateBefore: best.san.endsWith("#") ? 1 : null,
      mateAfter: reply.san.endsWith("#") ? -1 : null, tacticalLesson: true },
  };
  const moments = index === 0 || index % 11 > 1 ? [moment] : [];
  const insights: GameInsight[] = moments.length
    ? [{ kind: "moment", explanation: example.explanation, ply }]
    : [{ kind: "game-summary", explanation: game.result === "win"
      ? "You won after developing both knights and getting your bishop into play."
      : "This game ended in the opening. Review your opponent’s checks before committing to a move." }];
  return { game, moments, insights, totalSteps: board.history().length };
}

export async function seed(file: string, player: string, count: number) {
  const sql = open(file);
  const bank = new BankStore(sql);
  const now = Date.now();
  let current: CurrentNemesisFiles = { "weaknesses.json": null, "openings.json": null, "style.json": null, "README.md": null };
  const history: { oid: string; parents: string[]; message: string; files: CurrentNemesisFiles }[] = [];
  try {
    await sql.execute("PRAGMA journal_mode = WAL");
    await sql.execute("PRAGMA synchronous = NORMAL");
    await migrateBankSchema(sql);
    await bank.ensureConfig({ account: player, profileId: profile.profileId, autoReview: false, pollIntervalMs: day, now });
    for (let index = count - 1; index >= 0; index--) {
      const { game, moments, insights, totalSteps } = makeExample(player, index, now);
      const reviewAt = game.playedAt * 1000 + 1_000;
      await bank.importGame(game, profile.profileId, reviewAt);
      const claim = await bank.claimReviewSlice({ gameId: game.gameId, profileId: profile.profileId, now, leaseMs: 1 });
      if (!claim) throw new Error(`Could not claim seed game ${game.gameId}`);
      const key = { gameId: game.gameId, pgnHash: game.pgnHash, profileId: profile.profileId, fence: claim.review.fence };
      if (!await bank.commitReviewMoments({ ...key, moments, insights, totalSteps, now: reviewAt, leaseUntil: now + 1 })) {
        throw new Error(`Could not write seed review ${game.gameId}`);
      }
      const { pgn, ...metadata } = game;
      const update = computeNemesisUpdate({
        playerId: player, gameId: game.gameId, profileVersion: profile.profileVersion, pgnHash: game.pgnHash, current,
        durableGameReceipts: true,
        momentSummaries: moments.map((moment) => ({ ...game, ...moment })),
        gameMeta: { ...metadata, insights, ...(index < 30 && { pgn }) },
      });
      const oid = hash(`dev:${player}:${game.gameId}`);
      const parent = history[0]?.oid;
      current = update.files;
      history.unshift({ oid, message: update.message, parents: parent ? [parent] : [], files: current });
      history.splice(8);
      if (!await bank.commitNemesisResult({ ...key, commitHash: oid, now: reviewAt + 1 })) {
        throw new Error(`Could not finalize seed review ${game.gameId}`);
      }
    }
    const counts = await bank.getCounts();
    if (counts.games !== count || counts.reviewsCompleted !== count) {
      throw new Error(`Seeded ${counts.reviewsCompleted} of ${count} review records for ${player}`);
    }
    return { sql, bank, history };
  } catch (error) {
    await sql.close();
    throw error;
  }
}

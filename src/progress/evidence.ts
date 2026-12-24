import { passPosition } from "../domain/threats.ts";
import { Chess, type Square } from "chess.js";
import { isCounted, type GameSheet } from "../domain/game-sheet.ts";

export type Chance = {
  ply: number; moveNumber: number; san: string;
  theme: "hangingPiece" | "mateIn1";
  task: "save" | "take" | "mate";
  handled: boolean;
};

// Use only positions with direct evidence on the board. A clean game alone
// never implies that the player saw a threat. Keep attack and defence apart.
export type Warm = { start: string; fen: string; from: string; to: string; san: string; targets: string[] };
export function opportunities(sheet: GameSheet, warm: Warm[] = [], hangs = new Set<number>()): Chance[] {
  const chances: Chance[] = [];
  const us = sheet.owner === "white" ? "w" : "b";
  const them = us === "w" ? "b" : "w";
  for (const move of sheet.moves) {
    if (move.color !== sheet.owner) continue;
    const { ply, moveNumber, san, matched } = move;
    const before = sheet.positions[ply]!, after = sheet.positions[ply + 1]!;
    const missed = isCounted(move.grade);
    const add = (task: Chance["task"], handled: boolean) => {
      chances.push({ ply, moveNumber, san, task, handled, theme: task === "mate" ? "mateIn1" : "hangingPiece" });
    };
    if (san.endsWith("#") || (before.mate === 1 && missed)) add("mate", san.endsWith("#"));
    const root = new Chess(before.fen);
    const last = sheet.moves[ply - 1];
    if (last && warm.length < 3 && !root.inCheck()) {
      const to = last.uci.slice(2, 4) as Square;
      const targets = (["n", "b", "r", "q"] as const).flatMap(type => root.findPiece({ color: us, type }))
        .filter(square => root.attackers(square, them).includes(to));
      if (targets.length) warm.push({ start: sheet.positions[ply - 1]!.fen, fen: before.fen, from: last.uci.slice(0, 2), to, san: last.san, targets });
    }
    const loose = (board: Chess, target: Square, side: "w" | "b") => {
      const victim = board.get(target);
      return victim?.color === side && "nbrq".includes(victim.type) && !board.isAttacked(target, side);
    };
    // These are legal engine moves from the same sheet used by Review.
    const best = before.pv[0];
    if (!best) continue;
    const take = best.slice(2, 4) as Square;
    // Exclude routine recaptures, where an exchange can look like free material.
    const exchange = last?.san.includes("x") && last.uci.slice(2, 4) === take;
    // A different piece may have captured the same target. If that move
    // lost material elsewhere, it is not evidence that the target was missed.
    if (!exchange && loose(root, take, them) && (matched || (missed && move.uci.slice(2, 4) !== take))) add("take", matched);
    const reply = after.pv[0]?.slice(2, 4) as Square | undefined;
    if (missed && reply) {
      const child = new Chess(after.fen);
      if (!child.isGameOver() && loose(child, reply, us)) hangs.add(ply);
    }
    // Require the very same chance on both sides of the comparison. The
    // best move saves an already attacked piece, and a miss leaves that
    // piece available for the opponent’s immediate reply.
    const from = best.slice(0, 2) as Square;
    if (!matched && !(missed && reply === from && hangs.has(ply))) continue;
    if (!loose(root, from, us) || !root.isAttacked(from, them)) continue;
    const pass = passPosition(root);
    if (!pass?.moves({ verbose: true }).some(m => m.to === from && m.captured)) continue;
    root.move(best);
    if (!root.isAttacked(take, them)) add("save", matched);
  }
  return chances;
}

export type EvidenceGame = { gameId: string; at: number; opponent: string; chances: Chance[]; hanging: number };
export function evidence(games: EvidenceGame[], trained: { theme: string; startedAt: number }[], limit: number) {
  function sample(group: EvidenceGame[]) {
    return { games: group.length, count: group.reduce((n, game) => n + game.hanging, 0) };
  }
  const windows = [...new Set([10, limit])].map(size => ({
    size, latest: sample(games.slice(0, size)), prior: sample(games.slice(size, 2 * size)),
  }));
  const cases = games.flatMap(({ gameId, at, opponent, chances }) =>
    chances.map(c => ({ ...c, gameId, at, opponent })));
  const examples = trained.flatMap(({ theme, startedAt }) => {
    const second = Math.floor(startedAt / 1000);
    return (["save", "take", "mate"] as const).flatMap(task => {
      const relevant = cases.filter(c => c.theme === theme && c.task === task);
      const original = relevant.find(c => !c.handled && c.at < second);
      const later = relevant.filter(c => c.at > second);
      if (!original || !later.length) return [];
      return [{ original, later: later[0]!, opportunities: later.length, handled: later.filter(c => c.handled).length }];
    });
  });
  return { windows, examples };
}

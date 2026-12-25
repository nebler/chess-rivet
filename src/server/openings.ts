import { Chess } from "chess.js";
import { createHash } from "node:crypto";
import { bookLineOf, familyId, openingBook, preparedMoves, type Prepared } from "../domain/opening-book.ts";
import type { OpeningFamilies, OpeningFamily, OpeningFamilyLines, OpeningPosition } from "../domain/opening.ts";
import { maiaPolicy } from "../engines/maia.ts";
import { analysisEngine, winChance, type Line } from "./analysis/engine.ts";
import { engineStamp, readCached, storeCached } from "./analysis/game-cache.ts";

/** Moves in one address. The longest named line has 36. */
const MAX_MOVES = 60;
export const HUMAN_LEVELS = [1100, 1500, 1900] as const;
/** How long to look at a position, and at the answers people are expected to give. */
export const NODES = 75_000, ANSWER_NODES = 25_000;
/** A move this much win chance below the best one is no advice. */
const NEARLY = 4;
/** Rarer moves are noise of the model. */
const RARE = 4;

type Policy = (position: string, level: number) => Promise<ReadonlyMap<string, number>>;

const plain = (fen: string) => fen.split(" ", 4).join(" ");
const model: Policy = (position, level) => maiaPolicy(position, level, 5000, new AbortController().signal);

/** The engine writes castling as the king's move, the model as king takes rook. */
function castled(board: Chess, uci: string) {
  const to = ({ e1h1: "e1g1", e1a1: "e1c1", e8h8: "e8g8", e8a8: "e8c8" } as Record<string, string>)[uci];
  return to && board.get(uci.slice(0, 2) as "e1")?.type === "k" ? to : uci;
}

export async function prepare(fen: string, policy = model, background = false): Promise<Prepared> {
  const board = new Chess(fen);
  if (board.isGameOver()) return [board.isCheckmate() ? board.turn() === "w" ? 0 : 100 : 50, [], []];
  const white = (cp: number) => Math.round(board.turn() === "w" ? winChance(cp) : 100 - winChance(cp));
  const lines = await analysisEngine.analyse(fen, { multiPv: 3, nodes: NODES, background: () => background });
  const top = lines[0], good = lines.filter(line => winChance(top!.cp) - winChance(line.cp) <= NEARLY);
  const shares = new Map<string, number[]>();
  for (const [i, level] of HUMAN_LEVELS.entries()) for (const [move, share] of await policy("fen " + fen, level)) {
    const uci = castled(board, move), of = shares.get(uci) ?? HUMAN_LEVELS.map(() => 0);
    of[i] = Math.round(100 * share);
    shares.set(uci, of);
  }
  const common = [...shares].filter(([, of]) => of.some(share => share >= RARE)).sort((a, b) => Math.max(...b[1]) - Math.max(...a[1])).slice(0, 6);
  // What an expected move is worth: from the first search when it was among the best, else looked at by itself.
  const worth = new Map(lines.map(line => [line.move, line.cp])), rest = common.map(([uci]) => uci).filter(uci => !worth.has(uci));
  if (rest.length) for (const line of await analysisEngine.analyse(fen, { multiPv: rest.length, nodes: ANSWER_NODES, searchMoves: rest, background: () => background }))
    worth.set(line.move, Math.min(line.cp, top!.cp));
  return [
    top ? white(top.cp) : null, good.map(line => [white(line.cp), line.pv.slice(0, 6).join(" ")]),
    common.map(([uci, of]) => [uci, worth.has(uci) ? white(worth.get(uci)!) : null, ...of]),
  ];
}

const asked = new Map<string, Promise<Prepared>>();
/** From the prepared file, else from disk, else worked out now. Two people who ask the same thing share the work. */
function valueOf(fen: string) {
  const key = plain(fen), found = preparedMoves()[key];
  if (found) return Promise.resolve(found);
  const running = asked.get(key);
  if (running) return running;
  const file = "opening-at-" + createHash("sha256").update(JSON.stringify([key, engineStamp, NODES, ANSWER_NODES])).digest("hex");
  const work = (async () => {
    const saved = await readCached<Prepared>(file);
    if (saved) return saved;
    const value = await prepare(fen);
    // Without the model's files the answer is only half of it, so it is not kept.
    return !value[1].length || value[2].length ? storeCached(file, value) : value;
  })().finally(() => asked.delete(key));
  asked.set(key, work);
  return work;
}

const withEval = ({ position, ...family }: Omit<OpeningFamily, "eval"> & { position: string }): OpeningFamily => ({ ...family, eval: preparedMoves()[position]?.[0] ?? null });

export const openingFamilies = (): OpeningFamilies => ({
  families: [...openingBook().families.values()].sort((a, b) => a.name.localeCompare(b.name)).map(withEval),
});

export function openingFamily(id: string): OpeningFamilyLines | null {
  const { families, grouped } = openingBook(), family = families.get(id);
  return family ? { family: withEval(family), lines: grouped.get(family.name)!.map(({ name, eco, moves, position }) =>
    ({ name, eco, moves, eval: preparedMoves()[position]?.[0] ?? null })) } : null;
}

/** Null when the moves are not legal from the start. */
export async function openingAt(moves: string): Promise<OpeningPosition | null> {
  const list = moves ? moves.split(".") : [];
  if (list.length > MAX_MOVES) return null;
  const board = new Chess(), positions = [plain(board.fen())];
  try {
    for (const uci of list) {
      if (board.move(uci).lan !== uci) return null;
      positions.push(plain(board.fen()));
    }
  } catch { return null; }
  const fen = board.fen(), line = bookLineOf(positions), [value, best, human] = await valueOf(fen);
  const san = (uci: string) => new Chess(fen).move(uci).san;
  // An answer that has numbers of its own was looked at for longer there than among the answers here.
  const worth = human.map(([uci, win, ...shares]) => [uci, preparedMoves()[plain(new Chess(fen).move(uci).after)]?.[0] ?? win, ...shares] as const);
  return {
    name: line?.name ?? null, eco: line?.eco ?? null, family: line ? familyId(line.family) : null, fen, eval: value,
    best: best.map(([win, pv]) => {
      const after = new Chess(fen), uci = pv.split(" ");
      const steps = uci.map(move => after.move(move).san);
      return { uci: uci[0]!, san: steps[0]!, eval: win, line: steps };
    }),
    human: HUMAN_LEVELS.flatMap((level, i) => {
      const moves = worth.map(([uci, win, ...shares]) => ({ uci, san: san(uci), share: shares[i]!, eval: win }))
        .filter(({ share }) => share >= RARE).sort((a, b) => b.share - a.share).slice(0, 5);
      return moves.length ? [{ level, moves }] : [];
    }),
  };
}

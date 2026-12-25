/**
 * Works out src/domain/opening-moves.json: what is good in every position of the opening book, and what a human-like
 * model expects people to play there. One engine thread. Can be stopped at any time and goes on where it was.
 *
 *   MAIA_WEIGHTS_DIR=~/.local/share/chess-rivet/maia nice -n 15 node --import tsx scripts/openings/prepare.ts [seconds]
 *
 * The openings come first, then the named lines, the short ones before the long ones, then the unnamed positions on
 * the way. The file is written every few minutes, so what is done is in use after a restart of the server.
 */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Chess } from "chess.js";
import { openingBook, type Prepared } from "../../src/domain/opening-book.ts";
import { maiaWeights } from "../../src/engines/maia.ts";
import { analysisEngine } from "../../src/server/analysis/engine.ts";
import { ANSWER_NODES, HUMAN_LEVELS, NODES, prepare } from "../../src/server/openings.ts";

const root = new URL("../../", import.meta.url), work = new URL(".data/openings/", root);
const log = new URL(`moves-${NODES}-${ANSWER_NODES}.jsonl`, work), out = new URL("src/domain/opening-moves.json", root);
const until = Date.now() + 1000 * Number(process.argv[2] ?? 6 * 3600);
mkdirSync(work, { recursive: true });

/** One net that stays open: starting it 24000 times takes longer than asking it. */
function net(level: number) {
  const lc0 = spawn(process.env.LC0_PATH || "lc0", [`--weights=${maiaWeights(level)}`, "--backend=blas", "--threads=1", "--verbose-move-stats", "--policy-softmax-temp=1"],
    { stdio: ["pipe", "pipe", "ignore"] });
  let policy = new Map<string, number>(), done = (_: Map<string, number>) => {}, fail = (_: Error) => {};
  createInterface({ input: lc0.stdout }).on("line", line => {
    const move = /^info string ([a-h][1-8][a-h][1-8][qrbn]?)\s+.*\(P:\s*([\d.]+)%\)/.exec(line);
    if (move) policy.set(move[1]!, Number(move[2]) / 100);
    if (line.startsWith("bestmove")) { done(policy); policy = new Map(); }
  });
  lc0.on("exit", () => fail(new Error("lc0 stopped")));
  return {
    ask: (position: string) => new Promise<Map<string, number>>((resolve, reject) => {
      done = resolve; fail = reject;
      lc0.stdin.write(`ucinewgame\nposition ${position}\ngo nodes 1\n`);
    }),
    end: () => { fail = () => {}; lc0.kill(); },
  };
}

const plain = (fen: string) => fen.split(" ", 4).join(" ");
const { lines, families } = openingBook(), fens = new Map<string, string>(), named = new Map<string, string>(), between = new Map<string, string>();
const walk = (moves: readonly string[], each: (key: string, fen: string, last: boolean) => void) => {
  const board = new Chess();
  each(plain(board.fen()), board.fen(), false);
  moves.forEach((uci, i) => { board.move(uci); each(plain(board.fen()), board.fen(), i === moves.length - 1); });
};
for (const { moves } of families.values()) walk(moves, (key, fen) => fens.set(key, fen));
for (const { moves } of lines.toSorted((a, b) => a.moves.length - b.moves.length)) walk(moves, (key, fen, last) => (last ? named : between).set(key, fen));
for (const more of [named, between]) for (const [key, fen] of more) if (!fens.has(key)) fens.set(key, fen);

const known = new Map<string, Prepared>(existsSync(log) ? readFileSync(log, "utf8").split("\n").flatMap(line => {
  try { return [JSON.parse(line) as [string, Prepared]]; } catch { return []; }
}) : []);
function write() {
  const temp = new URL("opening-moves.tmp", work);
  writeFileSync(temp, `{\n${[...fens.keys()].filter(key => known.has(key)).map(key => `${JSON.stringify(key)}:${JSON.stringify(known.get(key))}`).join(",\n")}\n}\n`);
  renameSync(temp, out);
}

const nets = new Map(HUMAN_LEVELS.map(level => [level as number, net(level)])), todo = [...fens].filter(([key]) => !known.has(key));
console.log(`${fens.size} positions, ${named.size} named, ${known.size} done before`);
let stop = false, count = 0, saved = Date.now();
process.on("SIGTERM", () => { stop = true; });
process.on("SIGINT", () => { stop = true; });
const start = Date.now();
for (const [key, fen] of todo) {
  if (stop || Date.now() > until) break;
  const value = await prepare(fen, (position, level) => nets.get(level)!.ask(position), true);
  known.set(key, value);
  appendFileSync(log, JSON.stringify([key, value]) + "\n");
  count++;
  if (Date.now() - saved > 180_000) { write(); saved = Date.now(); console.log(`${known.size} of ${fens.size}, ${Math.round((Date.now() - start) / count)} ms each`); }
}
write();
console.log(`${known.size} of ${fens.size} done, ${Math.round((Date.now() - start) / Math.max(1, count))} ms each`);
for (const each of nets.values()) each.end();
await analysisEngine.close();

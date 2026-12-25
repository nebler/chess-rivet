/**
 * Builds src/domain/opening-book.json, every named opening, from the Lichess list (public domain, CC0):
 * https://github.com/lichess-org/chess-openings
 *
 *   node scripts/openings/build.mjs <folder with a.tsv … e.tsv>
 *
 * One line per opening: [eco, name, moves in UCI, position]. The position is the FEN without its two counters.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { Chess } from "chess.js";

const from = process.argv[2];
if (!from) throw new Error("Give the folder with a.tsv to e.tsv");
const rows = "abcde".split("").flatMap(letter => readFileSync(`${from}/${letter}.tsv`, "utf8").trim().split("\n").slice(1).map(line => {
  const [eco, name, pgn] = line.trim().split("\t");
  const board = new Chess();
  board.loadPgn(pgn);
  return [eco, name, board.history({ verbose: true }).map(({ lan }) => lan).join(" "), board.fen().split(" ", 4).join(" ")];
}));
const positions = new Set(rows.map(([, , , position]) => position));
if (positions.size !== rows.length) console.warn(`${rows.length - positions.size} positions have two names`);
writeFileSync(new URL("../../src/domain/opening-book.json", import.meta.url), `[\n${rows.map(row => JSON.stringify(row)).join(",\n")}\n]\n`);
console.log(`${rows.length} openings, ${new Set(rows.map(([, name]) => name.split(":")[0])).size} families`);

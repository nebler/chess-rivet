import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Chess } from "chess.js";
import { expect, it } from "vitest";
import { familyId, openingBook } from "../../src/domain/opening-book.ts";
import { BY_HAND, familyOf, namesOf, openingOfGame, positionOf } from "../../src/progress/opening-names.ts";
import { createBankHttpHandler } from "../../src/server/http.ts";
import { openingAt, openingFamilies, openingFamily } from "../../src/server/openings.ts";

/** Many lines begin alike, so a position is worked out once. */
const reached = new Map([["", new Chess().fen()]]);
const keysOf = (moves: readonly string[]) => {
  const keys = [positionOf(reached.get("")!)];
  moves.forEach((uci, i) => {
    const before = moves.slice(0, i).join(" "), path = moves.slice(0, i + 1).join(" ");
    if (!reached.has(path)) { const board = new Chess(reached.get(before)); board.move(uci); reached.set(path, board.fen()); }
    keys.push(positionOf(reached.get(path)!));
  });
  return keys;
};

it("knows every named line, and a game that ends there gets the family of the book", () => {
  const { lines, families } = openingBook();
  expect(lines).toHaveLength(3865);
  const other = lines.flatMap(({ name, moves, family }) => {
    const found = namesOf(keysOf(moves)).at(-1)!.name;
    return familyOf(found) === family && families.has(familyId(family)) ? [] : [`${name}: ${found}, not ${family}`];
  });
  expect(other).toEqual([]);
}, 60_000);

it("has no name written by hand that contradicts the book", () => {
  const { byPosition, families } = openingBook();
  expect([...BY_HAND].filter(([position, name]) => (byPosition.get(position)?.family ?? familyOf(name)) !== familyOf(name))).toEqual([]);
  expect([...BY_HAND.values()].map(familyOf).filter(name => !families.has(familyId(name)))).toEqual([]);
});

it("puts what a player knows as one opening under one name", () => {
  const { families } = openingBook(), all = [...families.values()];
  expect(new Set(all.map(f => f.id)).size).toBe(all.length);
  expect(all.reduce((sum, f) => sum + f.lines, 0)).toBe(3865);
  for (const { moves, position } of all) expect(keysOf(moves).at(-1)).toBe(position);
  const of = (id: string) => families.get(id);
  expect(of("sicilian-defense")).toMatchObject({ color: "black", moves: ["e2e4", "c7c5"] });
  expect(of("king-s-gambit")).toMatchObject({ color: "white", moves: ["e2e4", "e7e5", "f2f4"] });
  expect(of("london-system")).toMatchObject({ color: "white", moves: ["d2d4", "d7d5", "c1f4"] });
  expect(of("englund-gambit")).toMatchObject({ color: "black", moves: ["d2d4", "e7e5"] });
  expect(of("reti-opening")).toMatchObject({ name: "Réti Opening", moves: ["g1f3"] });
});

it("follows a game into the opening it becomes", () => {
  const family = (line: string) => {
    const board = new Chess(), keys = [positionOf(board.fen())];
    for (const san of line.split(" ")) { board.move(san); keys.push(positionOf(board.fen())); }
    return familyOf(namesOf(keys).at(-1)!.name);
  };
  const games: [string, string][] = [
    ["d4 Nf6 Nf3 b6 Bf4 e6 e3", "London System"], ["d4 e6 Nf3 d5 c4 Nf6 Bg5", "Queen's Gambit Declined"], ["d4 Nf6 Nf3 d5 e3 e6 c4", "Queen's Gambit Declined"],
    ["c4 Nf6 Nc3 e6 d4 Bb4", "Nimzo-Indian Defense"], ["Nf3 c5 e4 d6", "Sicilian Defense"], ["b3 e5 Bb2 Nc6 e3 d5 Bb5", "Nimzo-Larsen Attack"],
    ["Nc3 d5 e4 d4 Nce2", "Van Geet Opening"], ["g4 d5 Bg2 Bxg4 c4", "Grob Opening"], ["e4 e5 Ke2 Nc6", "Bongcloud Attack"],
    // The c-pawn was there: a bishop on g5 afterwards makes no Torre Attack.
    ["d4 Nf6 c4 e6 Nf3 b6 Nc3 d5 cxd5 exd5 Bg5 Be7 e3 O-O", "Queen's Gambit Declined"],
  ];
  expect(games.map(([line]) => family(line))).toEqual(games.map(([, name]) => name));
});

it("names a whole game, and no game from a set-up position", () => {
  expect(openingOfGame("1. e4 e5 2. Nf3 Nc6 3. Bb5 Nf6 4. h3 *")).toEqual({ name: "Ruy Lopez: Berlin Defense", family: "ruy-lopez", moves: ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "g8f6"] });
  expect(openingOfGame('[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]\n\n1. e4 *')).toBeNull();
  expect(openingOfGame("")).toBeNull();
});

it("answers what is good in a position and what people are expected to play", async () => {
  expect(openingFamilies().families.length).toBe(openingBook().families.size);
  expect(openingFamily("nothing")).toBeNull();
  const ruy = openingFamily("ruy-lopez")!;
  expect(ruy.lines).toHaveLength(ruy.family.lines);
  for (const moves of ["e2e5", "e2e4.e2e4", "x", Array(70).fill("g1f3").join(".")]) expect(await openingAt(moves)).toBeNull();
  const start = (await openingAt("e2e4.c7c5"))!;
  expect(start).toMatchObject({ name: "Sicilian Defense", eco: "B20", family: "sicilian-defense", eval: expect.any(Number) });
  expect(start.best.length).toBeGreaterThan(0);
  const legal = new Chess(start.fen).moves({ verbose: true }).map(m => m.lan);
  for (const { uci, line, san, eval: win } of start.best) {
    expect(legal).toContain(uci);
    expect(line[0]).toBe(san);
    // White to move: nothing that is much worse is offered as good.
    expect(win).toBeGreaterThanOrEqual(start.eval! - 5);
  }
  expect(start.human.map(h => h.level)).toEqual([1100, 1500, 1900]);
  for (const { moves } of start.human) for (const { uci, share } of moves) { expect(legal).toContain(uci); expect(share).toBeGreaterThan(0); }
});

it("serves the openings only to somebody who is signed in", async () => {
  const handler = createBankHttpHandler({} as never, { ownerToken: "secret", enableNemesisGit: false });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const get = (path: string, token = "secret") => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/openings${path}`, { headers: { authorization: "Bearer " + token } });
  try {
    expect((await get("", "wrong")).status).toBe(401);
    expect(await (await get("")).json()).toEqual(openingFamilies());
    expect(await (await get("/grob-opening")).json()).toMatchObject({ family: { name: "Grob Opening", moves: ["g2g4"] } });
    expect((await get("/nothing")).status).toBe(404);
    expect((await get("/at?moves=e2e5")).status).toBe(400);
    expect((await get("/at?moves=g2g4")).status).toBe(200);
  } finally { server.close(); }
});

import { expect, it } from "vitest";
import { canonicalRoute, gameUrl, practiceReturn, readPly } from "../../src/web/games/routes.ts";

const game = "chesscom:live/101";
const route = (path: string) => {
  const url = canonicalRoute(new URL(path, "https://example.test"));
  return url.pathname + url.search + url.hash;
};

it("keeps the game and zero-based ply across old timeline and review links", () => {
  expect(route("/timeline?gameId=chesscom%3Alive%2F101#ply-0")).toBe(gameUrl(game, 0));
  expect(route("/review?game=chesscom%3Alive%2F101&ply=12")).toBe(gameUrl(game, 12));
  expect(route("/review")).toBe("/games");
  expect(route("/timeline")).toBe("/games");
  expect(route("/nemesis")).toBe("/rematch");
});

it("opens the review for an old lesson address and keeps the page about all losses", () => {
  expect(route("/analysis?view=moment&game=chesscom%3Alive%2F101&ply=12&hash=abc")).toBe(gameUrl(game, 12));
  expect(route("/analysis?game=chesscom%3Alive%2F101")).toBe(gameUrl(game));
  expect(route("/analysis")).toBe("/games");
  expect(route("/analysis?view=streak")).toBe("/analysis?view=streak");
});

it("returns to the same board state and offers a distinct next mistake only for this game and ply", () => {
  const params = new URLSearchParams({ game, ply: "28", position: "played", nextPly: "0" });
  expect(practiceReturn(game, 28, params)).toEqual({ back: gameUrl(game, 28, true), next: gameUrl(game, 0) });
  expect(practiceReturn(game, undefined, params)).toEqual({ back: gameUrl(game, 28, true), next: gameUrl(game, 0) });
  expect(practiceReturn("other", undefined, params)).toEqual({ back: gameUrl("other"), next: null });
  expect(practiceReturn(game, 14, params)).toEqual({ back: gameUrl(game, 14), next: null });
  expect(practiceReturn("other", 28, params)).toEqual({ back: gameUrl("other", 28), next: null });
  params.set("nextPly", "28");
  expect(practiceReturn(game, 28, params).next).toBeNull();
  for (const value of ["", null, "NaN", "-1", "1.5", "2e3", "9007199254740992"]) expect(readPly(value)).toBeUndefined();
});

it("preserves the filtered Games page through practice without accepting a redirect", () => {
  const params = new URLSearchParams({ game, ply: "28", nextPly: "34", offset: "16", time: "", result: "loss", return: "//other.example" });
  const filters = "&offset=16&time=&result=loss";
  expect(practiceReturn(game, 28, params)).toEqual({ back: gameUrl(game, 28) + filters, next: gameUrl(game, 34) + filters });
});

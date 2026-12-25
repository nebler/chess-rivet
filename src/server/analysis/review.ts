import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { Chess } from "chess.js";
import type { GameRecord } from "../../domain/types.ts";
import { explore } from "./explore.ts";
import { analysisEngine, winChance } from "./engine.ts";
import { cacheDirectory, engineStamp, listedPart, loadAnalysisGame, readCached, sheetOf, storeCached, type BankReader } from "./game-cache.ts";
import type { AnalysisRequest, AnalysisRoute } from "./index.ts";
import { onlyMoveKey, openingOf, ratingOf, REVIEW_VERSION, reviewGame } from "./review-game.ts";
import { ReviewQueue } from "./review-queue.ts";
import { gameRatings, strength } from "./review-scoring.ts";
import { wallIndex } from "./wall.ts";
import type { GameReviewResult, ReviewIndex, ReviewIndexGame, ReviewState, ReviewWait } from "./review-types.ts";

/**
 * A saved review belongs to one player's game at one bank review and one engine binary. `revision`
 * is the part the game list reports (no scores hash), so the list alone finds the file. The scores
 * it was built from are inside it, as `summary.revision`, and are compared with the bank before use.
 */
export function reviewKey(playerId: string, game: Pick<GameRecord, "gameId" | "pgnHash" | "color">, revision: string) {
  const digest = createHash("sha256").update(JSON.stringify([
    REVIEW_VERSION, playerId, game.gameId, game.pgnHash, game.color, revision, engineStamp,
  ])).digest("hex");
  return `review/${digest}`;
}

/**
 * "Was the best move the only move?" is the one thing Review asks the engine. The answers
 * are kept per game, apart from the review, so a new review version or bank revision does
 * not search them again.
 */
function onlyMovesKey(game: Pick<GameRecord, "gameId" | "pgnHash">) {
  // Version 1 is left out of the hash so the answers already saved stay valid.
  return "review/only-" + createHash("sha256").update(JSON.stringify([game.gameId, game.pgnHash, engineStamp,
    ...(ONLY_MOVE_SEARCH > 1 ? [ONLY_MOVE_SEARCH] : [])])).digest("hex");
}
/** The only-move search: bump when its node count or the thresholds in review-game.ts change, so old answers are asked again. */
const ONLY_MOVE_SEARCH: number = 1;
const ONLY_MOVE_NODES = 75_000;

async function knownOnlyMoves(game: GameRecord): Promise<{ answers: Map<string, boolean>; saved: number }> {
  const saved = await readCached<Record<string, boolean>>(onlyMovesKey(game));
  if (saved) return { answers: new Map(Object.entries(saved)), saved: Object.keys(saved).length };
  // One-time carry-over: review-v12 asked the same questions and saved the tag on each move.
  const digest = createHash("sha256").update(JSON.stringify(["review-v12", game.gameId, game.pgnHash, game.color])).digest("hex");
  const old = await readCached<GameReviewResult>(`review/${digest}`);
  const known = new Map<string, boolean>();
  for (const move of old?.version === "review-v12" ? old.moves : []) {
    if (move.best !== null || !["forced", "best", "book"].includes(move.grade)) continue;
    const before = move.color === "white" ? move.whiteBefore : 100 - move.whiteBefore;
    known.set(onlyMoveKey(move.fenBefore, move.uci, before), move.grade === "forced");
  }
  return { answers: known, saved: 0 };
}

/** The bank revision the game list reports for a finished review, or null while there is none. */
function listedRevision(game: GameRecord) {
  const ready = game.reviewPhase === "completed" || game.reviewPhase === "nemesis_pending";
  return ready && game.reviewRevision ? `${game.pgnHash}:${game.reviewRevision}` : null;
}

/** Everything the list says about the bank's review. When this changes, what we hold is out of date. */
function listed(game: GameRecord) {
  return [game.pgnHash, game.reviewRevision ?? "", game.reviewPhase ?? ""].join("|");
}

/**
 * A finished review as the list holds it. The moves are 95% of its size and only an opened game needs
 * them, so they stay in the file. A review that could not be saved keeps them.
 */
type HeldReview = Omit<GameReviewResult, "moves"> & Partial<Pick<GameReviewResult, "moves">>;
type HeldState = Exclude<ReviewState, { state: "done" }> | { readonly state: "done"; readonly result: HeldReview };

function withoutMoves({ moves: _, ...rest }: GameReviewResult): HeldReview {
  return rest;
}

/** The whole review. Null when its file is gone or holds another review. */
async function wholeReview(playerId: string, game: GameRecord, held: HeldReview): Promise<GameReviewResult | null> {
  if (held.moves) return held as GameReviewResult;
  const file = await readCached<GameReviewResult>(reviewKey(playerId, game, listedPart(held.summary.revision)));
  return file?.moves && file.summary.revision === held.summary.revision ? file : null;
}

interface Entry {
  game: GameRecord;
  listed: string;
  /** Bumped when `listed` changes. Work that began before the change may no longer write here. */
  epoch: number;
  state: HeldState | null;
  /** The bank has no finished review. Ask again when the game is opened, not in a loop. */
  waiting?: ReviewWait;
  /** The check or review in flight, shared by the background pass and an opened game. */
  work?: Promise<void>;
  /** Shown, but some only-move tags are unknown because the engine did not answer. Not saved; asked again. */
  incomplete?: boolean;
  /** The grades just arrived from the bank and only the tags are still being asked for. Nothing to wait for. */
  graded?: boolean;
  onGraded?: () => void;
  /** Earliest time an opened game asks for the unknown tags again without "Try again". */
  refillAt?: number;
  /**
   * The result held here was compared with the bank's scores, not only with the listed revision.
   * A file found by the list is unchecked: the same review can have been rescored since it was saved.
   */
  checked?: boolean;
}
const queue = new ReviewQueue<Entry>();

// One catalog per player. Every request refreshes the game list (one bank read,
// shared while in flight), so a game checked again is noticed on the next poll.
interface Catalog {
  entries: Entry[];
  loading?: Promise<Entry[]>;
  warming?: Promise<void>;
  /** Games in the background pass that have their grades and wait for their tags. */
  tagging?: Set<Promise<void>>;
}
const catalogs = new Map<string, Catalog>();

async function load(request: AnalysisRequest, catalog: Catalog) {
  const bank = request.client.mistakeBank.getOrCreate([request.playerId]);
  const existing = new Map(catalog.entries.map(entry => [entry.game.gameId, entry]));
  const entries: Entry[] = [];
  for (;;) {
    const { games } = await bank.listGames({ offset: entries.length, limit: 500, pgn: false });
    const page = await Promise.all(games.map(async (game): Promise<Entry> => {
      const now = listed(game);
      let entry = existing.get(game.gameId);
      if (entry?.listed === now) {
        entry.game = game;
        return entry;
      }
      if (entry) {
        // The bank moved on: drop the result, the error and the wait, and disown work in flight.
        entry.epoch++;
        Object.assign(entry, { game, listed: now, state: null });
        delete entry.waiting;
        delete entry.work;
        delete entry.incomplete;
        delete entry.graded;
        delete entry.refillAt;
        delete entry.checked;
      } else entry = { game, listed: now, epoch: 0, state: null };
      // A saved file is keyed by the listed revision, so finding one means it is of the bank's current
      // review. Whether its scores are still the bank's is checked before it is opened (`checked`).
      const revision = listedRevision(game);
      const epoch = entry.epoch;
      const result = revision ? await readCached<GameReviewResult>(reviewKey(request.playerId, game, revision)) : null;
      if (result?.summary?.revision && listedPart(result.summary.revision) === revision && entry.epoch === epoch && !entry.state) {
        entry.state = { state: "done", result: withoutMoves(result) };
      }
      return entry;
    }));
    entries.push(...page);
    if (games.length < 500) break;
  }
  catalog.entries = entries;
  return entries;
}

const waitingState = (bank?: ReviewWait): ReviewState => ({ state: "running", done: 0, total: 0, ...(bank && { bank }) });

/**
 * Review does not search positions. It reads the bank's finished check of the
 * game (the same one Games and Analysis read) and only asks the engine whether
 * a best move was also the only move.
 */
function start(reader: BankReader, entry: Entry, priority: boolean): Promise<void> {
  if (entry.work) {
    if (priority) queue.promote(entry);
    return entry.work;
  }
  const work: Promise<void> = build(reader, entry, priority).finally(() => { if (entry.work === work) delete entry.work; });
  entry.work = work;
  return work;
}

type Bank = ReturnType<BankReader["client"]["mistakeBank"]["getOrCreate"]>;

async function build(reader: BankReader, entry: Entry, priority: boolean): Promise<void> {
  const epoch = entry.epoch;
  // A late answer for a revision the bank has left is dropped, not shown.
  const current = () => entry.epoch === epoch;
  const set = (state: HeldState | null) => { if (current()) entry.state = state; };
  // A saved review stays on screen while it is compared with the bank's current one.
  const saved = entry.state?.state === "done" ? entry.state.result : null;
  if (!saved) set(waitingState());
  try {
    // Usually nothing changed. Comparing the scores alone costs a few milliseconds. Building the game
    // again costs about fifteen times that, and after a restart every saved game is compared.
    if (saved?.version === REVIEW_VERSION && !entry.incomplete) {
      const bank: Partial<Bank> = reader.client.mistakeBank.getOrCreate([reader.playerId]);
      const revision = await bank.getReviewRevision?.({ gameId: entry.game.gameId });
      if (!current()) return;
      if (revision && revision === saved.summary?.revision) {
        delete entry.waiting;
        entry.checked = true;
        return;
      }
    }
    const game = await loadAnalysisGame(reader, entry.game.gameId);
    if (!current()) return;
    if (!game) throw new Error("Game not found.");
    const sheet = sheetOf(game);
    if (!sheet) {
      const bank: ReviewWait = game.bankState === "ready" || !game.bankState ? "invalid" : game.bankState;
      if (bank === "failed") set({ state: "error", message: "The engine could not check this game.", bank });
      else if (bank === "invalid") set({ state: "error", message: "This game’s saved check is incomplete. Check the game again.", bank });
      else {
        // Imported but not checked yet: the bank is working through its queue, or has not queued it.
        set(null);
        entry.waiting = bank;
      }
      return;
    }
    delete entry.waiting;
    // The revision ends in a hash of the bank's scores, so "same" means the same scores, not only the same fence.
    const same = saved?.version === REVIEW_VERSION && saved.summary?.revision === sheet.summary.revision;
    if (current()) entry.checked = true;
    if (saved && same && !(entry.incomplete && Date.now() >= (entry.refillAt ?? 0))) {
      set({ state: "done", result: saved });
      return;
    }
    // Tags the engine could not answer are asked for again at most twice a minute.
    if (entry.incomplete) entry.refillAt = Date.now() + 30_000;
    // Filling in unknown tags keeps the review on screen. Anything else is a new review.
    const refill = Boolean(saved && same);
    if (!refill) set(waitingState());
    // The only-move tag is optional. When the engine cannot answer, the tag is unknown and Review carries on.
    let unanswered = false;
    const { answers: onlyMoves, saved: known } = await knownOnlyMoves(game);
    // The bank has every grade already. Show them now: the tags take thirty searches, a minute or more on a
    // busy computer, and a new player would watch a second progress bar for games that were already checked.
    if (!saved) {
      set({ state: "done", result: await reviewGame(game, sheet, { onlyMoves: new Map(onlyMoves) }) });
      if (current()) entry.graded = entry.incomplete = true;
      entry.onGraded?.();
    }
    const review = await queue.run(entry, priority, wait => reviewGame(game, sheet, {
      onlyMoves,
      progress: (done, total) => { if (saved && !refill) set({ state: "running", done, total }); },
      alternative: async (fen, best) => {
        if (unanswered) return null;
        await wait();
        try {
          const others = new Chess(fen).moves({ verbose: true }).map(m => m.lan).filter(uci => uci !== best);
          const lines = await analysisEngine.analyse(fen, { nodes: ONLY_MOVE_NODES, searchMoves: others, background: () => true });
          // There are other legal moves, so an empty answer is an engine that did not answer.
          if (!lines[0]) unanswered = true;
          return lines[0] ? winChance(lines[0].cp) : null;
        } catch {
          // One failure means an outage. Do not ask again for every other move of the game.
          unanswered = true;
          return null;
        }
      },
    }));
    if (onlyMoves.size > known) await storeCached(onlyMovesKey(game), Object.fromEntries(onlyMoves));
    if (!current()) return;
    // A review with unknown tags is shown but not saved, so the tags are asked for again next time.
    if (!unanswered) await storeCached(reviewKey(reader.playerId, game, listedPart(sheet.summary.revision)), review);
    if (!current()) return;
    entry.incomplete = unanswered;
    // A full disk saves nothing. Then the moves stay here.
    const inFile = !unanswered && await wholeReview(reader.playerId, game, withoutMoves(review));
    set({ state: "done", result: inFile ? withoutMoves(review) : review });
  } catch (error) {
    set({ state: "error", message: error instanceof Error ? error.message : "Review failed." });
  } finally {
    if (current()) delete entry.graded;
  }
}

async function warm(reader: BankReader, catalog: Catalog) {
  const tried = new Set<string>();
  for (;;) {
    // A game without a result is reviewed. One with a saved result is compared with the bank's scores once.
    const next = catalog.entries.find(entry => !entry.waiting && (!entry.state || (entry.state.state === "done" && !entry.checked))
      && !tried.has(entry.game.gameId + "|" + entry.listed));
    if (!next) return;
    // Once per revision: an entry left without a state must not be retried forever.
    tried.add(next.game.gameId + "|" + next.listed);
    // Grade the next game as soon as this one has its grades. A long history doesn't all go into memory at once.
    const tagging = catalog.tagging ??= new Set();
    const graded = new Promise<void>(resolve => { next.onGraded = resolve; });
    const work: Promise<void> = start(reader, next, false).finally(() => { tagging.delete(work); });
    tagging.add(work);
    await Promise.race([work, graded]);
    delete next.onGraded;
    if (tagging.size >= 200) await Promise.race(tagging);
  }
}

/** Nothing more will happen to this game by itself: it is reviewed, it failed, or the bank has no usable check of it. */
function settled(entry: Pick<Entry, "state" | "waiting">) {
  return entry.state?.state === "done" || entry.state?.state === "error" || (entry.waiting !== undefined && entry.waiting !== "pending");
}

const played = (side: GameReviewResult["white"]) => Object.values(side.counts).reduce((sum, n) => sum + n, 0);
/** Under ten moves, usually somebody who left, the accuracy says nothing about how strong anybody is. */
const SHORT = 20;
// Fit at read time. A new review changes the sample, never the saved grades.
function ratingsFor(entries: readonly Pick<Entry, "game" | "state">[]) {
  return gameRatings(entries.flatMap(({ game, state }) => state?.state === "done"
    && played(state.result.white) + played(state.result.black) >= SHORT ? [{ gameId: game.gameId, timeClass: game.timeClass, white: state.result.white, black: state.result.black }] : []));
}

export function reviewIndex(entries: readonly Pick<Entry, "game" | "state" | "waiting">[]): ReviewIndex {
  const ratings = ratingsFor(entries);
  const rated = entries.map(e => e.game).filter(g => g.rated && g.timeClass && g.opponentRating > 0);
  const ranges = Array.from(Map.groupBy(rated, g => g.timeClass!)).flatMap(([timeClass, group]) => {
    const range = strength(group.slice(0, 20));
    return range ? [{ timeClass, ...range }] : [];
  });
  const previous = new Map<GameRecord["timeClass"], number | null>();
  const games: ReviewIndexGame[] = [];
  let reviewed = 0;
  // The bank returns newest first. Compute deltas in chronological order.
  for (const { game, state } of entries.toReversed()) {
    const { gameId, playedAt, opponent, color, result, timeClass } = game;
    const myRating = ratingOf(game.myRating);
    const last = previous.get(timeClass);
    const ratingDelta = last != null && myRating != null ? myRating - last : null;
    previous.set(timeClass, myRating);
    // Only a review of the bank's current revision is held as done, so only those are counted.
    const review = state?.state === "done" ? state.result : null;
    if (review) reviewed++;
    games.push({
      gameId, playedAt, opponent, color, result, timeClass, ratingDelta, myRating,
      opponentRating: ratingOf(game.opponentRating), opening: openingOf(game),
      // The same counted set as every other page: mistakes, blunders and missed wins together.
      accuracy: review && played(review[color]) ? review[color].accuracy : null, blunders: review?.summary.blunders ?? null, mistakes: review?.summary.mistakes ?? null,
      estimatedRating: null,
      ...(ratings?.estimates.has(gameId) && { gameRating: ratings.estimates.get(gameId)![color] }),
    });
  }
  return {
    ...(ratings && { gameRatingFit: ratings.fit }),
    games: games.reverse(), total: games.length, reviewed, strength: ranges,
    waiting: entries.filter(entry => !settled(entry)).length,
    calibration: "“Likely” is a rough 2-in-3 range based on 20 rated results and your opponents’ ratings. Draws count as half a win.",
  };
}

/**
 * The list was read just before this, so a result still held here is of the bank's current review.
 * The list cannot say whether that review was rescored, so every open reads the bank once more and
 * compares the scores. That is one read and no engine work when nothing changed.
 */
async function openGame(reader: BankReader, entry: Entry, retry: boolean): Promise<ReviewState> {
  const state = entry.state;
  if (state?.state === "running") {
    queue.promote(entry);
    return state;
  }
  if (state?.state === "done" && state.result.moves && entry.graded) {
    queue.promote(entry);
    return { state: "done", result: state.result as GameReviewResult };
  }
  // An engine error waits for "Try again". A bank problem is cheap to ask about, so it is asked again.
  if (state?.state === "error" && !retry && !state.bank) return state;
  // Somebody emptied the cache folder: review the game again.
  if (state?.state === "done" && !await wholeReview(reader.playerId, entry.game, state.result) && entry.state === state) entry.state = null;
  // "Try again" asks for unknown tags now, whenever they were last asked for.
  if (retry) delete entry.refillAt;
  const work = start(reader, entry, true);
  // Reading the bank is quick. Answer with the result when little needs the engine.
  await Promise.race([work, new Promise(resolve => setTimeout(resolve, 1500))]);
  const now = entry.state;
  if (now?.state !== "done") return now ?? waitingState(entry.waiting ?? "pending");
  const result = await wholeReview(reader.playerId, entry.game, now.result);
  return result ? { state: "done", result } : waitingState();
}

export const route: AnalysisRoute = async (request) => {
  const { method, sub, playerId, url, sendJson } = request;
  if (method === "POST" && sub === "review/explore") {
    await explore(request);
    return true;
  }
  if (method !== "GET" || !["review/game", "review/games", "review/wall"].includes(sub)) return false;
  const id = url.searchParams.get("id");
  if (sub === "review/game" && !id) {
    sendJson(400, { state: "error", message: "Missing game id." });
    return true;
  }
  const catalog: Catalog = catalogs.get(playerId) ?? { entries: [] };
  catalogs.set(playerId, catalog);
  const reader: BankReader = { client: request.client, playerId };
  await mkdir(new URL("review/", cacheDirectory), { recursive: true });
  catalog.loading ??= load(request, catalog).finally(() => { delete catalog.loading; });
  await catalog.loading;
  if (sub === "review/wall") {
    sendJson(200, await wallIndex(catalog.entries, (game, held) => wholeReview(playerId, game, held)));
    catalog.warming ??= warm(reader, catalog).finally(() => { delete catalog.warming; });
  } else if (sub === "review/games") {
    catalog.warming ??= warm(reader, catalog).finally(() => { delete catalog.warming; });
    // Games the bank finished while nobody looked need only milliseconds each. Without this short wait the
    // list opens with "Not checked" on games whose mistakes the other pages already show.
    if (catalog.entries.some(entry => !entry.state && listedRevision(entry.game))) {
      await Promise.race([catalog.warming, new Promise(resolve => setTimeout(resolve, 600))]);
    }
    sendJson(200, reviewIndex(catalog.entries));
  } else {
    const entry = catalog.entries.find(e => e.game.gameId === id);
    if (!entry) sendJson(404, { state: "error", message: "Game not found." });
    else {
      const state = await openGame(reader, entry, url.searchParams.has("retry"));
      const ratings = state.state === "done" ? ratingsFor(catalog.entries) : null;
      const pair = ratings?.estimates.get(entry.game.gameId);
      if (state.state !== "done" || !ratings || !pair) sendJson(200, state);
      else sendJson(200, { state: "done", result: {
        ...state.result, gameRatingFit: ratings.fit,
        white: { ...state.result.white, gameRating: pair.white },
        black: { ...state.result.black, gameRating: pair.black },
      } });
    }
  }
  return true;
};

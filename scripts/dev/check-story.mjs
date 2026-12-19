#!/usr/bin/env node
/**
 * One game, one story: the cross-route checker.
 *
 * Every page reads one evaluation per game (src/domain/game-sheet.ts). This script calls every
 * review and analysis route for every game on a running server and fails when two of them
 * disagree, when a route errors, is still running at the time limit, or has no summary.
 *
 *   node scripts/dev/check-story.mjs                      # the dev server on :3001, every game
 *   node scripts/dev/check-story.mjs --game <gameId>      # one game (repeatable)
 *   node scripts/dev/check-story.mjs --limit 20 --verbose
 *
 * Options: --base URL (http://127.0.0.1:3001)  --player ID  --token TOKEN  --timeout SECONDS (90, per route)
 *          --parallel N (4)  --limit N  --game ID  --json FILE  --verbose
 * The player and token come from /api/local-session, or CHESS_RIVET_PLAYER / CHESS_RIVET_OWNER_TOKEN.
 *
 * It only reads (GET). Opening a route can start the server's own review of a game, which is
 * what a page would do. It never practises, imports or plays.
 *
 * Routes, per game:
 *   report    GET review?gameId=             Games and the game report
 *   report2   GET games/:id/review           the same handler, other spelling
 *   review    GET analysis/review/game       Review: every move graded
 *   scan      GET analysis/moment/scan       Lessons: the owner's moves
 *   decided   GET analysis/decided/game      Lessons: "what decided it?"
 *   streak    GET analysis/streak/game       Lessons: the row in the streak
 *   replay    GET analysis/moment/at?replay=1  one per counted move, practice position and lead move
 * And once: games (the list), analysis/review/games (the Review history), analysis/streak/set.
 */

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf("--" + name);
  return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : fallback;
};
const every = (name) => args.flatMap((arg, i) => arg === "--" + name && args[i + 1] !== undefined ? [args[i + 1]] : []);
const flag = (name) => args.includes("--" + name);
if (flag("help") || flag("h")) {
  console.log("usage: node scripts/dev/check-story.mjs [--base URL] [--player ID] [--token T] [--timeout S] [--parallel N] [--limit N] [--game ID]... [--json FILE] [--verbose]");
  process.exit(0);
}

const base = option("base", process.env.CHESS_RIVET_URL ?? "http://127.0.0.1:3001").replace(/\/+$/, "");
const timeoutMs = Number(option("timeout", 90)) * 1000;
const parallel = Math.max(1, Number(option("parallel", 4)));
const verbose = flag("verbose");
const COUNTED = ["mistake", "blunder", "missed-win"];
const PIECE = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
const NUMBER = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight"];

let player = option("player", process.env.CHESS_RIVET_PLAYER);
let token = option("token", process.env.CHESS_RIVET_OWNER_TOKEN);
let requests = 0;
let assertions = 0;

class RouteError extends Error {}

/** One GET. Retries while the dev server restarts (a save restarts it), up to the time limit. */
async function get(path, deadline = Date.now() + timeoutMs) {
  for (;;) {
    requests++;
    let response;
    try {
      response = await fetch(`${base}/api/players/${encodeURIComponent(player)}/${path}`, {
        headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(45_000),
      });
    } catch (error) {
      if (Date.now() > deadline) throw new RouteError(`no answer within the time limit (${error.cause?.code ?? error.message})`);
      await sleep(1000);
      continue;
    }
    if (!response.ok) throw new RouteError(`HTTP ${response.status} ${(await response.text()).slice(0, 160)}`);
    return response.json();
  }
}
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/** Poll a route that reports progress. Still running at the time limit is a failure. */
async function settled(path, running) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const body = await get(path, deadline);
    if (!running(body)) return body;
    if (Date.now() > deadline) throw new RouteError(`still running after ${timeoutMs / 1000}s: ${JSON.stringify(body).slice(0, 120)}`);
    await sleep(400);
  }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const show = (value) => { const text = JSON.stringify(value); return text.length > 220 ? text.slice(0, 220) + "…" : text; };
const sorted = (list) => [...list].sort((a, b) => a - b);
const listedPart = (revision) => revision.slice(0, revision.lastIndexOf(":"));

/** The words both pages use for a material fact (src/domain/material-fact.ts `materialWords`). */
function materialWords(fact) {
  if (!fact || fact.lost.length > 2 || fact.won.length > 1) return null;
  const words = (pieces) => pieces.map(({ type, count }) => count === 1 ? `a ${PIECE[type]}` : `${NUMBER[count] ?? count} ${PIECE[type]}s`).join(" and ");
  return words(fact.lost) + (fact.won.length ? " for " + words(fact.won) : "");
}

async function checkGame(listed) {
  const failures = [];
  const id = encodeURIComponent(listed.gameId);
  const fail = (what, detail) => failures.push(detail === undefined ? what : `${what}: ${detail}`);
  /** Assert two values are equal; name both sides in the failure. */
  const equal = (what, actual, expected) => {
    assertions++;
    if (!same(actual, expected)) fail(what, `${show(actual)} ≠ ${show(expected)}`);
  };
  const truthy = (what, condition, detail) => {
    assertions++;
    if (!condition) fail(what, detail);
  };
  const route = async (name, work) => {
    try { return await work(); } catch (error) {
      fail(`${name} failed`, error instanceof RouteError ? error.message : String(error?.stack ?? error));
      return null;
    }
  };

  const report = await route("report", () => get("review?gameId=" + id));
  const report2 = await route("report2", () => get(`games/${id}/review`));
  const reviewState = await route("review", () => settled("analysis/review/game?id=" + id, r => r.state === "running"));
  const scan = await route("scan", () => settled("analysis/moment/scan?game=" + id, r => r.state === "running"));
  const decidedState = await route("decided", () => settled("analysis/decided/game?gameId=" + id, r => r.status === "running"));
  const streak = await route("streak", () => get("analysis/streak/game?id=" + id));
  if (reviewState?.state === "error") fail("review reported an error", `${reviewState.message} (bank: ${reviewState.bank ?? "-"})`);
  if (scan?.state === "error") fail("scan reported an error", scan.message);
  if (decidedState?.status === "error") fail("decided reported an error", decidedState.error);
  const review = reviewState?.state === "done" ? reviewState.result : null;
  const moment = scan?.state === "done" ? scan : null;
  const decided = decidedState?.status === "done" ? decidedState.result : null;
  if (!report || !report2 || !review || !moment || !decided || !streak) return failures;

  // ---- every route has a summary, and it is the same one ----
  const summaries = { report: report.summary, report2: report2.summary, review: review.summary, scan: moment.summary, decided: decided.summary, streak: streak.summary };
  for (const [name, summary] of Object.entries(summaries)) truthy(`${name} has no summary`, summary, `bank: ${report.bank}`);
  equal("report says the bank's review is ready", report.bank, "ready");
  equal("scan reads the bank's review, not a preview", [moment.source, moment.bank], ["review", "ready"]);
  const summary = report.summary;
  if (!summary || Object.values(summaries).some(s => !s)) return failures;
  for (const [name, other] of Object.entries(summaries)) equal(`summary on ${name} equals the report's`, other, summary);

  // ---- one version: the same PGN and bank revision everywhere ----
  const pgnHash = report.game.pgnHash;
  equal("list row is of the same PGN", listed.pgnHash, pgnHash);
  for (const [name, hash] of [["scan", moment.pgnHash], ["decided", decided.pgnHash], ["streak", streak.pgnHash]]) equal(`${name} names the report's PGN`, hash, pgnHash);
  truthy("revision starts with the PGN hash", summary.revision.startsWith(pgnHash + ":"), summary.revision);
  if (listed.reviewRevision) equal("revision is the listed one plus a scores hash", listedPart(summary.revision), `${pgnHash}:${listed.reviewRevision}`);
  truthy("list row says the review is finished", listed.reviewPhase === "completed" || listed.reviewPhase === "nemesis_pending", listed.reviewPhase);

  // ---- the summary agrees with itself ----
  const owner = review.ownerColor;
  const mine = review.moves.filter(m => m.color === owner);
  const countedPlies = summary.moves.map(m => m.ply);
  equal("mistakes is the number of counted moves", summary.mistakes, summary.moves.length);
  equal("blunders is the number of counted blunders", summary.blunders, summary.moves.filter(m => m.grade === "blunder").length);
  truthy("counted moves are in game order", same(countedPlies, sorted(countedPlies)), show(countedPlies));
  truthy("every counted move has a counted grade", summary.moves.every(m => COUNTED.includes(m.grade)), show(summary.moves.map(m => m.grade)));
  // A turning point is a counted move the bank also chose. Never an inaccuracy, never a good move.
  for (const ply of summary.turningPoints) truthy(`turning point at ply ${ply} is a counted move`, countedPlies.includes(ply), `grade ${review.moves[ply]?.grade}`);
  truthy("turning points are in game order", same(summary.turningPoints, sorted(summary.turningPoints)), show(summary.turningPoints));
  equal("lessons are the turning points", sorted(summary.lessons), summary.turningPoints);
  equal("lessonMoves follow lessons", summary.lessonMoves.map(m => m.ply), summary.lessons);
  for (const lesson of summary.lessonMoves) equal(`lesson at ply ${lesson.ply} is the counted move`, lesson, summary.moves.find(m => m.ply === lesson.ply));
  equal("primary is the first lesson", summary.primary, summary.lessons[0] ?? null);
  equal("biggest is the first ranked move", summary.biggest, summary.ranked[0] ?? null);
  equal("ranked holds the counted moves", sorted(summary.ranked), countedPlies);
  const lossOf = (ply) => review.moves[ply]?.loss ?? -1;
  const byLoss = (plies) => [...plies].sort((a, b) => lossOf(b) - lossOf(a) || a - b);
  equal("ranked is by loss, then the earlier move", summary.ranked, byLoss(countedPlies));
  equal("lessons are ranked by loss, then the earlier move", summary.lessons, byLoss(summary.turningPoints));
  truthy("summary lists the practice plies", Array.isArray(summary.practice), "summary.practice is missing");
  const practice = summary.practice ?? [];
  for (const ply of summary.turningPoints) truthy(`turning point at ply ${ply} is a practice position`, practice.includes(ply));

  // ---- plies and win chances: Review, the scan and the curve are one reading ----
  equal("review has the report's game", review.gameId, listed.gameId);
  equal("scan owner is the review's", moment.owner, owner);
  const chance = (white) => owner === "white" ? white : 100 - white;
  equal("owner moves: ply, move, win chance before and after, loss (review vs scan)",
    mine.map(m => [m.ply, m.moveNumber, m.san, chance(m.whiteBefore), chance(m.whiteAfter), m.loss]),
    moment.moves.map(m => [m.ply, m.moveNumber, m.san, m.before, m.after, m.drop]));
  equal("curve (decided vs review)", decided.curve, review.moves.length ? [chance(review.moves[0].whiteBefore), ...review.moves.map(m => chance(m.whiteAfter))] : decided.curve);
  equal("moves of the game (decided vs review)", decided.plies.map(p => [p.ply - 1, p.san, p.side]), review.moves.map(m => [m.ply, m.san, m.color === owner ? "owner" : "opponent"]));
  equal("streak trace is the scan's win chance after each owner move", streak.trace, streak.status === "short" ? [] : moment.moves.map(m => m.after));
  for (let i = 1; i < review.moves.length; i++) {
    if (review.moves[i].whiteBefore !== review.moves[i - 1].whiteAfter) { fail(`review win chance jumps between ply ${i - 1} and ${i}`); break; }
  }
  assertions++;

  // ---- counts ----
  const counts = review[owner].counts;
  equal("review counts mistake + blunder + missed win", counts.mistake + counts.blunder + counts["missed-win"], summary.mistakes);
  equal("review counts blunders", counts.blunder, summary.blunders);
  equal("review's counted owner moves are the summary's", mine.filter(m => COUNTED.includes(m.grade)).map(m => [m.ply, m.san, m.grade, chance(m.whiteBefore), chance(m.whiteAfter)]),
    summary.moves.map(m => [m.ply, m.san, m.grade, m.before, m.after]));
  equal("review key moments are the three biggest", review.keyMoments, summary.ranked.slice(0, 3));
  equal("review marks the practice positions", mine.filter(m => m.lesson).map(m => m.ply), practice);
  equal("scan marks the practice positions", moment.moves.filter(m => m.confirmed).map(m => m.ply), practice);
  for (const m of review.moves) if (m.lesson && m.color !== owner) fail(`review marks the opponent's move at ply ${m.ply} as a lesson`);
  assertions++;

  // ---- the lead move ----
  const lead = summary.primary;
  const open = summary.primary ?? summary.biggest;
  equal("scan leads with the primary lesson", moment.decisivePly, lead);
  equal("streak leads with the primary lesson", streak.decisive?.ply ?? null, lead);
  equal("decided leads with the primary lesson", decided.decisive ? decided.decisive.ply - 1 : null, lead);
  equal("scan opens on primary, else biggest", moment.openPly ?? null, open);
  equal("streak opens on primary, else biggest", streak.openPly ?? null, open);
  equal("decided opens on primary, else biggest", decided.openPly ?? null, open);
  equal("decided turning points are the summary's", decided.turning, summary.turningPoints.map(ply => ply + 1));
  equal("streak and decided tell the same story", decided.story ?? null, streak.story ?? null);
  if (lead === null) {
    equal("no lead move, so no story", streak.story ?? null, null);
    equal("no lead move, so no cause is claimed", decided.causes, []);
  } else {
    const move = summary.lessonMoves[0];
    const story = streak.story;
    truthy("the lead move has a story", story, "streak.story is missing");
    if (story) equal("story is of the lead move", [story.ply, story.moveNumber, story.san, story.before, story.after, story.source], [move.ply, move.moveNumber, move.san, move.before, move.after, "review"]);
    equal("streak's decisive move has the summary's numbers", [streak.decisive.san, streak.decisive.before, streak.decisive.after], [move.san, move.before, move.after]);
    equal("decided's decisive move has the summary's numbers", [decided.decisive.san, decided.decisive.winBefore, decided.decisive.winAfter], [move.san, move.before, move.after]);
  }

  // ---- the report's saved positions ----
  const ownerPlies = new Set(mine.map(m => m.ply));
  equal("the bank's lessons on the owner's moves are the practice plies", sorted(report.moments.map(m => m.ply).filter(ply => ownerPlies.has(ply))), practice);
  equal("list row counts the bank's lessons", listed.momentCount, report.moments.length);
  if (report.practiceMoments) {
    equal("every counted move and every lesson can be practised", sorted(report.practiceMoments.map(m => m.ply)), sorted([...new Set([...countedPlies, ...practice])]));
    for (const m of report.practiceMoments) {
      const reviewed = review.moves[m.ply];
      equal(`practice position at ply ${m.ply} is of the reviewed move`, [m.fen, m.playedUci], [reviewed?.fenBefore, reviewed?.uci]);
    }
    for (const ply of report.fixedPlies ?? []) truthy(`fixed ply ${ply} is a practice position`, report.practiceMoments.some(m => m.ply === ply));
  }
  // A move that is not counted may not be told as a lost win unless a tablebase proves it.
  for (const m of report.moments) {
    const proven = m.kind === "thrown-win" && m.evidence?.conversion?.source === "tablebase";
    if (m.kind !== "thrown-win" || proven || countedPlies.includes(m.ply)) continue;
    truthy(`lesson at ply ${m.ply}: an uncounted move is not called a lost win`, !(m.evidence?.explanation ?? []).some(text => /lets the win slip/.test(text)), show(m.evidence?.explanation));
  }
  equal("both spellings of the report answer alike", report2, report);

  // ---- the Review history row: compared after every game was opened (see main) ----
  failures.row = [summary.mistakes, summary.blunders, review[owner].accuracy, owner, review.result];

  // ---- one replay per marked move: the same numbers, and one material fact ----
  for (const ply of sorted([...new Set([...countedPlies, ...practice, ...(open === null ? [] : [open])])])) {
    const replay = await route(`replay ply ${ply}`, () => get(`analysis/moment/at?game=${id}&ply=${ply}&replay=1`));
    if (!replay) continue;
    const at = `ply ${ply}`;
    const reviewed = review.moves[ply];
    equal(`replay ${at}: version`, [replay.pgnHash, replay.revision], [pgnHash, summary.revision]);
    equal(`replay ${at}: move and win chance (vs review)`, [replay.ply, replay.moveNumber, replay.played.san, replay.played.uci, replay.before, replay.after],
      [ply, reviewed.moveNumber, reviewed.san, reviewed.uci, chance(reviewed.whiteBefore), chance(reviewed.whiteAfter)]);
    equal(`replay ${at}: positions (vs review)`, [replay.fenBefore, replay.fenAfter], [reviewed.fenBefore, reviewed.fenAfter]);
    equal(`replay ${at}: source and practice mark`, [replay.source, replay.confirmed], ["review", practice.includes(ply)]);
    if (reviewed.best) equal(`replay ${at}: the better move (vs review)`, replay.best?.san, reviewed.best.san);
    if (reviewed.reply) equal(`replay ${at}: the reply shown (vs review)`, replay.punish.line[0]?.san, reviewed.reply.san);
    if (ply === lead && streak.story) {
      equal(`replay ${at}: the lead's headline is the story's`, replay.finding.headline, streak.story.headline);
      equal(`replay ${at}: the lead's cost is the story's`, replay.cost, streak.story.cost);
    }
    if (!COUNTED.includes(reviewed.grade)) continue;
    // Material: Review's note and the Analysis headline are worded from one fact.
    equal(`replay ${at}: material fact (vs review)`, replay.material ?? null, reviewed.material ?? null);
    const fact = reviewed.material ?? null;
    const words = materialWords(fact);
    const headline = replay.finding.headline;
    const note = reviewed.note ?? "";
    const analysisNames = /^You lost | risked /.test(headline);
    const general = /^In this line, (?:White|Black) loses (.+)\.$/.exec(note);
    const single = /^(?:Loses|Doesn't save) the (\w+) on /.exec(note);
    if (analysisNames) truthy(`${at}: the headline names the fact's material`, words && headline.includes(words), `"${headline}" vs fact "${words}"`);
    if (general) truthy(`${at}: the note names the fact's material`, general[1] === words, `"${note}" vs fact "${words}"`);
    if (single) truthy(`${at}: the note's piece is the fact's biggest loss`, fact && PIECE[fact.lost[0].type] === single[1], `"${note}" vs fact "${words}"`);
    if (!fact) truthy(`${at}: no fact, so neither page names lost material`, !analysisNames && !general && !single, `"${headline}" / "${note}"`);
    if (analysisNames && general) truthy(`${at}: both pages use the same words`, headline.includes(general[1]), `"${headline}" / "${note}"`);
    if (replay.cost?.kind === "piece") truthy(`${at}: the piece Analysis says is lost is in the fact`, fact?.lost.some(p => p.type === replay.cost.piece.type), `"${replay.cost.text}" vs fact "${words}"`);
  }
  return failures;
}

async function main() {
  if (!player || !token) {
    let session;
    try { session = await (await fetch(base + "/api/local-session")).json(); } catch (error) {
      throw new Error(`No server at ${base} (${error.cause?.code ?? error.message}). Start it, or pass --base.`);
    }
    player ??= session.player;
    token ??= session.token;
    if (!player || !token) throw new Error("No local session. Pass --player and --token.");
  }
  const started = Date.now();
  let games = [];
  for (;;) {
    const page = (await get(`games?limit=500&offset=${games.length}`)).games;
    games.push(...page);
    if (page.length < 500) break;
  }
  const only = every("game");
  if (only.length) games = games.filter(g => only.includes(g.gameId));
  const limit = Number(option("limit", 0));
  if (limit > 0) games = games.slice(0, limit);
  if (!games.length) throw new Error("No games to check.");
  console.log(`check-story: ${games.length} games for ${player} at ${base}`);

  // Opening the history starts the server's own background pass. Wait until nothing is waiting.
  let index = null;
  const indexFailures = [];
  try {
    index = await settled("analysis/review/games", i => (i.waiting ?? i.total - i.reviewed) > 0 && !only.length && !limit);
  } catch (error) { indexFailures.push("review history failed: " + error.message); }

  const results = new Array(games.length);
  let next = 0, done = 0;
  await Promise.all(Array.from({ length: Math.min(parallel, games.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= games.length) return;
      const game = games[i];
      let failures;
      try { failures = await checkGame(game); } catch (error) { failures = ["checker crashed: " + (error?.stack ?? error)]; }
      results[i] = { gameId: game.gameId, opponent: game.opponent, result: game.result, failures };
      done++;
      if (failures.length || verbose) console.log(`${failures.length ? "FAIL" : "ok  "} ${game.gameId} vs ${game.opponent} (${game.result})${failures.map(f => "\n       " + f).join("")}`);
      else if (done % 25 === 0) console.log(`  … ${done}/${games.length}`);
    }
  }));

  // ---- the Review history rows, read again now that every game's review has been opened ----
  const check = (what, ok, detail) => { assertions++; if (!ok) indexFailures.push(`${what}: ${detail}`); };
  const history = await settled("analysis/review/games", i => (i.waiting ?? 0) > 0 && !only.length && !limit)
    .catch(error => { indexFailures.push("review history failed: " + error.message); return null; });
  for (const result of history ? results : []) {
    const expected = result.failures.row;
    if (!expected) continue;
    const row = history.games.find(g => g.gameId === result.gameId);
    assertions++;
    const got = row && [row.mistakes, row.blunders, row.accuracy, row.color, row.result];
    const failure = !row ? "the Review history has no row for the game"
      : same(got, expected) ? null : `history row (mistakes, blunders, accuracy, colour, result): ${show(got)} ≠ ${show(expected)}`;
    if (!failure) continue;
    result.failures.push(failure);
    console.log(`FAIL ${result.gameId} vs ${result.opponent} (${result.result})\n       ${failure}`);
  }

  // ---- once for the whole account ----
  if (index && !only.length && !limit) {
    check("history lists every game", same(sorted2(index.games.map(g => g.gameId)), sorted2(games.map(g => g.gameId))), `${index.games.length} rows for ${games.length} games`);
    check("history total", index.total === games.length, `${index.total} ≠ ${games.length}`);
    const final = history;
    if (final) {
      check("history counts every game as reviewed", final.reviewed === final.total, `${final.reviewed} of ${final.total}`);
      check("nothing is left waiting", (final.waiting ?? 0) === 0, `${final.waiting} waiting`);
    }
    try {
      const set = await get("analysis/streak/set");
      for (const loss of set.losses) {
        const cached = set.results[loss.gameId];
        const fresh = await get("analysis/streak/game?id=" + encodeURIComponent(loss.gameId));
        check(`streak set row for ${loss.gameId} equals the game's own`, !cached || same(cached, fresh), "the set serves another result than streak/game");
        check(`streak set has a result for ${loss.gameId}`, Boolean(cached), "missing after every game was opened");
      }
    } catch (error) { indexFailures.push("streak set failed: " + error.message); }
  }

  const failed = results.filter(r => r.failures.length);
  const total = failed.reduce((sum, r) => sum + r.failures.length, 0) + indexFailures.length;
  for (const failure of indexFailures) console.log("FAIL account: " + failure);
  const jsonFile = option("json");
  if (jsonFile) (await import("node:fs")).writeFileSync(jsonFile, JSON.stringify({ base, player, games: results, account: indexFailures }, null, 1));
  console.log(`check-story: ${games.length} games, ${requests} requests, ${assertions} assertions, ${Math.round((Date.now() - started) / 1000)}s`);
  console.log(total ? `check-story: FAILED: ${total} failures in ${failed.length} games${indexFailures.length ? ` and ${indexFailures.length} account checks` : ""}`
    : "check-story: PASS: every route tells the same story for every game");
  process.exit(total ? 1 : 0);
}
const sorted2 = (list) => [...list].sort();

main().catch(error => { console.error("check-story: " + (error?.message ?? error)); process.exit(2); });

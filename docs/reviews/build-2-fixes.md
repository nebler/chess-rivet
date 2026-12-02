# Build 2 fixes (2026-12-02)

Sources: Sol correctness review, Sol chess + UX review (both of `a4010db..6312e71`), and the coordinator's live run on
the owner's 31 real Chess.com games (fresh storage, Maia on). Same rules as `docs/BUILD-2.md` (stay in your files,
commit own paths only, no push, full `pnpm check` + `pnpm test` at the end, report exact numbers).

## Live run (coordinator)
- 31 games imported; **16 reviews completed, 15 failed** with `Engine request timed out in queue` after 5 attempts.
  Up to 25 reviews were `scanning` at once, all contending for one Stockfish. A timeout in the queue burns an attempt
  and a failed review is never retried.
- 14 moments in 16 games: 12 `blunder`, 1 `missed-threat`, 1 `thrown-win`; several moments have no motif and no
  explanation. Explanations that exist read well ("After Qe4, White can take your queen on e4.").
- After SIGTERM of the server, the `rivet-engine` child was still running 6 s later (Build 1 verified a clean exit).

## Worker F1 · Backend durability — owns `src/actors/bank/**`, `src/review/**`, `src/actors/nemesis/actor.ts`, `src/progress/**`, `src/engines/**`, `src/server/{main,http}.ts`, `test/{bank,review,nemesis,engines,match}/**` (not update.test.ts)
1. **Live-run failures (P0 for launch):** bound review concurrency per player (one game scanning at a time, or a small
   fixed number that fits one judge lane), queue-wait timeouts must not burn review attempts, and `failed` reviews
   with a transient engine cause must be retried later with backoff. Acceptance: a fresh live run on `nebleroni`
   (all games) ends with 0 failed reviews; record timings in `docs/launch/measurements.md`.
2. Nemesis commits at most once per **game ID** across PGN revisions and profile versions (durable receipt keyed by
   game ID, backfilled from existing grove receipts/history; later calls return the original commit).
   [actor.ts:535, update.ts:325]
3. Persist a scan algorithm version; restart unfinished legacy (Build 1) scans at ply 0 under the new version instead
   of mixing isolated-FEN and full-history rows. [resumable.ts:494]
4. Progress eligibility from a durable review-commit marker that survives nemesis publication failure (incl. reviews
   with zero moments). [progress/query.ts:42, store.ts:1269]
5. A PGN that reverts to an earlier revision reactivates its superseded review (new fence, keep checkpoint). [store.ts:785]
6. Server shutdown: SIGTERM must leave no `rivet-engine`, Stockfish or lc0 process; add/repair the test.

## Worker F2 · Chess + puzzles — owns `src/domain/{classify,threats,motifs}*.ts`, `src/actors/nemesis/update.ts`, `src/bot/**`, `src/drill/**`, `src/puzzles/**`, `src/actors/bank/drills.ts` (shared with F1: F2 owns this one file), `src/web/puzzles/**`, `docs/chess/**`, tests for these
1. Conversion judge: one shared win-chance function (clamped like review), accept any stable engine score ≥ 90 for
   an engine-graded conversion; same verdict source for selection and retry when tablebases are on. [judge.ts:32,86]
2. Conversion rate: persist one versioned conversion entry + final outcome per qualifying game; reconcile the
   12-point rule between docs 02 and 04 (pick one, update both docs and tests).
3. Motif tags only from the intended side and the actual payoff (`promotion`, `hangingPiece`); make drill eligibility
   explicit (missed threats + thrown wins; generic `blunder` only if it has a verified best move and a clear lesson —
   say which). Moments without motif/explanation in the live run: make every trainable moment have both.
4. Nemesis: the advertised specialty must match what the bot actually scores (or describe the broader behaviour);
   weight recent distinct games, keep lifetime totals for reference. [update.ts:172,418, bot/index.ts:39]
5. Puzzle matching: bounded rating band (prefer short lines), match practice intent (defend/attack) and motif first,
   opening as tie-breaker; adapt difficulty only from fresh catalog attempts. [match.ts:38,62, drills.ts:222]
6. Puzzle feedback: show the plain-language consequence + correction above the replay; accept a passing alternative
   as correct; allow deferring an indeterminate position without recording a miss. On phones put the prompt and
   side-to-move above the board. [puzzles App.ts:226]
7. Catalog puzzles: reject malformed promotion suffixes (canonical UCI must equal the submitted move), like Rematch.
   [drills.ts:244]

## Worker F3 · UI — owns `src/web/{main,Board}.ts`, `src/web/styles.css`, `src/web/rematch/**`, `src/web/progress/**`, `src/server/views/**`, `test/web/**`, `test/views/**`
1. Keep the owner session across routes and reloads; restore an active Rematch from its saved match ID after
   navigation or reload. [main.ts:7, rematch App.ts:127]
2. Progress: show a rate next to counts with the sample size, distinguish "no games that week" from zero mistakes,
   link the leading theme to puzzles, render a labelled legacy `mistake` row when present. [progress App.ts:58,135]
3. Nemesis "Latest game" must use the displayed commit's game ID, not `recent[0]`. [launch.ts:174]
4. On phones: Rematch side picker / turn indicator above the board; move list and git details lower.
5. Browser tests for: navigate away and back mid-match (match resumes, no re-login), reload mid-match.

# Build 2: real rules, puzzles, progress, hardening + polish (started 2026-12-02)

Launch target: evening of Dec 9, 2026. Read first: `README.md`, `docs/MVP.md` (Build 1 overrides at the top),
`docs/BUILD-1.md`, `docs/REMATCH-MVP.md`, `docs/chess/01–04`, `docs/HANDWRITTEN.md`.

## Decisions by the author (2026-12-02)
- Self-hosted Rivet, Chess.com only for games, no notifications (unchanged).
- **Data model:** moments (one row per mistake, in the bank actor's SQLite) are the **event log / source of truth**.
  Progress and trends are SQL over that log. **grove** holds the **nemesis as a versioned artifact** generated from
  the log: one commit per game, pinned generations (a Rematch match records the nemesis commit it played), forks later.
- `classify.ts` and `update.ts` are now written by agents (no longer reserved for the author); remove their
  `HAND-WRITTEN CORE` markers and update `docs/HANDWRITTEN.md`. `src/domain/game-identity.ts` stays reserved.
  The author will hand-write the **drill attempt receipt + spacing core** (`src/drill/schedule.ts` and the attempt
  receipt logic): keep its public interface and tests stable; do not restructure it beyond what a feature needs.
- **Puzzles:** drills become "puzzles from your mistakes": your own mistakes (due by the 1/3/7/14 schedule) **plus
  matched puzzles from the Lichess puzzle database** (static CC0 dataset — not a Lichess account import; verify size,
  format and licence at https://database.lichess.org/#puzzles before relying on it).
- UI must be **hardened and polished**: every screen handles loading/empty/error/long data/phone width, and feels
  finished.

## Workers and file ownership (all in this one checkout; same-checkout parallel work)
| Worker | Owns |
|---|---|
| **A Rules** | `src/domain/classify.ts`, new `src/domain/threats*.ts` / `src/domain/motifs*.ts`, `src/actors/nemesis/update.ts`, `test/review/classify.test.ts`, new `test/domain/**`, `test/nemesis/update.test.ts` |
| **B Puzzles** | new `src/puzzles/**`, `src/drill/judge.ts`, `src/actors/bank/drills.ts`, new `src/web/puzzles/**`, new `scripts/puzzles/**`, `test/drill/**`, new `test/puzzles/**` |
| **C Progress + backend hardening** | new `src/progress/**`, `src/actors/bank/{actor,store,schema,schedule}.ts` (additive), `src/actors/match/**`, `src/server/http.ts` (append routes), `test/bank/**`, `test/match/**`, `test/engines/**`, `test/review/{fencing,resumable,…}` except classify |
| **D UI hardening + polish** | `src/web/{Board.ts,main.ts,styles.css,index.html,serve.ts}`, `src/web/rematch/**`, `src/server/views/**`, new `src/web/progress/**` (renders C's API), `test/web/**`, `test/views/**` |

Shared, additive-only, re-read right before editing, keep edits small: `src/domain/types.ts` (add types in a section
named after your worker), `src/registry.ts`, `package.json` (deps/scripts only), `README.md`, `src/web/main.ts`
(B and C may add one route/nav entry each; D owns the rest), `src/web/Board.ts` (B may add optional props; D owns it).

## Interfaces between workers
- **A → B, C:** every moment gets `motif` tags using Lichess puzzle theme names where they exist
  (`fork`, `pin`, `skewer`, `hangingPiece`, `discoveredAttack`, `backRankMate`, `mateIn1`, `mateIn2`,
  `trappedPiece`, `promotion`, `rookEndgame`, `pawnEndgame`, `queenEndgame`, …), plus `kind: "missed-threat" |
  "thrown-win" | "blunder"`, `side: "defend" | "attack"`, `phase: "opening" | "middlegame" | "endgame"`. Put the
  type in `types.ts` early (first hour) so B and C can build against it.
- **B:** puzzle matching = theme (from motifs; `defend` mistakes → prefer `defensiveMove` puzzles or "what does your
  opponent threaten?"), rating band (adaptive from solve rate per theme; note Lichess puzzle ratings run higher than
  rapid ratings), opening (from the nemesis `openings.json` / the owner's games), ending type. Daily set: 1–2 due own
  mistakes + 5–8 matched puzzles. Multi-move solutions, stepped hints (threat → square → answer), game context for
  own mistakes ("vs X, move 23, you played Qd2"), streak, finish screen. Results per theme are recorded so C's
  progress page and the nemesis can use them.
- **C:** progress API from the moments log (per motif over time, per last N games, puzzle results per theme);
  Rematch matches store the nemesis commit hash they played against (`MatchState.nemesisCommit`); finish the P2
  test gaps in `docs/reviews/build-1-fixes.md` (actor-level slow-engine test, lifecycle reopen test).
- **D:** fix the `/rematch` nav highlighting; promotion picker; checkmate/stalemate/draw/resign end screens; Random
  colour; browser tests (`puppeteer-core`, see `test/web/rematch-smoke.mjs`) that play to checkmate, stalemate
  (via `initialFen` if needed) and promotion; break-test every screen with worst-case data; consistent nav,
  typography, spacing, dark mode, phone width (390 px), loading/empty/error states; progress page UI on C's API.

## Rules for every worker
- Stay in your files. Before editing a shared file, re-read it. Never revert or reformat someone else's work.
- Run targeted tests while working (`pnpm vitest run test/<yours>`); run `pnpm check` and the full `pnpm test`
  once at the end (other workers run tests too — if something outside your files fails, re-run it alone before
  concluding anything, and report it instead of fixing it).
- Commit your own paths only (`git add <your paths>`; never `git add -A`), small commits, clear messages. Do not push.
- Stay in the foreground until your work is committed and green; do not end your turn with uncommitted work.
- Final report: what you built, commits, test results (exact numbers), anything left open.

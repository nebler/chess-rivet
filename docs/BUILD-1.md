# Build 1: steps 1–3 (started 2026-12-01)

## Decisions that override MVP.md / ARCHITECTURE.md (author, 2026-12-01)
- **Self-hosted** Rivet (local control plane / `registry.start()`), no Rivet Cloud for now.
- **Chess.com only.** No Lichess provider. Polling the monthly archive every 5 minutes is fine.
- **No notifications** (no Telegram, no outbox) for now. The actor timeline rows stay.
- Nemesis-in-grove commits stay (grove is a hard requirement).
- TypeScript + Effect; pinned `rivetkit@3.1.2-rc.9` (same as /Users/noah/code/jom); Node 24; pnpm.

## The three steps
1. **Walking skeleton.** `mistakeBank[playerId]` actor with its own SQLite (`imports`, `games`), a schedule that
   wakes it every 5 minutes and imports new Chess.com games idempotently, survives process restart (timer
   re-armed from SQLite), and an HTTP endpoint listing games + last poll.
2. **grove smoke test.** `nemesis[playerId]` actor embedding grove's store (`new Repository(sql)` from `grove-store`)
   in its own SQLite: one commit per call to `applyGame(gameId, …)` (idempotent), `log`, `diff`, and read-only
   `git clone` over grove's smart HTTP.
3. **Engine service + resumable review.** Stockfish supervised service (from chess-coach `src/server/Engine.ts`),
   and the bank reviews each new game in resumable slices (lease/fence/cursor in SQLite), producing moments, then
   calls `nemesis.applyGame`.

## File ownership (two builders work in parallel)
| Owner | Paths |
|---|---|
| Builder A (bank) | `src/actors/bank/**`, `src/import/**`, `src/review/**`, `src/server/**`, `test/bank/**`, `test/review/**` |
| Builder B (nemesis + engine) | `src/actors/nemesis/**`, `src/engines/**`, `test/nemesis/**`, `test/engines/**` |
| Shared, append-only, re-read before editing | `src/registry.ts`, `src/domain/**` (types), `package.json` (add deps only), `README.md` |

Builder A calls Builder B's code only through `src/engines/index.ts` (`EngineService` interface) and the nemesis
actor's `applyGame` action; agree via the types in `src/domain/`.

## Hand-written core
The author will (re)write these by hand. Builders write a minimal, correct, well-tested version and mark the file
with a top comment `// HAND-WRITTEN CORE: author to rewrite by hand; keep the tests` and list it in
`docs/HANDWRITTEN.md`:
- game identity and de-duplication (`src/domain/game-identity.ts`)
- threat detection and classification are NOT part of build 1 beyond a placeholder classifier that tags moments by
  win-chance drop only (`src/domain/classify.ts`, marked); the real rules come later from `docs/chess/01–02`.
- nemesis update rule (`src/actors/nemesis/update.ts`, marked).

## Known setup issue
`grove-store` is linked from `/Users/noah/code/ai/grove/packages/store` and imports `grove-format-napi`, which does not
resolve from there yet (grove's own `node_modules` may not be installed). Builder B fixes the wiring without editing
grove's source (e.g. `pnpm install` inside /Users/noah/code/ai/grove, or adjusting chess-rivet's resolution). The
native addon is already built at /Users/noah/code/ai/grove/crates/format-napi/grove-format.node.

## Done when
- `pnpm check` clean, `pnpm test` green.
- Step 1: a test proves double polling inserts each game once; a restart test proves the schedule re-arms and nothing
  duplicates; manual run imports nebleroni's real games.
- Step 2: a test proves `applyGame` twice → one commit; `git clone` of the nemesis repo works and `git log` shows it.
- Step 3: a test kills/restarts mid-review and the review completes once with the same moments; real game reviewed
  end-to-end, nemesis commit created.

# Build 3 fixes (2026-12-02)

Source: Sol review of `9ec97a3..5bbb77a` (reproducers in `/tmp/chess-b3-review.VASk1D/`) and the coordinator's live
run (41 real games, 0 failed, ~7 s/game, 57 moments, 53 with motif + explanation). Working rules: `docs/BUILD-2.md`.
Node 24 (`.nvmrc`). Fast UI check: `pnpm dev:shots`.

Open product decision (not in this round): multi-user access. Today one owner token can read/act on every player ID.

## X1 · Backend — owns `src/actors/bank/**` (except drills.ts), `src/review/**`, `src/import/**`, `src/progress/**`, `test/{bank,review}/**`
1. P1 First import shows "No games found": expose discovery and error states in import progress (archives not yet
   looked up / looking / index error / done-empty); empty only after a successful archive lookup. [actor.ts:533, progress/import.ts:40]
2. P1 Confirmation livelock: a probe that exceeds every fresh slice budget loops forever with no attempt/backoff and can
   hold both scan slots. Track confirmation progress and consecutive full-budget yields; then back off, and finally
   publish the verified subset + game insights. [resumable.ts:755, store.ts:221]
3. P1 Existing completed reviews never get insights: versioned insight backfill from stored PGN + evaluations that
   keeps the existing grove receipt (no second nemesis commit). [schema.ts:120, store.ts:922]
4. P2 Persist the confirmation tier when confirmation begins (a resumed review must not change tier). [store.ts:1057]
5. P2 Read `dueAt` inside the serialized schedule section; barrier test for the import-vs-processWork interleaving. [actor.ts:1008, schedule.ts:103]
6. P2 Persist the shared Chess.com cooldown across restarts. [chesscom.ts:220]
7. P2 Scale: fetch only the evaluations each scan slice needs; bound conversion work; index/maintain the next runnable
   review (claim + due lookup measured 5.3 ms @1k → 56.5 ms @10k queued); add to `docs/SCALE.md`. [resumable.ts:574, store.ts:1395]

## X2 · Chess + bot — owns `src/domain/**` (except game-identity.ts), `src/bot/**`, `src/actors/match/**`, `src/actors/bank/drills.ts`, `src/engines/maia.ts`, `test/{domain,bot,match,drill}/**`
1. P1 Discovered-attack explanations name a piece that only arrives later (games 147453091542, 147541385958): check
   the target right after the discovery, require the same enemy piece to survive to the payoff, describe recaptures
   separately. [motifs.ts:130]
2. P1 Nemesis safety can miss forced mate (172952221330 ply 53, Kd6 allows mate in 5): recheck the selected
   non-anchor move and the anchor at comparable depth when tactical or close; never pick a move that allows a mate
   the anchor avoids. [bot/index.ts:127]
3. P2 Same position can fill both lesson slots (147457957422 plies 69/73): dedupe by position + answer before the cap,
   keeping draw-sensitive history cases. [classify.ts:281]
4. P2 Adaptive strength: query the latest rated rapid game and recent completed rematches independently (60 blitz
   games must not hide them). [match/actor.ts:219, strength.ts:15]
5. P2 Drill assignments keep full PGN copies: store a revision reference or add retention. [drills.ts:222]
6. P2 Concurrent rematches: share a bounded move-selection pool across matches (one Stockfish service, bounded lc0
   use) and measure latency with an import running at the same time.

## X3 · UI — owns `src/web/**`, `src/server/views/**`, `test/{web,views}/**`, `scripts/dev/**`
1. P1 Import screen: render X1's discovery/error states; keep polling while discovering; only then "No games found".
2. P2 Mobile game review: larger board next to the lesson in reading order, practice link below. [games.css:92]
3. P2 Solved puzzle: lead with why the submitted move works; label the historical move ("In the game you played Nf6…"). [puzzles/App.ts:184]
4. P2 Progress: mark the current week "Week to date" (distinct style) and show the per-game rate next to counts. [progress/App.ts:68]

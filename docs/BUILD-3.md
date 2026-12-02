# Build 3: every game teaches something, at scale (started 2026-12-02)

Launch: evening of Dec 9. Read `docs/BUILD-2.md` (working rules — they still apply), `docs/reviews/build-2-fixes.md`,
`docs/chess/01–04`, `docs/launch/measurements.md`.

## Why (owner feedback after the live run, 2026-12-02)
Live run on the owner's 31 real games: 37 moments, **34 generic "blunder"**, 2 missed threats, 1 thrown win; 18 with
no motif, 21 with no explanation. Only "your piece was attacked and you ignored it" is detected; the player's own
missed tactics are not (game `chesscom:live/188530019818`, ply 11: played Nc6, **Nxf2+ forked king and rook**, labelled
`defend` with no motif). Review took ~27 s per game serially (31 games ≈ 14 min).

Owner decisions:
- **There must be something useful from every game.** 30 games must produce a clear picture of how this player loses.
- The owner is **~1000 rapid** (not 700), aiming at 1500. Rules, puzzles, explanations and the nemesis target that.
- **Scale:** users will import their whole Chess.com profile (1,000–10,000 games). It must stay fast, useful and
  stable; nothing may fall over. Test with a real large public account (owner's old account `nonschi`, ~1,050 games).
- The nemesis should exploit the player's real patterns, including generic blunders (e.g. it sets up the kind of
  loose piece / check / capture the player keeps missing).
- UI polished; **verification must be fast** (no 14-minute loops to check a change).

## Workers and file ownership (same checkout, parallel)
| Worker | Owns |
|---|---|
| **R Rules** | `src/domain/**` (except `game-identity.ts`), `src/review/**`, `docs/chess/**`, `test/domain/**`, `test/review/**` |
| **S Scale** | `src/engines/**`, `src/import/**`, `src/actors/bank/**` (except `drills.ts`), `src/actors/nemesis/actor.ts`, `src/progress/**`, `scripts/bench/**` (new), `docs/SCALE.md` (new), `test/{engines,bank,nemesis}/**` (except `update.test.ts`) |
| **N Nemesis** | `src/bot/**`, `src/actors/nemesis/update.ts`, `src/actors/match/**`, `test/{bot,match}/**`, `test/nemesis/update.test.ts` |
| **U UI** | `src/web/**`, `src/server/views/**`, `src/actors/bank/drills.ts`, `src/puzzles/**`, `test/{web,views,drill,puzzles}/**`, `scripts/dev/**` (new) |

Shared, additive, re-read before editing: `src/domain/types.ts` (R owns the moment types; others add sections),
`src/server/http.ts` (append routes), `src/registry.ts`, `package.json`, `README.md`.
If you need a change in someone else's files, message the coordinator with the exact change instead of editing.

## R · Rules: every game yields insight
1. Detect the **player's missed tactics** (attack side) from the stored best line: free/hanging piece to take, forks,
   pins, skewers, discovered attacks, mate in 1–3, back-rank, trapped pieces, promotion. Plus defence side (existing).
2. **Game-level insights** for every game, also clean ones, from data already in the PGN: clock (`%clk`: blunders in
   time trouble / moves played too fast before a blunder), resigning or flagging in a non-lost position, losing in
   the opening (first 12 moves), thrown wins, stalemate traps, endgame conversion. A game with no moments still says
   what went right ("you converted a +5 rook endgame").
3. **Every trainable moment has a motif and an explanation**; `blunder` without a motif is a last resort and still
   explained. Wording from the player's view: "You played Nc6. Nxf2+ forked your opponent's king and rook."
4. Calibrate for a ~1000 player (thresholds, which mistakes are worth a puzzle, max moments per game).
5. Acceptance (fast, see S's eval cache / U's dev harness): on the owner's 31 games, ≥ 90% of moments have motif +
   explanation, missed-tactic moments are a large share, every game has ≥ 1 insight; doc fixtures + new fixtures pass.

## S · Scale: whole-profile import
1. Measure first (`scripts/bench/`): per-game cost, engine calls per game, SQLite growth, memory, grove growth.
2. Make a full-profile import practical: **shared eval cache** keyed by (normalized FEN, profile) across games
   (openings repeat); a **fast scan + deep confirmation** split (cheap pass over all moves, deep only on candidates —
   R owns `src/review/**`: agree the interface with R via the coordinator); a bounded **engine pool** sized to CPU
   cores; **newest games first** so a new user sees insights within ~1 minute; backfill continues in the background.
3. Grove at scale: backfilled history must not create 10,000 tiny commits unless that is fine — measure and decide
   (e.g. one commit per month for backfill, one per game live) and document it.
4. Import progress API (games found / reviewed / ETA) for U. Rate limits and politeness for the Chess.com API.
5. Acceptance: `docs/SCALE.md` with measured numbers; import of the public account `nonschi` (~1,050 games) on this
   machine: first insights < 2 min, steady state numbers recorded, 0 failed reviews, memory bounded; projection for
   10k games.

## N · Nemesis exploits your patterns
1. Bot scoring uses the player's real pattern profile, including generic blunders: prefer moves that create the
   situations the player mishandles (loose pieces to grab, checks that hide a capture, forks they miss, time-pressure
   style complications, their weak openings).
2. Target strength from the player's real rating (owner ~1000 → nemesis ~1100–1150), adaptive with results.
3. The profile states "how your nemesis will try to beat you" in plain language matching what the bot really scores.
4. Tests: on fixtures, the bot prefers the exploit move among safe candidates; never plays an outright blunder.

## U · UI polish + fast verification
1. **Fast dev harness** (`scripts/dev/`): seed a storage dir with realistic reviewed data (owner-like + a 1,000-game
   profile) without Stockfish, start the server, screenshot every screen at 390/1280 in < 1 minute.
2. Onboarding: enter a Chess.com username → import progress (from S's API) → first insights as soon as they exist.
3. Per-game report (what happened, insights, moments → puzzles) and an "about your games" overview that reads well
   for 30 and for 1,000 games; polish every screen; no broken layouts with big data.
4. Puzzles: explanations from R appear above the board; works for the new motif set.

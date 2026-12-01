# Chess on Rivet: product description

Working name: **chess-rivet** (rename later). Status: planning, 2026-12-01. Target: a launchable first version
before the Rivet application window (Dec 10–17, 2026).

## Why this exists
1. **Useful first.** The author is a ~687-rated Chess.com rapid player (accounts `nebleroni`, old `nonschi`) who wants
   1500+. Measured on 260 analysed games: ~1.1 blunders per game; **64% of blunders ignore a threat that already
   existed**; **23 of 94 losses were thrown from clearly won, simplified positions**; time pressure is not the problem.
   Repertoire: London as White, Pirc / King's Indian setups as Black. The product attacks those two leaks and
   measures whether they shrink in real games.
2. **Showcases Rivet** (rivet.dev): stateful actors with their own SQLite, schedules, realtime events, sleep when idle,
   actor forking (copy-on-write), sandboxes (agentOS).
3. **Portfolio for Rivet**: a hand-written core with visible engineering practice (checks enforced by tests, crash
   tests with `rivet-faults`, benchmarks, honest docs).
4. **Shareable**: moments people can try themselves ("Can you win the position I threw?").

## The shared base
Every product reads from the same two building blocks.

### 1. Mistake bank (one actor per player)
- **Import**: polls Chess.com's public API (monthly archives) on a schedule; optional Lichess later (has a streaming API).
- **Analysis**: every new game is analysed with Stockfish (via the engine pool); win chance per ply (Lichess formula).
- **Mistakes**: each costly move becomes a *moment*: position (FEN), what was played, the engine's better move and
  line, the opponent's punishing line, and a **kind**:
  - `missed-threat`: the opponent already threatened something and the move ignored it (null-move threat test +
    the capture the engine actually plays);
  - `thrown-win`: a clearly winning, simplified position (≥90% win chance) that was not converted;
  - other kinds kept but not trained first.
- **Drill scheduling**: spaced repetition per moment (due dates via actor schedules), plus fresh *unseen variants* of
  the same pattern, mixing safe and unsafe positions so the player learns to recognise danger, not to refuse everything.
- **Transfer measurement**: per 30-game batch, threats missed per game and thrown wins per game in REAL games;
  shows whether training changes play.
- Storage: the actor's own SQLite (games, moments, attempts, schedule, stats).

### 2. Engine pool
- Warm native **Stockfish** processes (analysis, judging moves) and **Maia** via **lc0** (human-like moves at a given
  rating, ~1 network evaluation per move, no search) for opponents.
- Requests are queued with back-pressure; a crashed engine restarts; consistent settings so review and judging agree.
- Runs as its own group of actors/processes next to the player actors. Stockfish/lc0 run server-side (GPL: running
  them on our server is not distribution; shipping them to browsers or in a public image would require publishing source).

### Already built (reuse from /Users/noah/code/chess-coach)
Chess.com import, Stockfish UCI wrapper with crash restart, review pipeline (win-chance curve, biggest mistakes,
threat test, explanations tied to the engine line), move judging, board UI with drag/tap, arrows, badges, progress and
rating screens, Effect HttpApi + Effect UI. That code is not on Rivet yet.

## The three products (modes on top of the base)

### A. Drill
Train one moment at a time.
- "Find their move first": before choosing a move, the player marks the opponent's threat (the square/piece/move).
  Then they find their own best move. Judged by Stockfish.
- Due drills come back on schedule; unseen variants of the same pattern are mixed in.
- Uses: mistake bank (moments, schedule, attempts). Rivet: actor state, `schedule.at` for due drills, events for UI.

### B. Challenge (shareable)
Play one moment forward.
- Thrown wins become "finish the win" challenges: convert the position against Maia (human-like, set slightly above
  the player). Missed threats become "survive the threat" challenges.
- Any moment can be shared as a link: "Can you win the position I threw?" Each visitor plays their own copy; the
  page shows attempts and conversions.
- **Sealed Reply** variant: a friend (or partner) seals a hidden trap move on one of the player's positions; later the
  player defends; if the defence leaves the tactic open, the sealed move plays itself.
- Rivet: a **room actor per moment** (position, attempt counts, leaderboard, realtime), **fork per visitor** (each
  attempt is a copy-on-write fork of the moment actor), sealed state hidden in the actor until reveal.

### C. Rematch → Evolving nemesis
Play whole games against a bot built from your mistakes.
- **Rematch**: a bot actor per player plays like a human slightly above them (Maia) but prefers moves that recreate the
  player's weak patterns (sets the threats they miss, steers into endgames they fail to convert). Stockfish is only a
  safety net. Difficulty adapts to ~40–50% player wins. Game actor per match (live moves, clocks, both screens).
- **Evolving nemesis** (later): when the player beats the bot, the bot actor **forks itself** into N candidates.
  Each candidate changes its behaviour (first: settings such as aggression, trap preference, opening choice; later:
  an agent edits the bot's code inside an **agentOS** sandbox, guided by the mistake bank). Candidates play a short
  tournament on the player's positions against "Maia playing like the player"; the winner is promoted **exactly once**;
  losers are discarded. The family tree of generations is visible.
- Goal is NOT maximum strength (any engine beats a 700 player) but "wins about half, by exploiting how this player
  loses". The claim "Gen 12 learned I can't defend knight forks" must be backed by measured results.

## Where grove and the other repos come in
- **grove** (/Users/noah/code/ai/grove, git-style versioned file store inside one actor's SQLite, forkable): only for
  the **code-writing evolving nemesis**. The bot's code lives in a grove repo inside the bot actor; each candidate is a
  fork; the winner is a commit; generations = commit log with diffs; roll back a bad generation; `git clone` the
  bot's history. Settings-only evolution does not need grove (plain SQLite rows).
- **jom / sekali** (/Users/noah/code/jom) or **effect-contracts** (/Users/noah/code/effect-contracts): exactly-once
  promotion of the winning generation; exactly-once delivery of weekly reports/notifications.
- **rivet-faults** (/Users/noah/code/rivet-faults): crash/fault tests on the mistake bank (an attempt is never counted
  twice; an interrupted review resumes) and on promotion.
- **lawful**: optional verification of the core rules.

## Language
TypeScript with Effect throughout (RivetKit is TypeScript-first; the reusable code is TypeScript). Engines are native
binaries over UCI. Optional later: one bounded piece in Rust (engine pool supervisor or the threat checker with
`shakmaty`) benchmarked against the TypeScript version.

## Hand-written core (the author writes these by hand)
- the threat checker (a capture that is merely legal vs one that really punishes),
- mistake classification (`missed-threat`, `thrown-win`),
- drill scheduler (spaced repetition + unseen variants) and the "an attempt counts exactly once" rule,
- the explanation invariant: every square an explanation names appears in the engine line it cites.

## Launch plan (stages) — revised 2026-12-01: launch 1 is "your nemesis learns you" (see MVP.md)
1. By Dec 10: base + Drill + Challenge, hook "Can you win the position I threw?"
2. Rematch: "a bot that plays exactly what I'm worst at".
3. Evolving nemesis with forks (+ grove + agentOS).

## Research to read
/Users/noah/code/chess-coach/docs/research/*.md (engines, classification, explanations, training loop),
/Users/noah/code/chess-coach/docs/ideas/round3/*.md (the chess idea round: sol-1-climb, sol-2-nemesis, sol-3-social,
sol-4-engines, sol-5-viral-chess, sol-6-engineering, astra-1-wildcard, astra-2-new-features, map-a/b/c),
/Users/noah/code/chess-coach/docs/ideas/portfolio/06-engine-in-actor.md and 01-jom-grove.md.

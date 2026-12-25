# chess-rivet

A self-hosted chess mistake bank and learning nemesis built on **RivetKit** (`3.1.2-rc.9`), **grove** (Git-backed SQLite repository inside a Rivet actor), and supervised **Stockfish**.

Each player has two durable Rivet actors and each rematch has its own actor. Each actor has a separate SQLite database.

1. **`mistakeBank[playerId]`** — polls Chess.com monthly archives on a durable schedule (default every 5 minutes), deduplicates games by canonical external ID + PGN hash, reviews new games in resumable fenced slices using Stockfish, and publishes moment summaries to the player's nemesis actor.
2. **`nemesis[playerId]`** — embeds `grove-store` (`new Repository(sql)`) in its own SQLite database, commits one Git commit per reviewed game (`weaknesses.json`, `openings.json`, `style.json`, `README.md`, plus durable per-revision receipts under `receipts/`), and serves read-only `git clone` over smart HTTP behind an owner token.
3. **`match[matchId]`** pins a Nemesis profile, stores moves and the bot’s choice of plan, and resumes unfinished turns after a restart. Finished rematches flow back into the bank for review. Study lines stay separate.

Run `pnpm test:rivet` after setup to see [how the actors recover](#verify-recovery-locally) when a process stops during a review, publication or turn.

## Requirements

- Node.js 24.x
- `pnpm` 10.x (tested with 10.27)
- Stockfish 19 binary on `PATH` (or pinned via `STOCKFISH_PATH`)
- A local Grove checkout at `../ai/grove` with Rust and Cargo available. This project links its `packages/git`, `packages/store` and `crates/format-napi` directories. The linked checkout used for testing was at `c77c3d37397c34eaba7fe5549b4b4f83d8abdbbb`. Build the native addon on your machine before installing Chess Rivet.

```bash
pnpm --dir ../ai/grove install --frozen-lockfile
pnpm --dir ../ai/grove/crates/format-napi run build
```

## Running Self-Hosted

Install dependencies and start the self-hosted server (embedded local Rivet engine + HTTP API + read-only Nemesis Git smart-HTTP):

```bash
pnpm install --frozen-lockfile
pnpm build:web
pnpm dev
```

Open http://localhost:3001. On your own machine you are signed in automatically: the server keeps a private
owner token in `~/.local/share/chess-rivet/owner-token` (override with `CHESS_OWNER_TOKEN` or
`CHESS_OWNER_TOKEN_FILE`) and hands it only to browsers on this machine. Set `CHESS_REQUIRE_LOGIN=1` to keep the
login login form. A server that listens beyond this machine (`HOST=0.0.0.0`) requires `CHESS_OWNER_TOKEN` (24 characters
or more) and `CHESS_PLAYER`, and never signs anyone in automatically. Behind a proxy or tunnel on the same machine,
always set `CHESS_REQUIRE_LOGIN=1`: some proxies don't say that a visitor comes from outside.

[What is missing before strangers can use it](docs/going-live.md) · A `Dockerfile` for a Linux server is included,
but nobody has built it yet.
 that listens beyond this machine (`HOST=0.0.0.0`) requires `CHESS_OWNER_TOKEN` and never
signs anyone in automatically.

Or run once without watch mode:

```bash
npx tsx src/server/main.ts
```

On `SIGINT` or `SIGTERM`, the server gracefully closes the HTTP listener, shuts down the Rivet registry, stops Stockfish worker children, and stops the embedded `rivet-engine` process.

### HTTP Endpoints

- `GET /health` — public health check (`{"ok":true}`). In embedded mode, a stopped or unresponsive Rivet engine returns HTTP 503. Restart `pnpm dev` and retry the puzzle.
- `GET /status?player=<id>` — owner status summary (`Authorization: Bearer $CHESS_OWNER_TOKEN`)
- `GET /api/players/:id/status` — actor status, counts, schedules, recent timeline (owner bearer token)
- `GET /api/players/:id/games?limit=100&offset=0` — imported games list (owner bearer token)
- `POST /api/players/:id/poll` — trigger a manual Chess.com archive poll (owner bearer token)
- `GET /api/players/:id/review?gameId=<id>` — review state, moments, and timeline for a game (owner bearer token)
- `POST /api/players/:id/review` — run review slices (`{"gameId?":"...","maxSlices?":1,"sliceSize?":12}`) (owner bearer token)
- `GET /api/players/:id/timeline?gameId=<id>&limit=50` — actor timeline rows (owner bearer token)
- `GET/POST /nemesis/:id.git/...` — read-only Git smart-HTTP clone endpoint (`git clone http://x:$CHESS_OWNER_TOKEN@127.0.0.1:3001/nemesis/<playerId>.git`)

The Rivet Engine actor endpoint itself binds strictly to loopback (`127.0.0.1`) and is not proxied on the HTTP server.
Its key is made from the owner token, because RivetKit's own key for local engines is known to everybody and the engine answers any web page.
Its error reports to Rivet (Sentry) are switched off.

`GET /credits` names the projects the app stands on, with their licences.

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `CHESS_OWNER_TOKEN` | *(auto-generated on loopback)* | Bearer token for owner HTTP routes and Basic/Bearer password for read-only `git clone` of `/nemesis/:id.git`. Falls back to `NEMESIS_OWNER_TOKEN`. |
| `NEMESIS_OWNER_TOKEN` | — | Fallback owner token if `CHESS_OWNER_TOKEN` is unset. |
| `NEMESIS_INTERNAL_TOKEN` | *(auto-generated per process)* | Shared internal token used by `mistakeBank` to authenticate `nemesis.applyGame`. |
| `CHESS_PLAYER` | `nebleroni` | Default Chess.com username configured on startup. |
| `HOST` | `127.0.0.1` | HTTP server bind host. |
| `PORT` | `3001` | HTTP server bind port (`0` for ephemeral). |
| `RIVET_ENGINE_PORT` | `26420` | Loopback port for the embedded local Rivet Engine. |
| `RIVET_ENDPOINT` | *(unset → starts embedded engine)* | Optional external Rivet Engine URL; when set, skips starting an embedded engine. |
| `RIVETKIT_STORAGE_PATH` | `~/.local/share/chess-rivet/rivet` | Directory for persisted Rivet actor SQLite databases and engine state. Rivet's own default, `~/.rivetkit`, is shared with every other Rivet project, and one with a newer version makes the data unreadable here. |
| `CHESSCOM_CONTACT` | — | An address where Chess.com can reach you, sent with every request to them. Set it on a server for others. |
| `CHESS_POLL_INTERVAL_MS` | `300000` (5 min) | Chess.com archive polling interval in milliseconds. |
| `CHESS_REVIEW_WORKERS` | all cores but one, at most 4 | How many processor cores checking imported games may use. |
| `CHESS_REQUIRE_LOGIN` | — | `1` keeps the login form on this machine too. Needed behind a proxy or tunnel. |
| `CHESS_REVIEW_SLICE_SIZE` | `12` | Positions evaluated per resumable review slice. |
| `CHESSCOM_BASE_URL` | `https://api.chess.com/pub` | Override Chess.com PubAPI base URL (useful in tests). |
| `STOCKFISH_PATH` | `stockfish` (resolved to realpath) | Path to the pinned Stockfish binary. |

## Verification & Tests

```bash
pnpm check   # TypeScript typecheck (tsc --noEmit -p .)
pnpm test    # Full Vitest suite (unit, engine, grove/nemesis, HTTP/lifecycle, crash/restart tests)
pnpm test:browser
```

`pnpm test:browser` builds the web app and runs the Rematch, Take my turn, Games onboarding, Analysis, Progress, catalog puzzle, and drill feedback browser checks with local fixtures. Drill feedback uses Stockfish. Set `CHROME_PATH` to your Chrome executable if Chrome is outside the standard macOS location.

### Run the live browser checks

Install the Maia weights to exercise Maia during Rematch. [Enable Maia for Rematch](#enable-maia-for-rematch)

Export `CHESS_OWNER_TOKEN` with the same test secret in both terminals. Build and start the server with temporary actor storage and two free ports.

```bash
pnpm build:web
RIVETKIT_STORAGE_PATH="$(mktemp -d)" PORT=3001 RIVET_ENGINE_PORT=26420 \
	MAIA_WEIGHTS_DIR="$HOME/.local/share/chess-rivet/maia" node --import tsx src/server/main.ts
```

In the second terminal, import games for the default player and run the live Rematch smoke. If you changed `PORT`, update the URLs to match.

```bash
curl -fsS -X POST -H "Authorization: Bearer $CHESS_OWNER_TOKEN" \
	http://127.0.0.1:3001/api/players/nebleroni/poll
REMATCH_SMOKE_URL=http://127.0.0.1:3001 node test/web/rematch-smoke.mjs
```

Once the bank has a reviewed game with a due mistake, run `DRILL_SMOKE_URL=http://127.0.0.1:3001 pnpm test:drill:browser` against the same server. Press Ctrl+C in the server terminal when the checks finish.

## From a loss to practice

1. Import a Chess.com account in **Games**. Open a reviewed game to see its moments and timeline.
2. Open **Analysis** to compare recent rated losses or replay a single move. “In your game” follows the PGN. “Best reply” shows a Stockfish variation. Moves without a confirmed finding are marked as previews. If the review found no turning point, choose a move from the replay menu.
3. Try another move on the board. Free exploration leaves your score alone. **Practise this position** opens a graded puzzle when the bank has a supported lesson.
4. Play **Nemesis** to test a defense against the plan saved at the start of the match. The profile below the board updates as reviews finish. A plan with a playable example links to the original position.
5. In **Progress**, choose a time class or Nemesis practice. **After practice** compares equal numbers of rated games immediately before and after the first graded puzzle for a theme. Each game counts at most once per theme. The comparison uses game end times and excludes games ending in the same second as the attempt. With fewer than five games per group, it shows counts only.

## Take my turn

Open a loss in **Analysis → The moment**, pick one of your moves, then choose **Take my turn**. Play the position against Nemesis. Return through **Nemesis → Saved lines**.

- **Line A**, **B** and **C** start immediately before the same move. They share the original moves, including repetition history, and one saved opponent profile. Each continuation has its own Rivet match and recovery schedule.
- **Compare lines** scrubs through the original game and your attempts together. Shorter lines stop at their last position. Practice results stay out of your game history, ratings and mistake counts.
- **Review this line** opens the coaching journal. The three lines focus on loose pieces, forks and king safety respectively. Stockfish supplies a short continuation for live positions. Notes are private annotations. There is no remote language model.
- **+ Line** starts with the shared position and review. **Start line … with these notes** forks the current Durable Pi conversation including prior analysis. Later entries stay independent. The view shows up to 30 recent entries.
- **Train Nemesis on this plan** applies one focus to future rematches. **Return to learned plans** removes that preference. Each study has one permanent choice. Another study can set a new preference. Games already in progress keep their original opponent.

The self-hosted HTTP process stores its study index, Pi conversations and selection ledger in `CHESS_STUDY_DIR` (default `studies` under `RIVETKIT_STORAGE_PATH` or `.data`). Back these files up with the actor data. Use one HTTP process per study directory.

### Optional Jom integration

Historical play, comparison and journals work without Jom. Plan selection requires access to a separate Jom checkout containing revision `0a72634bc174e5585ae65c69a6be3d89cb15b8f3` and Node 24.22 or later in the 24.x series.

```bash
# JOM_DIR defaults to ../jom
pnpm setup:jom
pnpm test:rivet
```

Setup extracts the pinned packages into ignored local storage. Sekali records the winning plan and fences the others. Chess Rivet saves the decision receipt and practice preference together in SQLite. An interrupted selection is retried on the next study request. Without the ledger, choosing a plan returns HTTP 503 and leaves the profile unchanged.

### Live engine fork experiment

With the same checkout and the matching Alpine image at `$JOM_DIR/kunang/.cache/alpine.erofs` (or set `KUNANG_DISTRO`), run `pnpm test:jom`. The script checks the image digest, installs the guest harness dependencies under `.data` and starts an isolated local Kunang test runner with RivetKit 3.1.3.

The [recorded run](docs/experiments/rook-fork.json) starts one king-and-rook versus king search process. After a 542-node search it forks the live guest while the process waits for input. Both copies answer a different cached position without searching more nodes. Deeper searches diverge to 608 and 707 nodes. The test waits for both saves, restarts the runner and engine, and verifies that the process marker, PID, counters and cached answers survive independently.

This experiment tests a small search engine between commands. Stockfish and Maia still run on the host. Forking either engine during an active search remains untested.

## Board controls

Drag a piece or select it and then its destination. Right-drag to draw an arrow or right-click to circle a square. On touchscreens, toggle **Draw**, drag or tap, then toggle it off to play. Repeat a mark to remove it. **Clear** or Escape removes all drawings. **Sound** toggles move, capture and puzzle feedback sounds and remembers the setting in this browser.

## Puzzle lab

Open `/drills?mode=lab`. The Lab and `/wall` are hidden: they still work, but no page links to them. All five exercises work with examples, even without the Lichess catalog. They leave Daily results, Blitz scores and live game moves untouched.

- **Mate or exit** gives you five seconds to tap the mating square or the king’s escape. You can learn untimed and replay misses.
- **Change one move** lets you try a pinned recapture, rewind the king move and try again.
- **Rebuild the diagonal** lets you watch the line, restore two blockers in reverse order and play the bishop capture. Up to two lines from your latest 16 games can follow the three examples.
- **The move Nemesis didn’t play** lets you test a defense against an old knight fork. In qualifying saved **Take my turn** lines, choose **Try the old check** and then **Resume line** to return to the real game.
- **Hold the king** asks you to find mate in a later rated Blitz game. Hold the opposing king or use **Show lesson**, then release or choose **Show game** to see what happened. It uses a labeled demo until it finds both a practiced mate from your games and a later opportunity.

See [how the exercises use game history](docs/ux-round/chess-experiments.md#puzzle-lab) for sampling limits.

## Timed Blitz puzzles

Open **Puzzles → Blitz** (`/drills?mode=blitz`). Choose 1–60 seconds per move before the round. The default is five seconds. Each of the ten positions gets a fresh clock. Your time preference and personal best for each duration are stored locally per player.

Blitz and daily catalog puzzles accept the recorded move or any immediate mate. If the recorded move mates in one, another solution must also mate immediately. Otherwise Stockfish checks alternatives at 100,000 nodes per search. It accepts a forced win by mate or a move within four estimated win percentage points of the best move that also stays within 40 centipawns or retains at least a +3.5 advantage. A forced mate must stay a forced mate. These are engine estimates. A successful alternative completes a catalog puzzle with the move you actually played.

The Blitz clock stops on submission. If Stockfish cannot verify a move, **Retry check** checks that same answer without using more time.

The round starts with a breakdown of the positions. Each answer reveals where the puzzle came from. After a miss, the board shows your move and the solution. When the round ends, you can practise missed positions from your own games without the timer or open the original move in Analysis.

- Up to four positions come from trainable mistakes in your latest 50 reviewed rated Blitz games, including wins, draws and losses. Reviewed mistakes under time pressure get priority.
- Up to four short Lichess puzzles target themes flagged in at least two distinct games. The app checks your latest 50 reviewed rated Blitz games, then uses your latest 50 reviewed rated Rapid games if needed.
- Two random tactics complete the round. Extra random tactics fill gaps when your history is short. Built-in mates cover missing catalog positions.

The Lichess puzzle target starts at 1000. Rounds with catalog puzzles raise it by 100 for scores of 8–10 or lower it by 100 for 0–4, within 600–2000. Both the target and your best round stay in this browser for this player. Blitz leaves the daily queue, theme statistics and review schedule untouched.

## Verify recovery locally

Run `pnpm test:rivet` from the repository root. The tests start local Rivet runners with temporary storage. They use fixture games and a scripted bot so reply counts and move choices are reproducible.

| Interruption or change | What the tests verify |
| --- | --- |
| The bank sleeps or stops between saving a deadline and scheduling an alarm | It wakes and polls without a client request. |
| A review stops halfway through | The bank resumes from its saved position and publishes the same moments once. |
| A review stops after the Nemesis commit, before the bank records the reply | A retry finds the existing Grove receipt. The game has one commit and one timeline entry. |
| A new review lands while the profile is open | The viewer receives the new commit through a Rivet event. Replaying a receipt emits no duplicate event. |
| The match runner stops while the bot is thinking | The game keeps its original profile and records one reply, even after the player repeats the request. |
| The bot fails twice | The match stores a retry deadline, ignores early retries and finishes the turn on its own. |
| A finished match fails to import twice before a restart | The actor waits for its deadline, then imports the game once without an open browser. An invalid game stops retrying. |
| The bank saves the game but its reply is lost | The retry keeps the original game, import time and pinned profile even if a new review has arrived. |
| A study restarts after a repetition draw and independent continuations | The boards, forked journals and selected plan survive. With Jom installed, competing plan choices yield one winner. |

To see the live profile in the app, keep **Nemesis** open while a new game finishes review. The profile updates in place. A game already in progress keeps the opponent it started with.

## Current limits

- Chess.com is the external game source. Lichess positions are available separately in the puzzle catalog.
- The self-hosted setup uses one local server and Stockfish workers. Analysis previews use a local cache in `.data/analysis-cache`. The bank owns the durable review and practice records.
- Win chances are engine estimates. Changes in mistake rates describe the selected games and cannot establish how much training helped.

## Load puzzles for daily practice

Run `python3 scripts/puzzles/import.py` with Python 3 and `zstd` installed. Open **Puzzles** at `/drills` for due mistakes from your games and matched Lichess positions. The import and server share the optional `CHESS_PUZZLES_DIR` setting. [Catalog setup](scripts/puzzles/README.md)

## Enable Maia for Rematch

Rematch uses Stockfish with a limited node budget when Maia is unavailable. On macOS, install lc0 and download a Maia v1.0 model to a directory outside the checkout.

```bash
brew install lc0
mkdir -p "$HOME/.local/share/chess-rivet/maia"
curl --fail --location \
	https://github.com/CSSLab/maia-chess/releases/download/v1.0/maia-1500.pb.gz \
	--output "$HOME/.local/share/chess-rivet/maia/maia-1500.pb.gz"
export MAIA_WEIGHTS_DIR="$HOME/.local/share/chess-rivet/maia"
```

The server uses `~/.local/share/chess-rivet/maia` when it exists; set `MAIA_WEIGHTS_DIR` for another folder. If the directory contains multiple v1.0 models named `maia-<rating>.pb.gz`, the bot picks the available rating closest to its target. Set `MAIA_WEIGHTS_PATH` to use a single file regardless of rating. `LC0_PATH` defaults to `lc0` on `PATH`. `MAIA_BACKEND` defaults to `blas`.

The tested setup used Homebrew lc0 0.32.1 and the official Maia v1.0 release. The Maia maintainers identify the release as GPL-3.0 and refer to upstream terms in their discussion of the weights. [Maia v1.0 release](https://github.com/CSSLab/maia-chess/releases/tag/v1.0) · [License discussion](https://github.com/CSSLab/maia-chess/issues/76)

With the same environment, run `pnpm test test/bot` to exercise the Maia integration.

# chess-rivet

A self-hosted chess mistake bank and learning nemesis built on **RivetKit** (`3.1.2-rc.9`), **grove** (Git-backed SQLite repository inside a Rivet actor), and supervised **Stockfish**.

Each player has two durable Rivet actors, each with its own SQLite database:

1. **`mistakeBank[playerId]`** — polls Chess.com monthly archives on a durable schedule (default every 5 minutes), deduplicates games by canonical external ID + PGN hash, reviews new games in resumable fenced slices using Stockfish, and publishes moment summaries to the player's nemesis actor.
2. **`nemesis[playerId]`** — embeds `grove-store` (`new Repository(sql)`) in its own SQLite database, commits one Git commit per reviewed game (`weaknesses.json`, `openings.json`, `style.json`, `README.md`, plus durable per-revision receipts under `receipts/`), and serves read-only `git clone` over smart HTTP behind an owner token.

## Requirements

- Node.js 24+
- `pnpm` 11+
- Stockfish 19 binary on `PATH` (or pinned via `STOCKFISH_PATH`)
- Local `grove` checkout linked via `package.json` (`../ai/grove/packages/store` and `../ai/grove/crates/format-napi`, with `grove-format.node` built)

## Running Self-Hosted

Install dependencies and start the self-hosted server (embedded local Rivet engine + HTTP API + read-only Nemesis Git smart-HTTP):

```bash
pnpm install
CHESS_OWNER_TOKEN=replace-with-a-strong-secret pnpm dev
```

Or run once without watch mode:

```bash
CHESS_OWNER_TOKEN=replace-with-a-strong-secret npx tsx src/server/main.ts
```

On `SIGINT` or `SIGTERM`, the server gracefully closes the HTTP listener, shuts down the Rivet registry, stops Stockfish worker children, and stops the embedded `rivet-engine` process.

### HTTP Endpoints

- `GET /health` — unauthenticated liveness check (`{"ok":true}`)
- `GET /status?player=<id>` — owner status summary (`Authorization: Bearer $CHESS_OWNER_TOKEN`)
- `GET /api/players/:id/status` — actor status, counts, schedules, recent timeline (owner bearer token)
- `GET /api/players/:id/games?limit=100&offset=0` — imported games list (owner bearer token)
- `POST /api/players/:id/poll` — trigger a manual Chess.com archive poll (owner bearer token)
- `GET /api/players/:id/review?gameId=<id>` — review state, moments, and timeline for a game (owner bearer token)
- `POST /api/players/:id/review` — run review slices (`{"gameId?":"...","maxSlices?":1,"sliceSize?":12}`) (owner bearer token)
- `GET /api/players/:id/timeline?gameId=<id>&limit=50` — actor timeline rows (owner bearer token)
- `GET/POST /nemesis/:id.git/...` — read-only Git smart-HTTP clone endpoint (`git clone http://x:$CHESS_OWNER_TOKEN@127.0.0.1:3001/nemesis/<playerId>.git`)

The Rivet Engine actor endpoint itself binds strictly to loopback (`127.0.0.1`) and is not proxied on the HTTP server.

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `CHESS_OWNER_TOKEN` | *(required)* | Bearer token for owner HTTP routes and Basic/Bearer password for read-only `git clone` of `/nemesis/:id.git`. Falls back to `NEMESIS_OWNER_TOKEN`. |
| `NEMESIS_OWNER_TOKEN` | — | Fallback owner token if `CHESS_OWNER_TOKEN` is unset. |
| `NEMESIS_INTERNAL_TOKEN` | *(auto-generated per process)* | Shared internal token used by `mistakeBank` to authenticate `nemesis.applyGame`. |
| `CHESS_PLAYER` | `nebleroni` | Default Chess.com username configured on startup. |
| `HOST` | `127.0.0.1` | HTTP server bind host. |
| `PORT` | `3001` | HTTP server bind port (`0` for ephemeral). |
| `RIVET_ENGINE_PORT` | `26420` | Loopback port for the embedded local Rivet Engine. |
| `RIVET_ENDPOINT` | *(unset → starts embedded engine)* | Optional external Rivet Engine URL; when set, skips starting an embedded engine. |
| `RIVETKIT_STORAGE_PATH` | *(Rivet default)* | Directory for persisted Rivet actor SQLite databases and engine state. |
| `CHESS_POLL_INTERVAL_MS` | `300000` (5 min) | Chess.com archive polling interval in milliseconds. |
| `CHESS_REVIEW_SLICE_SIZE` | `12` | Positions evaluated per resumable review slice. |
| `CHESSCOM_BASE_URL` | `https://api.chess.com/pub` | Override Chess.com PubAPI base URL (useful in tests). |
| `STOCKFISH_PATH` | `stockfish` (resolved to realpath) | Path to the pinned Stockfish binary. |

## Verification & Tests

```bash
pnpm check   # TypeScript typecheck (tsc --noEmit -p .)
pnpm test    # Full Vitest suite (unit, engine, grove/nemesis, HTTP/lifecycle, crash/restart tests)
pnpm test:browser
```

`pnpm test:browser` builds the web app and runs the Rematch, Games onboarding, catalog puzzle, and drill feedback browser checks with local fixtures. Drill feedback uses Stockfish. Set `CHROME_PATH` to your Chrome executable if Chrome is outside the standard macOS location.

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

## Hand-Written Core Modules

See [`docs/HANDWRITTEN.md`](docs/HANDWRITTEN.md). The following files contain minimal Build 1 placeholder implementations intended to be rewritten by hand while keeping their tests:

- `src/domain/game-identity.ts` — canonical external ID, stable game ID, PGN hashing, duplicate vs revised-PGN classification.
- `src/domain/classify.ts` — placeholder win-chance-drop moment classifier.
- `src/actors/nemesis/update.ts` — pure nemesis profile update rule.

## Known Build 1 Limits

- **Chess.com only**: Lichess import is intentionally deferred (`docs/BUILD-1.md`).
- **No notifications / outbox**: Telegram notifications are deferred; actor timeline rows (`poll`, `reviewCommitted`, `nemesisCommit`) are persisted in SQLite.
- **No drill UI yet**: Build 1 covers Steps 1–3 (walking skeleton, grove nemesis, engine service + resumable review).
- **Additive placeholder nemesis rule**: Until `src/actors/nemesis/update.ts` is rewritten to aggregate from per-game contributions, revised PGNs for an already-applied `(gameId, profileVersion)` are recorded via a durable skip receipt in grove without re-aggregating `weaknesses.json` / `openings.json`.
- **Single-process self-hosted mode**: Embedded Rivet Engine + local Stockfish pool; Rivet Cloud and distributed multi-host worker pools are out of Build 1 scope.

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

Set `MAIA_WEIGHTS_DIR` in the server environment. If the directory contains multiple v1.0 models named `maia-<rating>.pb.gz`, the bot picks the available rating closest to its target. Set `MAIA_WEIGHTS_PATH` to use a single file regardless of rating. `LC0_PATH` defaults to `lc0` on `PATH`. `MAIA_BACKEND` defaults to `blas`.

The tested setup used Homebrew lc0 0.32.1 and the official Maia v1.0 release. The Maia maintainers identify the release as GPL-3.0 and refer to upstream terms in their discussion of the weights. [Maia v1.0 release](https://github.com/CSSLab/maia-chess/releases/tag/v1.0) · [License discussion](https://github.com/CSSLab/maia-chess/issues/76)

With the same environment, run `pnpm test test/bot` to exercise the Maia integration.

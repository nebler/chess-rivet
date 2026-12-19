# Fast UI verification

Run `pnpm dev:shots` from the repository root with Node 24, pnpm and Chrome installed. Set
`CHROME_PATH` when Chrome or Chromium lives outside the default installation path.

The command builds the frontend, seeds 30- and 1,000-game SQLite banks and
separate import states, starts the HTTP router on a free loopback port, captures
every colour theme at 390 and 1,280 pixels, and closes Chrome and the server. It prints the screenshot
directory and elapsed time. Each run has its own output under `.data/dev/`.
Set `CHESS_DEV_OUTPUT` to choose another output directory.

Run `pnpm dev:shots --serve` for interactive work. The command prints a
local URL and temporary owner token. Sign in at `/games` with
`import-discovering`, `import-index-error`, or `import-empty` to see those
states. To see the pre-import state, sign in at `/progress` with
`import-not-started`, then open Games. Press Ctrl+C to stop the server.

Fixtures use synthetic rated rapid games and legal positions around a 1,000
rating. This harness exercises the production UI, HTTP routes, game store and
drill store. It uses local fixtures for actor transport, the nemesis history and
move grading. It needs no Chess.com access, Rivet engine or Stockfish.

Set `THEME` to one theme id (`light`, `dark`) or a comma-separated list
to capture only those. Screenshots land in `shots/<theme>/<player>/<width>/`.

# One game, one story: the cross-route checker

`node scripts/dev/check-story.mjs` (or `pnpm check:story`) calls every review and analysis route
for every game on a running server (default `http://127.0.0.1:3001`) and fails when two routes
disagree about a game: its plies, win chances, mistake counts, turning points, lead move, Review
history row, version (PGN and bank revision) or the material a mistake costs. It also fails when
a route errors, is still running at the time limit (`--timeout`, 90 seconds per route) or has no
summary. It only reads. `--game ID` checks one game, `--limit N` the newest N, `--verbose` lists
every game, `--json FILE` saves the result. Exit code 0 means every route tells the same story.

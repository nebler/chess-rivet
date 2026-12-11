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

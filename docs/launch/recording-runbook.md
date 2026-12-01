# Record one game changing the nemesis profile

## Check the live schedule

Use Node 24.22.0, pnpm 11.1.3, and Stockfish 19 on the recording Mac. The engine profile uses the built-in `nn-1a298aa575a0.nnue` network, one thread, 64 MiB hash, and 100,000 nodes per evaluation. The Grove checkout used here was `464463cc822d50438ff92c5b9b406e5a1d95133e` in the sibling `../ai/grove` directory. Run `(cd ../ai/grove && scripts/build-addon.sh --release)` from chess-rivet before starting on a fresh machine. [Grove checkout](https://github.com/nebler/grove/tree/464463cc822d50438ff92c5b9b406e5a1d95133e)

From the checkout, run the commands below. The helper starts the normal server entry point with temporary storage and a 20-second interval. It uses the live archive and makes no owner API calls during the first 23 seconds after startup.

```sh
export PATH="$HOME/.local/share/fnm/node-versions/v24.22.0/installation/bin:$PATH"
pnpm install --frozen-lockfile
LAUNCH_LIVE=1 node scripts/measure-launch.mjs 1
```

For a manual terminal check from the same entry point, start the server and keep the token out of the capture. Use fresh storage so the configured interval takes effect.

```sh
export CHESS_OWNER_TOKEN="$(openssl rand -hex 32)"
export CHESS_PLAYER=nebleroni CHESS_POLL_INTERVAL_MS=20000
export RIVETKIT_STORAGE_PATH="$(mktemp -d /tmp/chess-live-recording.XXXXXX)"
export PORT=3001 RIVET_ENGINE_PORT=26420
node --import tsx src/server/main.ts > "$RIVETKIT_STORAGE_PATH/server.log" 2>&1 &
recording_server_pid=$!
```

After the startup line appears, wait at least one full interval before opening the status endpoint. The bank may have a queue of older games. Wait for a recorded nemesis commit before cloning.

```sh
curl -fsS -H "Authorization: Bearer $CHESS_OWNER_TOKEN"   http://127.0.0.1:3001/api/players/nebleroni/status
git -c "http.extraHeader=Authorization: Bearer $CHESS_OWNER_TOKEN"   clone http://127.0.0.1:3001/nemesis/nebleroni.git live-nemesis
kill -TERM "$recording_server_pid"
wait "$recording_server_pid"
```

## Capture the controlled archive replay

Use the real game [188158699936](https://www.chess.com/game/live/188158699936). The script fetches the original Chess.com archive, then serves two games through a local archive endpoint in stages. It seeds the profile with [188406794590](https://www.chess.com/game/live/188406794590), clones the profile, tags the seed commit, and releases the demo game on the next archive response. This is a staged replay of existing PGNs. The seed precedes the demo in ingestion order. The clip needs that distinction because the players originally played the games in the reverse order.

```sh
demo_path="$(mktemp -d /tmp/chess-clip.XXXXXX)/nemesis"
LAUNCH_OUTPUT="$demo_path" node scripts/measure-launch.mjs 1
open "$demo_path/timeline.html"
open "$demo_path/nemesis.html"
git -C "$demo_path" log -3 --oneline
git -C "$demo_path" diff before-demo HEAD -- weaknesses.json
```

The verified recording bundle is `.data/launch-demo/nemesis.bundle` on this machine. Clone the bundle to restore the commit history and the tag. The exported views are in the same directory. Its `before-demo` tag points to `c732206`. Its target commit is `0fa08ff`. The diff raises `gamesAnalyzed` from 1 to 2 and adds one `win-drop:blunder` observation. The position is Black to move before `8...Ne4`. Under the current classifier, the estimated win chance falls from 55% to 4%. Use that wording until the authored classifier supports a more specific claim.

Open the exported timeline for the position and UTC event rows. The loopback server requires the bearer token for the source views. The local HTML exports contain game and profile data. Review them before sharing. The clip can show the board for four seconds, the three rows for six seconds, and the matching Git hash and diff for five seconds. Label the clip “Archive replay” and mark any time compression. The poll row records completion of the archive poll and does not prove a prior actor sleep.

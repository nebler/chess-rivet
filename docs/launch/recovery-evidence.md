# Recovery evidence

Run on December 1, 2026 on an Apple M4 Pro, macOS 26.6.1 arm64, Node 24.22.0, and RivetKit 3.1.2-rc.9. Test durations cover the whole named case, including setup and assertions.

| Fault or control | Observed result | Case duration |
| --- | --- | ---: |
| Hard kill mid-review | Resumed at 8 of 17 positions, matched the uninterrupted moments, and wrote one nemesis commit | 23.750 s |
| Hard kill after Grove commit, before bank recorded reply | Reused the receipt and finished with one Grove commit and one bank publication row | 24.354 s |
| Hard kill after deadline transaction, before alarm registration | Recovered with zero follow-up actor RPCs before the scheduled work | 23.179 s |
| Natural actor sleep | Observed the sleep barrier, then the scheduled poll without an actor RPC | 2.176 s |
| Production SIGTERM test | Exited after serving an authenticated clone and stopped engine and Stockfish children | 9.791 s |

Each fault row represents one run. The review tests asserted zero duplicate commit or publication rows in their respective fault windows. The durations above are test elapsed times. The tests did not emit timestamps for the interval from kill to recovery. [Review crash cases](../../test/review/resumable.test.ts) · [Alarm fault cases](../../test/bank/alarm-recovery.test.ts) · [Production shutdown test](../../test/bank/http-and-lifecycle.test.ts)

## Production process with live Chess.com input

A disconnected clean start completed its first scheduled poll at `1796157953051` ms UTC. The poll imported 28 games across two active months. The observer waited 23 seconds after the startup marker before requesting status. The server exited 143 on SIGTERM with zero observed survivors. The separate replay in the [recording runbook](recording-runbook.md) verified the authenticated clone and matching publication hash through the same entry point.

Started `node --import tsx src/server/main.ts` with clean temporary storage, a loopback engine, real Stockfish, and a 20-second poll interval. A manual seed poll imported 28 games. The server received SIGKILL and the engine remained alive. Restarted the same entry point on the same storage and engine port. Waited 23 seconds after startup before asking for status.

The scheduled poll was recorded at `1796157856939` ms UTC, 306 ms after the stored deadline. Both active month requests returned `not_modified`, and the game count stayed at 28. Seven reviews had started or resumed scanning. The normal startup path calls `configure`, so this production run differs from the fault test that makes no follow-up actor RPCs. The restarted server exited 143 on SIGTERM and the process check found no surviving server, Rivet engine, or Stockfish processes. [Production entry point](../../src/server/main.ts)

To reproduce the production restart, start the normal entry point with the environment and temporary storage from the [recording runbook](recording-runbook.md). Run these commands after the startup line appears.

```sh
curl -fsS -X POST -H "Authorization: Bearer $CHESS_OWNER_TOKEN"   http://127.0.0.1:3001/api/players/nebleroni/poll
kill -KILL "$recording_server_pid"
wait "$recording_server_pid"
node --import tsx src/server/main.ts > "$RIVETKIT_STORAGE_PATH/restart.log" 2>&1 &
recording_server_pid=$!
```

Wait for the startup line in `restart.log`, then leave the server disconnected for one interval. Compare the stored poll row with the deadline returned by the manual seed poll. Use `ps -axo pid,ppid,rss,command` to identify the server, its Stockfish children, and the engine for this storage path before and after SIGTERM.

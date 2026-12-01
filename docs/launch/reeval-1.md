# December 9 launch scope re-evaluation

Recommend **the coach that wakes up to find your next drill**. It puts Rivet on screen using the same import the owner needs after every rated game. Keep the public Stockfish challenge from the MVP if it passes its existing gates. **Two attempts from one forked endgame** ranks second. It gives the public link a stronger technical story, but adds a new failure path to the release. Decide which clip to make on December 7, with the schedule recording path ready in either case.

Both scopes keep private Chess.com import, the SQLite mistake bank, and Drill for verified missed threats and thrown wins. Keep the pinned engine and rule versions, evidence-based feedback, UTC due dates, and the attempt receipt crash checks. Keep the MVP's 30-game baseline and prospective counts in the basic report. There is no need to finish a prospective batch by launch. Keep Maia, unseen variants, Sealed Reply, Rematch, evolving nemesis, and notifications outside the launch scope. Grove's version history earns its place when a bot's files change and players can compare or restore generations. A fixed chess position and an isolated attempt need just the saved position and move history. [Product](../PRODUCT.md) · [Architecture](../ARCHITECTURE.md) · [MVP](../MVP.md) · [grove README](/Users/noah/code/ai/grove/README.md)

## 1. Wake a sleeping coach and turn a real game into Drill

**What ships and what appears on screen.** A scheduled import wakes the owner's Rivet actor while the coach is closed. The actor finds an archived game, completes its review, and saves a verified missed-threat moment. The player opens it, marks the threatened square, and plays a defense. The reason for the schedule is visible in the outcome. The player can leave after a game and come back to practice. Show the real actor status and a recorded poll receipt linked to the game ID. Rivet documents scheduled actions and actor wake on a timer. Prove that the pinned build and launch host behave that way before recording. [Schedule and cron](https://rivet.dev/actors/docs/schedule/) · [Scheduled wake guide](https://rivet.dev/guides/agent-schedules/) · [Actor statuses](https://rivet.dev/docs/statuses/)

**Build and cut.** Use the MVP's five-minute import job and existing poll status. Record the scheduled trigger, poll timestamp, and imported game ID so the review can be traced to that run. Use the dashboard or engine lifecycle trace for sleep and wake evidence. Keep the browser disconnected during the run, then open the coach after the review commits. Record a known archived game new to the demo bank. Edit out the wait and label the time cut. Preserve the actual five-minute interval and measure archive-to-review separately. Use the existing seeded challenge for the public link. If work runs over, drop the challenge and link a read-only replay of the example with the tagged repo. Keep the owner journey and crash checks as release gates.

**Runtime risk.** jom reports that an open connection kept actors awake on rc.9 and that awaiting `c.schedule.after()` inside a SQLite write transaction timed out. Schedule outside write transactions. Keep deadlines in SQLite and reconcile them on wake or recovery so a crash between commit and timer registration can be repaired. Keep scheduled review work alive explicitly or persist the cursor for resumption. Verify a real idle-to-scheduled-wake trace with no client request, plus retry after a restart and an empty archive result. Sleep hooks can be skipped on rc.9, so use observed lifecycle status and committed receipts as evidence. [jom state](/Users/noah/code/jom/docs/STATE.md) · [Rivet lifecycle](https://rivet.dev/actors/docs/lifecycle/)

**15-second clip**

- **0–3s.** Show the game result and the Rivet dashboard row marked Sleeping. Caption “Game over. Coach asleep.”
- **3–7s.** Cut to the scheduled wake and the committed import receipt. Caption “Rivet schedule wakes the coach.” Show the same game ID in the receipt and review.
- **7–12s.** Open Drill, tap the threatened piece's square, and play a defense. Show the engine's punishment arrow on the original move.
- **12–15s.** Hold on the verdict and “Due tomorrow.” Show the public challenge link on the end card if it ships.

**First post**

> My chess coach sleeps between games. A Rivet schedule wakes it to check Chess.com and turns my missed threats into drills. Here's one from my own rapid game. [launch link]

**Delta from the MVP**

| Date | Change |
| --- | --- |
| Dec 2 | Capture a scheduled wake with the viewer disconnected on rc.9. |
| Dec 3 | Pick a verified threat from a real game for the recording. |
| Dec 4 | Add the scheduled poll receipt and exercise timer reconciliation. |
| Dec 5 | Run the owner walkthrough from a sleeping actor and check restart recovery. |
| Dec 6 | Keep the seeded challenge to one position. Prepare a replay link if it misses the gate. |
| Dec 7 | Freeze after reviewing the wake trace and owner crash results. |
| Dec 8 | Record the wake and Drill sequence and label elapsed time. |
| Dec 9 | Recheck the launch link and publish the clip. |

## 2. Fork one lost endgame into independent attempts

**What ships and what appears on screen.** Create one public challenge actor with the frozen board, replay history for draw rules, and pinned defense settings. Each new visitor gets a keyed Rivet fork of that actor. Two windows start at the same board and choose different moves. Reopen one and show its own position. Players get a retryable challenge without affecting anyone else's attempt. Developers see the source and child actor IDs and the board states diverge. Rivet documents copy-on-write storage and independent writes. Forks also inherit scheduled and workflow state, so use a static source dedicated to the public challenge. [Rivet forking](https://rivet.dev/actors/docs/forking/)

**Build and cut.** Replace visitor actor seeding with a server-side keyed fork. Keep the MVP's legal move, engine reply, ten-move cap, persisted receipts, and reconnect checks. Show the parent and child IDs from actual creation results. Commit and verify the source before opening it to callers. Route traffic only to authorized attempt keys. Allow retries against that same key and show a bounded waiting state. Each new attempt starts from the root at depth one, including retries of completed games with a fresh attempt ID. Skip visitor forks of forks, a branching UI, public counters, and any grove integration.

**Runtime risk.** In grove's 3.1.1 probes, 46 of 4,080 forks hit `depot.overloaded` with `volume_transition` and a 100 ms retry hint. All left no child and recovered on retry. Its first 1 MB read rose from 17 ms at depth zero to 98 ms at depth 16, and fork 17 failed. Those measurements belong to grove's host and version. jom observed transition refusals on rc.9 too and reports SDK retry gaps and duplicate branches on unkeyed retries. On a timeout, resolve the same key and verify the child's provenance and readiness before retrying. Bound concurrent creation, honor retry hints, and test cold starts, lost responses, root isolation, and launch-host disk headroom. Fall back to scope 1 if fork or reconnect checks fail by December 7. [grove Rivet notes](/Users/noah/code/ai/grove/docs/rivet-notes.md#forks-need-transition-retries-and-stop-at-depth-16) · [jom state](/Users/noah/code/jom/docs/STATE.md)

**15-second clip**

- **0–3s.** Show the real winning board and flash the move that threw it.
- **3–7s.** Open two attempts. Caption “Rivet forks the same saved position.” Show the shared source ID and distinct child IDs.
- **7–12s.** Play different moves side by side, then refresh one board to show its saved continuation.
- **12–15s.** Flash the position in the owner's Drill and hold “Can you win the position I threw?”

**First post**

> I threw away this winning endgame on Chess.com. My coach saved it as a drill, and Rivet forks the position into a private attempt for each visitor. Can you finish the win? [challenge link]

**Delta from the MVP**

| Date | Change |
| --- | --- |
| Dec 2 | Probe keyed forking and timeout recovery on the launch host. |
| Dec 3 | Pick the source position early and verify two legal on-screen lines. |
| Dec 4 | Keep Drill receipts on schedule and reserve time for attempt key routing. |
| Dec 5 | Exercise fork creation retries alongside the owner restart tests. |
| Dec 6 | Wire the public root, forked attempts, and reconnect path. |
| Dec 7 | Run parallel starts and lost-response checks. Choose the schedule clip if any gate fails. |
| Dec 8 | Record actual forks and divergent moves. |
| Dec 9 | Smoke-test the public link and publish. |

# Launch “your nemesis learns you” by December 9

Publish as soon as the clip, source, and recovery evidence are ready. Target December 8, with December 9 reserved for fixes before the December 10–17 application window. Lead with chess-rivet as an application of Grove and Rivet. A finished game changes a personal weakness profile, and the player can clone the history of those changes. The implementation gives Rivet engineers a concrete case to inspect: two stateful actors, scheduled work, a native engine that can be interrupted, and a durable handoff across two SQLite databases.

## Show one game changing the profile

Record one real, finished Chess.com game with a visible, attributable change. Seed the prior history so the viewer can see a pattern recur. Keep the 15-second cut readable on a phone.

- **0–4 seconds.** Show the position, the played move, and one short caption. “My nemesis saw me miss this threat again” works if the classifier and the cited engine line support it. Otherwise name the observed evaluation drop.
- **4–10 seconds.** Show three persisted timeline entries for the game: archive poll, review committed, and nemesis commit. Display the times and short commit hash. If footage compresses the wait, mark it as time-compressed. Label a manual poll or fixture replay explicitly.
- **10–15 seconds.** Cut to a pre-cloned read-only repo. Run `git log -3 --oneline` and show one line of `git show HEAD -- weaknesses.json`. Match the hash to the timeline and zoom in on the changed count.

Build one read-only view with a static board for the position, one sentence about the pattern, and the three timeline rows. Reuse the review and timeline endpoints and an existing board renderer. Refresh manually or poll over HTTP. Keep the owner token local and out of the recording. A sanitized export of real actor rows, position, and diff works as the public view. Use a disconnected capture for any claim about waking from sleep. Describe the nemesis as a profile that updates after review. Defer playable rematches, drills, forks, notifications, and public onboarding.

## Put the recovery story one click from the clip

Embed the clip at the top of the public README. Put the engineering walkthrough in `docs/launch/recovery.md`, linked directly beneath it alongside pinned source and a clean-run recipe. Give the recipe the actual Node, RivetKit, Stockfish and NNUE pins and a reachable Grove revision with native addon build steps. Use the same README URL in the application, with one sentence about the author's decision and one link to the strongest test or upstream contribution.

Walk through one failure at a time. Show how a durable cursor lets review resume after interruption, how a lease lets another worker take over, and how the fence rejects a late checkpoint or commit from the old worker. Explain the schedule gap: SQLite records deadlines and generations, schedule calls happen outside its transaction, and a recovery wake armed before commit lets the actor reconcile if it dies before installing the next alarm. Link the SIGKILL test that restarts with zero follow-up actor RPCs. Then show a retried handoff reusing the Grove receipt committed with the profile. Scope “exactly once” to the applied contribution for the game and profile version and to replay of the same revision receipt. Work may execute again. With Build 1's additive rule, a revised PGN can add a skip-receipt commit while leaving the profile counts unchanged.

Publish raw timestamps for at least five runs if feasible. Record archive visibility when observed, poll start, review commit, and Grove commit separately. Include host, runtime versions, commit SHA, Stockfish budget, game length, and warm or cold state. Report median and range with the sample count. Report resumed cursor, recovery duration, and duplicates observed over a stated number of fault runs. Refresh the existing 64-test baseline with `pnpm check` and `pnpm test`. State the archive lag, single-host scope, and classifier limits. A short clip establishes the sequence. Use the timing data for latency claims and leave rating improvement unmeasured.

## Turn one runtime finding into a maintainer-ready report

Start with the engine port diagnostic. The chess test harness records a collision with an unrelated health handler and mentions `incompatible_engine`. The pinned Rust source tells a more precise story. The embedded startup probe is in the shared `engine-process` crate, outside the NAPI wrapper. In `probe_existing_engine`, a successful JSON response with no `runtime` takes the `PortOccupied` branch with runtime “unknown”. The old-engine compatibility check follows an explicit engine runtime marker. Reproduce the actual installed rc.9 bundle with a loopback listener returning `{"ok":true}`, compare a free port and a genuine engine response, and record the full diagnostic. File only the mismatch or usability issue the run establishes. [Pinned engine-process source](https://github.com/rivet-dev/rivet/blob/v3.1.2-rc.9/rivetkit-rust/packages/engine-process/src/lib.rs)

For scheduling, reduce the rc.9 transaction timeout to one actor and a bounded `schedule.at` call inside a SQLite write transaction, with the same call outside as the control. Compare natural idle wake with the viewer disconnected against an open connection. Ask which effects are contractual across wake and restart. If the behavior is intended, offer a docs PR with deadline reconciliation and the commit-to-registration failure case. Check prep drafts and the tracker for overlap, especially R31 for connection behavior and R41 for lifecycle hooks. Keep private security material out of public artifacts.

Use the prep drafts' format: one runnable command, clean storage, exact versions and OS, expected and actual output, repeats and a passing control. Rerun on the newest release candidate and stable version where applicable. Cite the source path, distinguish observed behavior from diagnosis, and share the smallest standalone repro. One verified report or docs patch is enough. Maintainer replies can follow launch.

## Make the author's work reviewable

Personally rewrite `game-identity.ts`, `classify.ts`, and `nemesis/update.ts` before applying. Keep the existing tests. Add focused cases for duplicates versus revisions, player perspective and a threat punished in the cited line, and a pattern threshold across distinct games. Keep explicit revision-skip behavior if replacement accounting cannot be verified against existing data. Label the chess rules the classifier actually implements.

Make one reviewable commit per rule with the edge case and test in its message. Update `docs/HANDWRITTEN.md` from a work list to a record with commit links, fixtures, and attribution for agent-built infrastructure and reused code. Add a short design note explaining one choice, such as counting distinct games and handling revised PGNs. Rehearse tracing the rule from fixture through the Grove diff. Use this as owned TypeScript application evidence alongside the application plan's separate Rust work sample.

## December 2–9

| Date | Deliverable |
| --- | --- |
| Dec 2 | Reproduce scheduled wake and clone on the recording host. Hand-write identity rules. Pick the finished game and capture the prior profile. |
| Dec 3 | Hand-write the classifier and verify the chosen move against its cited line. |
| Dec 4 | Hand-write profile aggregation. Check duplicate and revision behavior against the real repo diff. |
| Dec 5 | Finish the read-only view and record a rough cut. |
| Dec 6 | Capture timing samples and rerun crash tests. Try the port and schedule controls. |
| Dec 7 | Freeze scope. Write the recovery note and ownership record. Prepare one upstream contribution if verified. |
| Dec 8 | Record and publish after the checklist passes. Add the verified URL to the application packet. |
| Dec 9 | Fix broken links, playback, or setup. Publish the fallback if needed. |

Before publishing, check signed-out playback and links, remove credentials and private data, verify the displayed hash against the clone, and rerun the documented checks. If time runs out, publish a labeled local recording with a static board and captured timeline, terminal Git history and diff, the README, and a short linked recovery note with raw evidence. The three owned rules and their attribution remain the application gate. Cut hosted UI and upstream filing before cutting the evidence.

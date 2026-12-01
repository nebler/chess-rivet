# Get to a daily drill by December 3

Open one bookmarked page after playing rapid. See a position from your own game, identify what the opponent could take, play a defense, and replay what would have happened. On the next visit, the page should have something ready even if Chess.com has yet to publish another game. At roughly 687 rapid, with a goal of 1500, the first habit to train is checking the opponent's existing threat before choosing a move. The author's review found this failure in 64% of blunders. The second habit is keeping a simplified win, which the author threw in 23 of 94 losses. Use those observations to choose exercises and establish a fresh, comparable baseline for measuring transfer. [Product](../PRODUCT.md) · [Drills and transfer](../chess/03-drills-transfer.md)

## Rank by player value per unit of effort

| Rank | Increment | Smallest useful version |
| --- | --- | --- |
| 1 | Drill UI | One playable board and a short replay from the author's own games. This delivers practice immediately with a few curated positions. Reuse the board and interaction code. |
| 2 | Real classification | Automate high-confidence missed threats first, then add simplified-win crossings. This is the largest step toward a queue worth returning to. The main cost is engine confirmation and replay integration. |
| 3 | Drill scheduling | Read due rows on page open. Commit one graded first attempt and one due-date change per assignment. A small rule makes the existing positions useful on days without new games. |
| 4 | Progress and transfer | Freeze the cohort cutoff immediately. Later, render a 30-game count table backed by uncapped review evidence. Accurate measurement costs more than drawing the report. |
| 5 | What my nemesis knows | Owner-only summary of two learned weaknesses, a recent example that opens as a drill, and the source grove revision. This helps the player choose what to practice and doubles as an application demo. |
| 6 | Actor timeline | Latest game's persisted poll, review, and nemesis commit rows with times and hash. Cheap because the endpoint exists. Its player value is mainly explaining an empty or stale queue. |

Ranks reflect repeat player use. Build the first two together. Capture transfer data during classification and move visible reporting behind the daily loop. The timeline can fit in spare time because Build 1 already records the events. The Dec 10–17 application window leaves time after this slice to exercise the loop and record real evidence. Follow Build 1's self-hosted Chess.com scope and use an already archived game for a reproducible demo. [Build 1](../BUILD-1.md) · [MVP](../MVP.md)

## December 1 · Practice real positions

**Author.** Pick three to five positions from completed personal rapid games, mostly missed threats with one simplified win. Check the original history, victim square, punishment and at least one safe move. Write the capture verifier in `threat.ts` from the threat notes. Start with immediate captures. Skip pass probes in check and skip ambiguous victim squares. Check legal exchanges and confirm material gain and evaluation with a replayable forced line. [Threat rules](../chess/01-threats-tactics.md)

**Agents.** Port chess-coach's Effect UI `src/web/Board.ts`, the board CSS, and relevant solve and reveal pieces from `BoardPanel.ts` and `Coach.ts`. Adapt their model to the Rivet HTTP API and serve a single local owner-auth page. Reuse orientation, drag/tap, arrows and move feedback. Keep answer evidence server-side until submission. Use curated positions through the same drill interface as future automated moments. Wire legal replay, typed scores and forced-root Stockfish searches through the existing engine service. The old coach is a source for UI and replay ideas. Its grading and explanations need to follow the pinned Rivet rules. [Grading and explanations](../chess/04-classification-explanations.md)

**Acceptance.** On a narrow viewport and desktop, finish a real personal drill by marking the victim square and moving a piece. Reveal the punishment and defense as SAN plus arrows from legal replay. Verify Black orientation and both tap and drag. Ask the author to finish three positions in under five minutes. Save the first-session timestamp in UTC for the baseline cutoff.

## December 2 · Put new games into the queue

**Author.** Write `classify.ts` to match the actual punishment against the verified hypothetical capture, confirm the inclusive 12-point missed-threat drop, and require a verified defense. Grade each submitted defense against the nominated capture and the unrestricted best reply. Accept alternatives within five points of best if they neutralize the threat and avoid a new forced mate. For conversion, record the first simplified entry at 90 or above with at most six non-pawn, non-king pieces across both sides. Use the first confirmed crossing below 90 from a qualifying root in an eventual draw or loss, including a confirmed 93 → 87. This explicitly adopts the crossing rule from chess/04 over chess/02's extra 12-point engine-only floor. For the first conversion drill, ask the player to keep the win for one move and show the continuation. [Endgame rules](../chess/02-endgames-thrown-wins.md) · [Grading rules](../chess/04-classification-explanations.md)

**Agents.** Run confirmation as bounded resumable review work. Publish up to two verified drills per game and retain uncapped event counts and conversion entries, including successful conversions. Start with newly reviewed games and a bounded historical sample for the author to check. Version the evidence and keep historical rechecks out of the additive grove update until contributions can be replaced safely. A new profile version by itself can count a previously applied game again. Use the existing commit fences and receipts. [Build 1 fixes](../reviews/build-1-fixes.md)

**Acceptance.** An imported finished game produces a drill with real evidence or a completed review with zero drills. An even exchange and a threat created only by the actual move both fail classification. A confirmed 93 → 87 qualifies and 99 → 91 preserves the win. An interrupted or inconclusive probe yields no graded drill. Restart mid-review and confirm one published result and one applicable grove contribution.

## December 3 · Make the next visit effortless

**Author.** Write the pure `nextDue` rule and define the attempt receipt invariant. A clean first solve advances through 1/3/7/14 days, a miss or hint resets to tomorrow, and an illegal move or inconclusive judgment leaves the deadline eligible. Use a five-drill session with at most two new personal positions. [Scheduling rules](../chess/03-drills-transfer.md)

**Agents.** Store attempts and due dates in bank SQLite. Stamp assignment IDs and atomically apply the receipt and due-date update. Surface the next drill and when more are due. Reserve the latest 30 eligible pre-training games and the first 30 after the cutoff under one classifier version. The first report can show cohort completeness, misses per game and per 100 player moves, plus wins, draws and losses per qualifying conversion opportunity. Add the threat-opportunity rate once the scanner checks good moves too. Treat 30 games as descriptive. If the daily checks pass, add the latest-game timeline and the grove-backed owner summary. Unseen variants and multi-move conversion can follow observed use.

**Acceptance.** Reload tomorrow with no new import and see yesterday's due drill. Submit the same assignment concurrently and again after restart and get one attempt and one interval change. Open a learned weakness and reach a real drill tied to its source. Use the loop after actual rapid play before recording the application demo.

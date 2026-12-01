# Chess Rivet MVP

Launch by the evening of **December 9, 2026**. The first release is a personal Chess.com rapid coach for Noah's `nebleroni` account, with a public, signup-free endgame challenge. Finish a rated 10+0 game, open the coach, and pick a mistake from that game once the public archive exposes it. Name the opponent's threat, play a defense, and see the engine reply that explains the verdict. The coach saves the result, tells you when the position returns, and shows how often the same mistakes recur in your next rated games. If the game has no qualifying mistake, show that it was reviewed and offer the next due drill. The public link opens directly at a real winning position Noah lost: “Can you win the position I threw?”

## Must-have scope and acceptance

**Scheduled import and mistake bank.** Start with the latest 30 eligible pre-launch games and prioritize newly archived games over backfill. Poll the current Chess.com monthly archive every five minutes and check the previous month on rollover. Provide a rate-limited manual refresh and show last successful poll, review status, and retryable errors. Use a single private owner login for training and progress. Public visitors get only the published challenge.

- In a launch-host run with at least five newly archived games of up to 120 plies, each has a completed review in the bank within 15 minutes of the first observation by an independent one-minute archive sampler. Record game-end-to-archive separately. A slow or longer game remains queued with visible status.
- Poll the same archive twice, including after a worker restart. Each eligible game ID has one completed review and each qualifying ply has one moment for the pinned analysis version. Review completion and moments become visible together. A replay after an interruption can finish the job. A clean game appears as reviewed with zero drills.

**Drill is in, with two narrow kinds.** For missed threats, ask for the target square before the player submits a legal defense. Grade threat recognition separately from move quality. For a thrown win, ask for a move that preserves the win. Reveal the played move, punishment and better line only after submission. Offer at most two trainable moments per game. Return a missed drill tomorrow. After clean solves, wait 1, 3, 7 and then 14 days between reviews, holding at 14. Use UTC for due times.

- Pin Stockfish build, budget and rule version. Start with the existing 12-point win-chance drop for drill candidates. A missed threat requires a legal capture in the pass line that the real move also allows, a verified meaningful loss and a verified defense. Skip in-check and ambiguous threat prompts. A simplified win starts at ≥90% engine-derived win chance with at most six non-pawn, non-king pieces in total, queens included (the versioned rule in ARCHITECTURE.md; same definition as the 23-of-94 statistic). Record at most one qualifying entry per game. An eventual loss is a thrown win for reporting. Offer a drill only when analysis identifies a specific move that drops below the threshold.
- On a reviewed fixture set, accept two different safe defenses to the same threat when each avoids the verified punishment and scores within five win-chance points of best. A move in a conversion drill must also preserve the winning threshold. Illegal moves leave the attempt untouched. Each named square in feedback appears in the cited legal continuation. Use a replayable line alone if a sentence cannot pass that check.
- Interrupt judging before commit and drop the response after commit using `rivet-faults` or an equivalent process-kill harness. Retry with the same attempt ID. One committed verdict increments practice once and advances the due date once. Retry after commit returns that verdict. A conflicting submission under the same ID is rejected. Reopening after the due time shows the drill even if the actor slept or restarted.

**Progress is in as one report.** Show practice and real-game outcomes side by side. Keep the baseline on the same rules as future games. Scan all eligible games and relevant plies for the report. Apply the two-moment cap only to training selection.

- Load 30 completed pre-launch reviews and three completed post-launch reviews. The report shows a baseline of 30 and a prospective batch marked 3/30, with raw counts and matching rates. Add a win, draw and loss from qualifying simplified positions. All three enter the conversion denominator once each. If zero games qualify, show the conversion rate as unavailable.

**Challenge is partially in.** Handpick one short, verified thrown win from Noah's archive. Visitors start from that exact position against node-limited Stockfish, with a fresh attempt actor per visitor session. Reconnect restores board and move history. Show the original blunder after the visitor finishes. Pick an ending with a short forced mate at the pinned defense setting and cap the attempt at ten visitor moves. Label checkmate as converted, chess draws as drawn and a cap as unfinished.

- Two fresh browser sessions open the same URL without signup. A move in one leaves the other board untouched. Refresh after submitting and resend the same move command. The visitor sees the same resulting board and reply, and the terminal outcome records once. A reference line reaches checkmate within the cap on the launch host. Replay the source history through the seed so draw adjudication can use it.

## Should-have and cuts

If the core passes by December 7, add a small set of held-out, naturally occurring positions including quiet controls. That tests threat recognition on unfamiliar boards. Otherwise label the practice results as personal-position recall. A second shareable ending, aggregate challenge counts and an isolated fork-versus-seed test come after that. The launch URL needs one good board.

**Sealed Reply is out** because hidden friend moves add authoring, spoiler state and another participant. **Rematch is out** because full games and adaptive weakness targeting require a separate opponent loop. **Evolving nemesis is out** because candidate evaluation and promotion have no launch dependency. Also cut Maia/lc0 integration, mandatory forking, generalized share creation, leaderboards, Lichess, notifications and broader account onboarding.

## December 2–9

| Day | Author writes by hand | Reuse or generate |
| --- | --- | --- |
| Wed 2 | Write game and attempt identity rules. Prove a scheduled actor can fetch and persist one live review on the intended host. | Bring over `ChessCom`, `Engine` and `Review`. Reuse deployment scaffolding. |
| Thu 3 | Write the threat verifier, simplified-win classifier, batch denominators and evidence checks. Fixture a false threat, both colors and a drawn conversion. | Reuse PGN replay, win chance, UCI and line rendering. Start the baseline backfill. |
| Fri 4 | Write the SQLite attempt transaction, conflict handling and due-date transitions. | Reuse `judgeMove` and board controls. Generate request wiring and basic screens. |
| Sat 5 | Run the owner journey against a fresh game. Write the test oracle for restart and lost-response cases. | Reuse progress components and fault harness. Wire report, poll status and reconnect. |
| Sun 6 | Curate the shared ending and implement its legal move, reply and terminal-state transitions. | Reuse board, Stockfish worker and actor receipts. Generate the landing view around the board. |
| Mon 7 | Rehearse on the launch host, inspect mislabeled moments and run the crash cases. Freeze scope at day's end. | Script benchmark sampling and save raw results. |
| Tue 8 | Write the engineering walkthrough and record the real clip. Verify the issue reproduction against the pinned Rivet runtime. | Reuse a verified issue from the prep work if relevant. Assemble the README, quickstart and application links. |
| Wed 9 | Reserve the day for regressions and deploy fixes. Run the owner and two-visitor smoke tests, then launch that evening. | Reuse scripts for the final sweep and capture final benchmark metadata. |

Keep authored rules, failing fixtures and fixes in small reviewable commits. Document actual AI assistance so reviewers can trace the hand-written work. Use the prep plan's December 10–17 application window for packaging and follow-up. The December 17 submission target leaves room to add real post-launch observations.

## Demo and application

**Requirement (2026-12-01): the first clip must visibly feature a Rivet capability and, if it fits, grove.**
Revised from launch/reeval-1.md (schedule wake, ranked first) and launch/reeval-2.md (one attempt actor per
visitor + a read-only grove repo for the featured endgame). Decide on Dec 7 whether the grove beat is in; the
schedule-wake recording path is required either way.

- **0–4s** Phone/laptop closed. On screen: the owner's actor status "sleeping" → Rivet schedule fires → actor
  "awake" → "imported game 1886… · reviewed · 1 missed threat" (real poll receipt with the game ID; label the
  edited wait).
- **4–8s** Open the coach: Drill. Tap the threatened square, play the defense, verdict with the cited line.
- **8–12s** The shared endgame in two browser sessions side by side: different moves, refresh one, its own line
  comes back. Caption: "One Rivet actor per attempt."
- **12–15s** (if grove is in) terminal: `git clone …/challenge.git` → two branches, "my throw" and "a real
  conversion", as PGN. Otherwise: "Can you win the position I threw?" with the link.

Fallback (from reeval-1): if the challenge misses its gates, drop it and link a read-only replay of the drill
example; the owner journey and crash checks stay release gates. Forking every visitor's copy (instead of a fresh
attempt actor) stays a post-launch upgrade unless it passes its smoke test on the pinned build by Dec 7.

The exact chess rules for threat.ts, classify.ts, schedule.ts, transfer.ts, judging and explain.ts come from
chess/01-threats-tactics.md, 02-endgames-thrown-wins.md, 03-drills-transfer.md and 04-classification-explanations.md
("Implementable rules" sections, with fixtures; thresholds marked provisional there stay provisional).

**X post** “I threw away this winning endgame on Chess.com. Now my coach turns those mistakes into drills and tracks whether I repeat them in rated games. Can you win the position I threw? [challenge link]”

**README headline** “Train the mistakes from your Chess.com games.”

**Application links** Lead with the tagged repo and playable challenge. Link directly to authored commits and the crash-test command. Include a short write-up of the SQLite receipt, actor wake and retry behavior, the reproducible benchmark with raw samples, and one upstream issue with a minimal reproducer and pinned version. If chess uncovers no confirmed bug, use a relevant verified Rivet prep issue and describe its provenance. Skip the issue link if no relevant public report exists.

## Launch metrics and failure

- **Training** Report unique committed first attempts, hints if shipped, clean solves and due-drill returns. Show counts separately for repeated and held-out positions when available.
- **Transfer** Compare rated 10+0 batches of 30 by blunders per game, confirmed missed threats per 100 player moves and wins/draws/losses among games reaching a qualifying simplified win. Report opponent rating ranges and partial batch sizes. The older 260-game analysis motivated the product. Use the newly recomputed baseline for comparisons. Treat changes as observed recurrence, with a longer series needed to judge whether training helped.
- **Reliability and play** Report archive-to-review and cold/warm challenge click-to-play p50/p95 with sample size, host, engine budget, failures and raw runs. Report injected restart cases and observed duplicate credits. Count challenge starts after the first legal move and report terminal outcomes per start, with unfinished attempts visible.
- **Failure** Hold launch for duplicate credit, cross-visitor state leakage or an owner journey that cannot finish on the host. Call the latency goal missed if any of the five qualifying smoke games exceeds 15 minutes. After the first full prospective batch, flat or worse recurrence means the MVP has yet to show improvement. Zero completed visitor attempts outside author testing in the first week means the share experiment has yielded no evidence of play-through.

## Five risks to the date

1. **Archive lag or throttling.** Back off on errors, show archive status, and retain refresh. Use a previously archived real game for the demo. Keep scheduled discovery in the release gate.
2. **Review takes too long.** Run one bounded native worker with interactive priority between analysis jobs or chunks. Cut backfill beyond the baseline and retest a lower pinned search budget against the fixtures before changing it.
3. **Noisy labels or misleading feedback.** Restrict Drill to verified captures and simple endings. Use line replay and spot-check positive and rejected examples before recording.
4. **Rivet integration or fork trouble.** Ship independent visitor attempt actors seeded from the same immutable position. Pin the runtime and use a supported host with an external native engine process if colocation blocks deployment. Keep the crash checks.
5. **Opponent quality or ending length.** Use node-limited Stockfish from day one. If the chosen ending runs long, switch to a verified shorter mate from a real game and keep the exact position playable.

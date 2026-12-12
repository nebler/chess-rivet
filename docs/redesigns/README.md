# Chess Rivet redesign studies

Open the [interactive gallery](index.html) locally. Click a preview, then switch between Fit, Phone and Desktop. The screen size control keeps the current position. Switching concepts resets the demo. These studies use illustrative positions and local state. They don't read or change your account.

## What makes the app feel sparse

The best part of the product is that one mistake can become a puzzle, an alternative game and a plan for a future opponent. You can play for quite a while without seeing that connection. A generic turn heading occupies the most visible space in a match, the example position sits below it, and the progress report opens with an aggregate. On a phone the evidence and the action can be several screens apart.

**Give each session a specific position and a recognizable rival.** Show the same position, move number and motif as you travel between pages. For example, open a real game at a missed fork, play a defense, see the reply, then test the idea against Nemesis. Keep the final question for the next set of real games. Did this pattern show up less often?

| Try | First interaction | What to use in the product | Tradeoff |
| --- | --- | --- | --- |
| [Night Shift](nightshift/index.html) · [review](nightshift/review.md) | Capture on d4 with the selected knight. Watch the owl respond. | Lead direction. Give Nemesis a face, keep its plan by the board and use the opponent's response as the visible sign of life. | A busy opponent can distract during calculation. Keep it still on the player's turn. |
| [Matchbook](matchbook/index.html) · [review](matchbook/review.md) | Play Qxf7# and replay the line. | A strong daylight theme and an illustrated daily position worth coming back for. | Editorial art takes space. Put it behind the puzzle and tools in the phone reading order. |
| [Atlas](atlas/index.html) · [review](atlas/review.md) | Select two different islands and compare the puzzles. | Organize practice around recurring patterns. Make the next exercise visible on Progress. | Keep an equivalent list for fast navigation. Never force a trip through the map before a timed round. |
| [Studio](studio/index.html) · [review](studio/review.md) | Scrub through a game and branch at a critical turn. | Use the timeline for analysis and comparing alternative moves. | Keep a single position visible at phone width. Simultaneous miniature boards are hard to read. |

Keep one visual language across the actual product. For a first build I would use Night Shift's board, type and rival throughout, with Studio's replay controls adapted to the same style. Prototype the other two as alternatives before committing to an illustration system.

## Interaction review

The following is a product and source review. It separates changes already made to the boards from proposed work. Each linked review above describes its own Chrome checks and simulation limits.

| Area | Interactions and states | Proposed change |
| --- | --- | --- |
| Access and navigation | Local sign-in, owner form, sign-out, failed sign-in, theme radios, direct links, Back | Keep the requested destination visible on retry. Label the account switch with the active player. Preserve keyboard focus when a profile refreshes. |
| Games | Import, review in progress, refresh, failed fetch, empty history, pagination, game selection | Make the first reviewed position playable while more games arrive. Keep the import count and retry on the same row. |
| Game report | Result, position links, pending review, missing game, repeat review request | Pair the largest confirmed mistake with one action to play from that move. Preserve the opponent and move number through the handoff. |
| Board | Press, tap pair, drag, capture, cancel, keyboard, promotion, drawing, sound, flipped side, read-only replay | **Implemented** immediate high-contrast dots and capture rings, legal-only drag outlines and cancellation. Keep annotation gestures separate. Next, put the active tool and side to move along the same edge on every board. |
| Daily and targeted puzzles | Threat-square question, lead-in replay, hints, legal alternatives, promotion, result, retry, defer, finish | **Implemented** a clearer instruction for the square step. Next, keep the board in place when feedback arrives. Compare the player's answer with the played game and best defense one line at a time. |
| Blitz | Duration, start, deadline, check and retry, miss, timeout, next, best, recap, practice | Reserve a fixed strip for time, turn and score. Keep the player's move and the solution together. Let a missed personal puzzle open untimed practice from the recap. |
| Nemesis and profile | White, Black, random, restore, thinking, retry, resignation, checkmate, draws, import, profile and evidence updates | Keep the in-game plan pinned. Give the latest profile a separate label and let the player open its example without losing the board. Distinguish the saved game from a pending review. |
| Saved lines and coaching | Take my turn, switch or fork, compare, scrub, annotate, inherit notes, choose or clear future plan | Compare the original with one branch at a time on phones. Show whose turn it is and where the lines differ. Keep an unsent note if a request fails. |
| Analysis | Game picker, keyboard tabs, streak scan, partial failure, prediction, change guess, reveal, moment picker, replay, engine reply, retry, no confirmed event | Use the same move strip throughout. Keep the result hidden before a guess. Pin the selected turn when the player tries a defense, and preserve the return link. |
| Progress | Time class, game window, theme, trend, raw counts, practice comparison, retry and sparse samples | Pair the recurring pattern with a playable example and show counts before conclusions. Keep rated games separate from Nemesis practice. Avoid implying practice caused a rating change. |

## Where motion earns its place

The timings below reuse [the board motion tokens](../../src/web/motion.css). For reduced motion, show the final state immediately and keep the text cue. Limit hover effects to a fine pointer that supports hover.

| Location | Current behavior | Purpose and frequency | Proposed motion |
| --- | --- | --- | --- |
| [Rematch status](../../src/web/rematch/App.ts#L336) | Thinking and retry text occupy the side column. | Make the reply feel like an opponent's action, once per bot turn. | Tilt the rival's head once on thinking and settle on reply. Use transform over 200 ms with var(--m-out). Keep the text live during recovery. |
| [Explanation](../../src/web/puzzles/App.ts#L428) | The verdict can change the height above the controls. | Connect the answer to its explanation, once per puzzle. | Reserve the space first. Fade the new caption from 0 to 1 with opacity over 200 ms using var(--m-out). Never delay Next. |
| [Study comparison](../../src/web/rematch/studies.ts#L72) | The range input rebuilds every figure while scrubbing. | Keep the two lines aligned during occasional comparison. | Reuse the board nodes, coalesce input to one paint per frame and follow the thumb immediately. On a single-step button move, translate the changed piece over 200 ms with var(--m-travel). |
| [Profile refresh](../../src/web/nemesis.ts#L66) | New evidence replaces the embedded document. | Show what changed after a review, occasionally. | Preserve focus and expansion, then fade just the changed count from 0.6 to 1 over 200 ms with var(--m-out). |

**Keep these still.** Legal moves and keyboard focus are read on every turn. A delayed dot costs thinking time. Animated tick digits compete with the position in Blitz. Staggering the game list delays scanning and risks moving a tap target. A progress graph that draws itself makes the player wait to compare samples.

## Verification

The production change passed TypeScript, 32 focused tests and the browser suite. The suite uses fixture data for desktop and emulated mobile play, including press before drag, square selection, captures, Escape, drawing, puzzle grading, match recovery, studies, and report navigation. The design files demonstrate representative flows. They are separate from the live backend. Physical devices, screen readers and every combination of errors and input methods have not been verified.

# Daily puzzles · full-board replay

Across ten rounds, the mean rose from **81.1 to 83.7 out of 100**. The last panel gave the highest score in this series. The biggest change was simplicity, up 0.67/10. Chess visualization rose 0.40. Interaction polish moved only 0.03. Opus gave the last build a slightly lower total than the first. No build reached 9 in every category from every judge.

The main question was whether a player who struggles to imagine a line can follow a fork, the king’s reply and the capture. In the [previous round](simplicity.md), the recap tried to fit both the final position and the earlier tactic on a phone. Now you can return to the exact earlier position on the full board. The first attempt still asks you to play the capture.

## How to read the scores

Astra, Neon and Opus each reviewed ten sets of screenshots. The brief requested the double check at 1440px and four phone views at 390px covering a skewer hint, a missed defense, the capture and the fork replay. The three synthetic positions and navy and ice palette stayed fixed. Reviewers received no previous scores or target. Some feedback arrived while another iteration was underway and informed the following builds.

The [earlier reference assessments](council.md#reference-scores) stayed fixed throughout. Lichess scored 78.5, ChessPuzzle.net 76.4, Chess.com 75.0 and ChessTempo 60.5. Those assessments used different evidence and tasks. This exercise cannot establish a ranking against live sites. Screenshot ratings are subjective and small differences can reflect reviewer variation. They say little about physical touch response or learning over time.

| Round | Build | Astra | Neon | Opus | Mean / 100 |
|---|---|---:|---:|---:|---:|
| 1 | `b92ac05` | 83.75 | 79.30 | 80.15 | 81.1 |
| 2 | `2129664` | 84.45 | 80.10 | 77.00 | 80.5 |
| 3 | `4f12327` | 84.95 | 83.00 | 77.85 | 81.9 |
| 4 | `faf678c` | 84.95 | 80.30 | 78.00 | 81.1 |
| 5 | `9e97be9` | 86.25 | 81.65 | 79.35 | 82.4 |
| 6 | `e7a9d4a` | 85.65 | 83.80 | 77.90 | 82.5 |
| 7 | `1034c6a` | 86.15 | 83.65 | 76.20 | 82.0 |
| 8 | `00146d3` | 86.45 | 83.55 | 77.60 | 82.5 |
| 9 | `faf5683` | 86.35 | 83.15 | 79.75 | 83.1 |
| 10 | `b6c857d` | 87.80 | 83.30 | 79.85 | 83.7 |

| Category | Weight | First / 10 | Last / 10 | Change |
|---|---:|---:|---:|---:|
| Intuitive UX | 20% | 8.30 | 8.37 | +0.07 |
| Chess visualization | 20% | 8.13 | 8.53 | +0.40 |
| Visual design | 15% | 8.10 | 8.33 | +0.23 |
| Simplicity | 15% | 7.77 | 8.43 | +0.67 |
| Interaction polish | 10% | 7.90 | 7.93 | +0.03 |
| Creativity and identity | 10% | 7.97 | 8.03 | +0.07 |
| Coaching | 10% | 8.53 | 8.73 | +0.20 |

## Decisions by round

1. Reused the last verified baseline. All three reviews found the small diagram or its second target hard to read.
2. Named both tactics, outlined the second target and simplified replay exits. All three still found the miniature hard to read.
3. Replaced the miniature with three selectable positions on the main board. Two reviewers found the selected step hard to distinguish.
4. Used amber for the queen and green for checks. Short arrows and marks near the edge of the board remained hard to read.
5. Ringed the target and capture and strengthened the active step. Each judge flagged the hint or its controls.
6. Moved site navigation and account settings into a native Menu on phones that support popovers. Daily, Blitz and drawing stayed accessible. Two reviewers identified a weak skewer clue.
7. Separated the arrowheads from the pieces and added contrast behind the skewer line. Reviewers disagreed on how much of the diagonal to show before revealing the target.
8. Marked the capture after the king moved in replay. All three judges read the blue forward action as a second selected step.
9. Reserved the fill for the current move and gave the next move a chevron. Hid Clear until a drawing exists. Two judges found the changing replay label and exit size distracting.
10. Stabilized labels and the exit button, restored the border on Previous move and fixed keyboard navigation after the capture. All three flagged the redundant turn message or unclear action, and two found the short fork arrow cramped.

The final edits in `253f31e` were tested separately and received no extra score. We softened the selected move, strengthened the adjacent diagonal arrow and shortened the captions. The exercise now asks for a move directly above two controls. The first skewer hint runs just beyond the center of the square the king left. The second identifies the target.

## Tradeoffs

- Earlier checks belong to the position with the king on e8. Drawing those attacks on the final board with the king on d8 would teach the wrong geometry. Replay restores the former position, including the queen on a6.
- A full line to the queen on the first hint gives away the capture. Stopping at the old king square can suggest a legal move there. The shorter guide and the words “Look past d2” are a compromise worth testing with players.
- Drawing stays available in review so a player can trace a reply. Clear appears only when there is a mark to remove. The menu takes an extra tap to reach the other pages on small screens.

## Checks

All ten builds had passing web builds, TypeScript checks, tactical walkthroughs at 390 and 1440 pixels and 36 Daily and Blitz layout checks across nine widths in Chromium and WebKit. The entry checks cover horizontal overflow. The tactical walkthrough uses Chrome with synthetic responses and verifies a single graded submission across the line. It covers both board orientations. Added checks cover the phone menu, marks, replaying the reply, keyboard navigation and stationary replay controls.

The final build also passed a 360 × 740 walkthrough with a long opponent name, light mode and reduced motion. Two Stockfish tests exceeded their deadlines in the first parallel run. Both passed in isolation and all 119 targeted tests in 15 files passed together with one worker. The complete browser suite passed on round 10 and again after the final edits. In the last run the 390px board stayed at 165px from the top during Daily tap and drag captures and at 181px during a Blitz tap capture. At 1440px all three stayed at 159px. These are browser measurements on synthetic games.

## Individual scores

Values out of ten follow the order of the category table. Weighted totals and changes use unrounded scores.

| Round | Judge | UX | Chess | Design | Simplicity | Polish | Identity | Coaching |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | Astra | 8.6 | 8.5 | 8.3 | 8.4 | 8.2 | 7.6 | 8.7 |
| 1 | Neon | 8.2 | 7.5 | 8.0 | 7.4 | 7.8 | 8.4 | 8.6 |
| 1 | Opus | 8.1 | 8.4 | 8.0 | 7.5 | 7.7 | 7.9 | 8.3 |
| 2 | Astra | 8.7 | 8.6 | 8.5 | 8.2 | 8.3 | 7.7 | 8.8 |
| 2 | Neon | 8.2 | 7.4 | 8.1 | 8.3 | 7.8 | 8.0 | 8.5 |
| 2 | Opus | 8.3 | 8.1 | 7.8 | 7.6 | 7.3 | 7.0 | 6.8 |
| 3 | Astra | 8.6 | 9.0 | 8.3 | 8.2 | 8.4 | 7.8 | 8.8 |
| 3 | Neon | 8.3 | 8.1 | 8.4 | 8.6 | 7.7 | 8.2 | 8.8 |
| 3 | Opus | 7.8 | 8.2 | 7.9 | 7.4 | 7.6 | 7.3 | 8.0 |
| 4 | Astra | 8.6 | 8.8 | 8.2 | 8.3 | 8.4 | 8.1 | 8.9 |
| 4 | Neon | 7.8 | 8.6 | 8.0 | 7.6 | 7.5 | 7.9 | 8.7 |
| 4 | Opus | 8.4 | 8.2 | 7.9 | 7.7 | 7.4 | 7.1 | 6.9 |
| 5 | Astra | 8.8 | 9.0 | 8.3 | 8.4 | 8.5 | 8.0 | 9.1 |
| 5 | Neon | 8.2 | 8.5 | 8.1 | 7.6 | 7.7 | 8.4 | 8.6 |
| 5 | Opus | 8.0 | 7.8 | 8.2 | 8.1 | 7.6 | 7.4 | 8.3 |
| 6 | Astra | 8.6 | 9.1 | 8.3 | 8.8 | 8.1 | 7.6 | 8.9 |
| 6 | Neon | 8.4 | 8.3 | 8.2 | 8.6 | 7.9 | 8.5 | 8.8 |
| 6 | Opus | 8.0 | 7.7 | 7.9 | 8.1 | 7.3 | 7.2 | 8.0 |
| 7 | Astra | 8.6 | 9.2 | 8.5 | 8.6 | 8.3 | 7.8 | 8.8 |
| 7 | Neon | 8.3 | 8.4 | 8.2 | 8.5 | 7.8 | 8.6 | 8.8 |
| 7 | Opus | 7.8 | 7.5 | 7.9 | 7.7 | 7.2 | 7.0 | 8.0 |
| 8 | Astra | 8.6 | 9.2 | 8.5 | 8.8 | 8.2 | 7.8 | 8.9 |
| 8 | Neon | 8.2 | 8.6 | 8.4 | 8.5 | 7.8 | 8.0 | 8.8 |
| 8 | Opus | 7.6 | 8.1 | 7.9 | 7.7 | 7.2 | 7.4 | 8.2 |
| 9 | Astra | 8.6 | 9.1 | 8.5 | 8.8 | 8.4 | 7.7 | 8.9 |
| 9 | Neon | 8.1 | 8.7 | 8.2 | 8.5 | 7.7 | 8.0 | 8.8 |
| 9 | Opus | 8.0 | 8.4 | 8.2 | 7.7 | 7.5 | 7.3 | 8.3 |
| 10 | Astra | 8.8 | 9.2 | 8.6 | 9.0 | 8.3 | 8.0 | 9.1 |
| 10 | Neon | 8.2 | 8.1 | 8.4 | 8.6 | 8.0 | 8.5 | 8.7 |
| 10 | Opus | 8.1 | 8.3 | 8.0 | 7.7 | 7.5 | 7.6 | 8.4 |

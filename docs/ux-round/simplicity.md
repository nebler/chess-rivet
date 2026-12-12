# Daily puzzles · ten rounds on simpler controls

Astra, Neon and Opus gave 30 screenshot reviews. The first panel averaged 80.9/100, round 8 peaked at 84.5, and round 10 scored 82.7. Simplicity improved by 0.43/10 from first to last. Visual design slipped by 0.17. No round reached the goal of every judge giving 9 or higher in every category.

The player should be able to follow a tactic without calculating a long line in their head. The [previous review](daily-tactics.md) found the controls around that lesson crowded. These rounds kept the same three synthetic Daily positions, the navy and ice palette, and the [earlier reference assessments](council.md#reference-scores). The judges were asked to look at four views each time, covering a double check at 1440px and its payoff, a skewer hint and a missed defense at 390px. They saw neither prior scores nor the target. Some feedback arrived while another revision was in progress and informed a later round.

The ratings are subjective. Small shifts can reflect reviewer variation. We did not retest competitors, measure learning or test physical devices.

| Round | Build | Astra | Neon | Opus | Mean / 100 |
|---|---|---:|---:|---:|---:|
| 1 | `cd5b194` | 84.55 | 81.70 | 76.35 | 80.9 |
| 2 | `ad6c9a4` | 83.75 | 82.30 | 76.60 | 80.9 |
| 3 | `58bb53a` | 85.10 | 80.55 | 78.65 | 81.4 |
| 4 | `4bfe7cb` | 84.05 | 83.90 | 77.45 | 81.8 |
| 5 | `9dfdde8` | 85.10 | 80.30 | 76.90 | 80.8 |
| 6 | `dfaf45e` | 85.30 | 83.25 | 76.70 | 81.8 |
| 7 | `9e7e593` | 86.60 | 82.35 | 81.75 | 83.6 |
| 8 | `b0f40bd` | 86.80 | 83.40 | 83.25 | 84.5 |
| 9 | `293cfd6` | 84.25 | 83.25 | 76.00 | 81.2 |
| 10 | `fe4eafe` | 84.70 | 83.50 | 80.00 | 82.7 |

| Category | Weight | First | Round 8 | Last |
|---|---:|---:|---:|---:|
| Intuitive UX | 20% | 8.00 | 8.53 | 8.37 |
| Chess visualization | 20% | 8.57 | 8.60 | 8.67 |
| Visual design | 15% | 8.27 | 8.37 | 8.10 |
| Simplicity | 15% | 7.53 | 8.47 | 7.97 |
| Interaction polish | 10% | 7.80 | 8.07 | 7.97 |
| Creativity and identity | 10% | 7.70 | 8.07 | 7.90 |
| Coaching | 10% | 8.53 | 8.83 | 8.70 |

## What the reviews changed

1. The baseline mixed replay, line choices and exits. Two reviewers flagged competing actions after a miss.
2. Delayed comparisons and exits until the concrete reply. Three reviewers raised the order or number of controls after solving.
3. Put replay beside the next puzzle and moved alternate lines into details. Two reviewers wanted a stronger reminder of the original fork.
4. Named the replay and extended the skewer hint through the square the king left. The first pass through the double check still disclosed the prize.
5. Saved the second target for hints and replay. The playable follow-up still looked like another passive frame. Start position and retry were easy to confuse.
6. Gave the follow-up a direct instruction, highlighted the piece on the first hint and put retry beside the opponent’s reply. Two reviewers wanted to see the captured piece or the earlier checks.
7. Included a captured piece, a return from replay to the capture, and a skewer prompt that withholds the answer. All three reviews flagged the old guard or its connection to the bishop.
8. Replaced the ghost rook with a broken link and a short move arrow. This was the highest overall score. All three found the extra arrow or the cross crowded the defense.
9. Removed the duplicate arrow, moved the cross onto the abandoned square and condensed the phone header. The board moved up from 252 to 213 pixels on the 390px fixture. Two reviewers found puzzle and move counts easy to confuse. The previous threats were still hard to reconstruct.
10. Labeled puzzle progress. Added a tappable diagram of the original position next to the capture explanation. All three reviewers found the fork hard to read at that size. The last, unscored refinement in `4a49377` marks the two targets, gives replay a stronger outline, restores the sound icon and uses the board’s existing geometry for both orientations.

We kept the compact header and replay diagram despite round 8 scoring higher. They let a player see the result and its cause together, then open the earlier position at full size. Drawing historical checks against the king’s new square could illustrate an illegal attack. Draw and Clear stay available for annotating replays. The small diagram and crowded top of the phone screen remain candidates for real-player testing.

## Checks

Each scored build passed the web build, TypeScript, the tactical walkthrough at 390 and 1440 pixels, and 36 Daily and Blitz entry layout checks in Chromium and WebKit across nine widths. The walkthrough uses a separate synthetic account for each case. It checks board stability, hints, replay and a single graded submission. The last refinement also checks both highlighted targets on the white and black diagrams.

The targeted Vitest run passed 120 tests in 16 files. The first full browser run timed out waiting for a transient Rematch sync message while the other tests were running. The isolated Rematch rerun passed. The second full run passed Rematch, then the Rivet test runner failed to start within 30 seconds. The Studies walkthrough passed with a temporary local harness allowing 120 seconds for startup. No tracked timeouts or assertions were relaxed. Puzzle, feedback, board movement and tactical walkthroughs passed separately. Daily tap and drag captures kept the board at 213px on the phone viewport and 159px on desktop. An additional 360 × 740 walkthrough with a long opponent name, light theme and reduced motion also passed.

## Individual scores

Values out of ten follow the order of the category table. Each judge’s weighted total uses the unrounded numbers.

| Round | Judge | UX | Chess | Design | Simplicity | Polish | Identity | Coaching |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | Astra | 8.4 | 9.1 | 8.5 | 8.0 | 8.3 | 7.8 | 8.7 |
| 1 | Neon | 8.0 | 8.2 | 8.4 | 7.8 | 7.9 | 8.3 | 8.8 |
| 1 | Opus | 7.6 | 8.4 | 7.9 | 6.8 | 7.2 | 7.0 | 8.1 |
| 2 | Astra | 8.5 | 8.8 | 8.3 | 8.2 | 8.1 | 7.6 | 8.7 |
| 2 | Neon | 8.1 | 8.3 | 8.0 | 8.4 | 7.6 | 8.5 | 8.8 |
| 2 | Opus | 8.3 | 8.1 | 7.8 | 7.4 | 7.2 | 7.0 | 6.8 |
| 3 | Astra | 8.6 | 9.0 | 8.3 | 8.5 | 8.2 | 7.8 | 8.7 |
| 3 | Neon | 8.0 | 7.8 | 8.2 | 7.9 | 7.7 | 8.5 | 8.6 |
| 3 | Opus | 8.0 | 8.4 | 8.1 | 7.6 | 7.5 | 7.0 | 7.8 |
| 4 | Astra | 8.6 | 8.8 | 8.4 | 8.3 | 8.2 | 7.6 | 8.4 |
| 4 | Neon | 8.3 | 8.1 | 8.4 | 8.8 | 7.9 | 8.5 | 8.9 |
| 4 | Opus | 8.3 | 8.1 | 7.9 | 7.6 | 7.4 | 7.1 | 6.9 |
| 5 | Astra | 8.6 | 9.0 | 8.3 | 8.5 | 8.4 | 7.5 | 8.8 |
| 5 | Neon | 8.0 | 8.2 | 8.0 | 7.4 | 7.6 | 8.4 | 8.8 |
| 5 | Opus | 7.8 | 8.3 | 7.6 | 7.4 | 7.2 | 7.0 | 8.0 |
| 6 | Astra | 8.6 | 9.0 | 8.3 | 8.5 | 8.4 | 7.6 | 8.9 |
| 6 | Neon | 8.3 | 8.4 | 8.2 | 8.3 | 7.9 | 8.4 | 8.8 |
| 6 | Opus | 8.2 | 8.0 | 7.8 | 7.6 | 7.4 | 7.0 | 6.8 |
| 7 | Astra | 8.8 | 9.1 | 8.5 | 8.7 | 8.4 | 7.7 | 8.9 |
| 7 | Neon | 8.4 | 8.0 | 8.2 | 8.1 | 7.8 | 8.5 | 8.8 |
| 7 | Opus | 8.4 | 8.6 | 8.0 | 8.3 | 7.7 | 7.4 | 8.2 |
| 8 | Astra | 8.8 | 9.0 | 8.6 | 8.4 | 8.5 | 8.2 | 9.0 |
| 8 | Neon | 8.4 | 8.2 | 8.3 | 8.5 | 7.8 | 8.4 | 8.8 |
| 8 | Opus | 8.4 | 8.6 | 8.2 | 8.5 | 7.9 | 7.6 | 8.7 |
| 9 | Astra | 8.5 | 9.0 | 8.0 | 8.5 | 8.0 | 7.5 | 9.0 |
| 9 | Neon | 8.4 | 8.6 | 7.8 | 8.5 | 7.6 | 8.3 | 8.9 |
| 9 | Opus | 7.6 | 7.8 | 7.7 | 7.5 | 7.3 | 7.2 | 7.9 |
| 10 | Astra | 8.6 | 9.0 | 8.3 | 8.1 | 8.4 | 7.6 | 8.9 |
| 10 | Neon | 8.4 | 8.6 | 8.2 | 7.8 | 7.9 | 8.7 | 8.9 |
| 10 | Opus | 8.1 | 8.4 | 7.8 | 8.0 | 7.6 | 7.4 | 8.3 |

# Daily tactics · ten teaching reviews

The first review averaged 74.0/100. The tenth had the highest mean at 80.7. Coaching gained 2.47 points out of 10 and chess visualization gained 2.03. Simplicity fell by 0.70. The panel stopped after ten rounds, short of the goal of every judge giving at least 9 in every category.

Astra, Neon and Opus each reviewed every build with no prior scores in the briefs. Some reviews arrived after work began on the next revision. Their findings fed into subsequent changes. The navy and ice palette, seven weights and [earlier reference assessments](council.md#reference-scores) stayed fixed. Those reference means were 75.0 for Chess.com, 78.5 for Lichess, 60.5 for ChessTempo and 76.4 for ChessPuzzle.net. Their sources differed. This exercise cannot rank the sites or measure player improvement.

The [previous board review](board-feel.md) sampled different tactics and included Blitz. Here the judges saw samples of the same three Daily lines in every round, with more attention to hints and captures as those changed. Treat small score differences as uncertain.

| Round | Build | Astra | Neon | Opus | Mean / 100 |
|---|---|---:|---:|---:|---:|
| 1 | `718fc9f` | 79.2 | 71.1 | 71.8 | 74.0 |
| 2 | `5a3ad3d` | 82.15 | 74.75 | 74.8 | 77.2 |
| 3 | `b36ef4b` | 82.05 | 79.6 | 70.4 | 77.4 |
| 4 | `7d3c240` | 82.05 | 77.15 | 80.15 | 79.8 |
| 5 | `be23c0c` | 83.9 | 78.65 | 76.45 | 79.7 |
| 6 | `99d083c` | 83.1 | 77.85 | 77.2 | 79.4 |
| 7 | `9e7f14c` | 83.45 | 78.85 | 76.65 | 79.7 |
| 8 | `7f5e997` | 82.7 | 79.45 | 74 | 78.7 |
| 9 | `ce630ec` | 83.2 | 79.5 | 76.95 | 79.9 |
| 10 | `8908326` | 84.4 | 80.85 | 76.75 | 80.7 |

| Category | Weight | First mean | Last mean |
|---|---:|---:|---:|
| Intuitive UX | 20% | 7.83 | 8.00 |
| Chess visualization | 20% | 6.53 | 8.57 |
| Visual design | 15% | 8.03 | 8.00 |
| Simplicity | 15% | 8.30 | 7.60 |
| Interaction polish | 10% | 7.57 | 7.67 |
| Creativity and identity | 10% | 7.07 | 7.83 |
| Coaching | 10% | 6.17 | 8.63 |

## What changed

| Review | Feedback and decision |
|---|---|
| 1 | All three missed the rook’s check. Two also missed the skewer. Draw both checking lines and show the piece behind the king only when the continuation captures it. |
| 2 | All three wanted the reason for the bishop loss, two wanted the queen threat distinct from the checks. Verify the lost defense before explaining it. |
| 3 | Two flagged identical check and attack arrows, two flagged short king moves, two flagged the faint guard. Separate future targets with dashes and start travel arrows at the center of vacated squares. |
| 4 | Two wanted better support after the king moved, two questioned the visibility of the former guard. Tie the skewer to the diagonal in the next two positions. |
| 5 | Three flagged the lost guard mark, two felt the full skewer ray gave away the answer. Show the former defender at low opacity and prioritize the reply on the first frame of the miss. |
| 6 | Two wanted the fork explained on the final capture and two flagged premature hints. Make the clue optional and explain the original fork. |
| 7 | All three questioned the strength of the hint or its controls. Two missed the original double check on the payoff. Reserve space so hints do not move the controls. Add a way to jump directly to the check. |
| 8 | Two flagged the replay choices and two flagged the strength of a hint or target. Lead with the capture, split the hint into stages and remove a badge that overlapped the diagonal. |
| 9 | Two flagged control density or order, two flagged the marker on the vacated square. Place the line selector before the step controls, collapse identical continuations and trace only as far as the king’s old square on the first hint. |
| 10 | Two found Show target and Reveal capture too similar, two flagged crowding on e1. After scoring, combine help into one sequence and remove the arrow across the ghost rook. The panel did not score this final adjustment in `6d063bc`. |

## Decisions and limits

- Keep arrows tied to the position on screen. Replaying the original check restores the king and both attackers. Drawing those attacks on a later board would point at a square the king already left.
- The explanation initially shows the tactic and can identify the future target. The playable follow-up is guided recall. **Show hint** gives a clue, **Show target** marks the capture and **Play for me** advances the line. A failed follow-up also marks the target. No extra grade is submitted.
- In the missed-defense example, the original rook appears faintly on e1, the bishop is on e2 and the opponent can play Qxe2. The explanation requires an original defender, no remaining defender and no legal immediate recapture. Ambiguous cases retain the ordinary move review.
- The next player test should check whether someone can explain the skewer unaided in a fresh position and whether they can find retry without scanning the move controls. Simplicity remains the lowest final category.

## Verification

The [browser fixture](../../test/web/tactic-lines.mjs) uses legal moves and simulated receipts, with taps at 390 × 844 and mouse clicks at 1440 × 900. It covers Bb5+ Kd8 Bxa6, the black-side skewer Bb4+ Kc2 Bxe1, and Rf1 Qxe2. It checks board position, hint control placement, replay, and a single submission per line. The [unit cases](../../test/web/combination.test.ts) include a blocked check and a second defender. The panel saw screenshots and interaction descriptions. No physical phone or human learning test was involved.

The full browser suite passed on round ten. Focused Vitest coverage passed 120 tests in 16 files. Each round passed type checking and 36 Daily and Blitz entry layout checks in Chromium and WebKit across nine widths from 360 to 1920px. After the last adjustment the build, type check, layouts, tactic lines, board interactions and feedback checks passed again. Run `pnpm test:browser` with Chrome available. The new fixture writes to `.data/tactic-lines` by default.

## Individual scores

Each category uses a 10-point scale. Panel means use the unrounded weighted totals.

| Round | Judge | UX | Board | Design | Simplicity | Polish | Identity | Coaching | / 100 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | Astra | 8.5 | 7.2 | 8.3 | 8.7 | 8.1 | 7.4 | 6.8 | 79.2 |
| 1 | Neon | 7.6 | 5.4 | 8.2 | 8.4 | 7.5 | 7.2 | 5.5 | 71.1 |
| 1 | Opus | 7.4 | 7 | 7.6 | 7.8 | 7.1 | 6.6 | 6.2 | 71.8 |
| 2 | Astra | 8.4 | 8.6 | 8 | 8.5 | 8.1 | 7.5 | 7.8 | 82.15 |
| 2 | Neon | 7.8 | 6.5 | 7.6 | 8.3 | 7.4 | 7.5 | 7.4 | 74.75 |
| 2 | Opus | 7.4 | 8.1 | 7.6 | 7.8 | 7 | 6.6 | 7.1 | 74.8 |
| 3 | Astra | 8.4 | 8.5 | 8.2 | 8.3 | 8 | 7.3 | 8.2 | 82.05 |
| 3 | Neon | 8.2 | 7.4 | 8 | 8.4 | 7.8 | 8.1 | 7.9 | 79.6 |
| 3 | Opus | 7.6 | 7.4 | 7.2 | 7 | 6.8 | 6.3 | 6 | 70.4 |
| 4 | Astra | 8.4 | 8.6 | 8.2 | 8.5 | 8 | 7.3 | 7.7 | 82.05 |
| 4 | Neon | 7.8 | 7.4 | 8 | 8.3 | 7.2 | 7.5 | 7.6 | 77.15 |
| 4 | Opus | 8.1 | 8.5 | 7.9 | 8 | 7.5 | 7.3 | 8.3 | 80.15 |
| 5 | Astra | 8.6 | 8.5 | 8.3 | 8.7 | 8.2 | 7.6 | 8.4 | 83.9 |
| 5 | Neon | 7.8 | 7.4 | 8.3 | 8.4 | 7.7 | 7.6 | 7.9 | 78.65 |
| 5 | Opus | 7.6 | 7.8 | 7.7 | 8 | 7.2 | 7 | 7.9 | 76.45 |
| 6 | Astra | 8.5 | 8.7 | 8.2 | 8 | 8.3 | 7.6 | 8.5 | 83.1 |
| 6 | Neon | 7.4 | 8 | 7.9 | 7.8 | 7.2 | 8.1 | 8.2 | 77.85 |
| 6 | Opus | 7.8 | 8.4 | 7.6 | 7.4 | 7.5 | 7.2 | 7.6 | 77.2 |
| 7 | Astra | 8.6 | 8.7 | 8.2 | 8.5 | 7.8 | 7.7 | 8.3 | 83.45 |
| 7 | Neon | 7.8 | 7.6 | 8.3 | 8.4 | 7.5 | 8.1 | 7.4 | 78.85 |
| 7 | Opus | 7.8 | 8 | 7.6 | 8.1 | 7.2 | 6.9 | 7.4 | 76.65 |
| 8 | Astra | 8.4 | 8.8 | 8.1 | 8.3 | 8 | 7.5 | 8.2 | 82.7 |
| 8 | Neon | 7.8 | 8.2 | 7.9 | 7.6 | 7.5 | 8.3 | 8.4 | 79.45 |
| 8 | Opus | 7.4 | 7.8 | 7.6 | 7.2 | 7 | 7.3 | 7.1 | 74 |
| 9 | Astra | 8.4 | 8.7 | 8.3 | 8.1 | 8.2 | 7.6 | 8.6 | 83.2 |
| 9 | Neon | 7.8 | 7.6 | 8 | 8.2 | 7.5 | 8.3 | 8.6 | 79.5 |
| 9 | Opus | 8.4 | 8.2 | 7.9 | 7.4 | 7.2 | 6.9 | 6.7 | 76.95 |
| 10 | Astra | 8.4 | 9 | 8.3 | 8.1 | 8.2 | 7.7 | 9.1 | 84.4 |
| 10 | Neon | 8 | 8.3 | 7.9 | 7.8 | 7.6 | 8.4 | 8.7 | 80.85 |
| 10 | Opus | 7.6 | 8.4 | 7.8 | 6.9 | 7.2 | 7.4 | 8.1 | 76.75 |

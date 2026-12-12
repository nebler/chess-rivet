# Playing a puzzle · ten board reviews

The panel gave the opening build 76.4/100, round eight 83.6 and round ten 82.4. The exercise stopped at ten reviews. No build reached the target of 9/10 from every judge in every category. The last two revisions stayed because they keep the controls steady, prevent early answer disclosure and fix the solution button in practice. A one-point change in subjective ratings is weak evidence of a preference.

Astra, Neon and Opus each reviewed every build independently. They received screenshots of Daily and Blitz, sampled frame measurements and the same player goal of understanding a line without having to imagine several moves. They did not receive earlier scores. The focus is narrower than the [previous puzzle review](council.md). Its 73.8 is a separate baseline. The [four reference assessments](council.md#reference-scores) stayed fixed throughout at 75.0 for Chess.com, 78.5 for Lichess, 60.5 for ChessTempo and 76.4 for ChessPuzzle.net. Their sources and exercise differed, so these numbers cannot tell us which app feels best in play.

| Round | Build | Astra | Neon | Opus | Mean / 100 |
|---|---|---:|---:|---:|---:|
| 1 | `f65fffe` | 77.95 | 75.5 | 75.75 | 76.4 |
| 2 | `2e5a393` | 81.4 | 77.4 | 79.75 | 79.5 |
| 3 | `f1b11b5` | 81.75 | 76.75 | 79.7 | 79.4 |
| 4 | `6272e46` | 84.35 | 80.2 | 75.75 | 80.1 |
| 5 | `80a78af` | 83.35 | 81.4 | 80.8 | 81.9 |
| 6 | `06738ef` | 83.25 | 82.25 | 75.9 | 80.5 |
| 7 | `b469243` | 86 | 80.05 | 77.9 | 81.3 |
| 8 | `936525d` | 87.35 | 83.85 | 79.7 | 83.6 |
| 9 | `900bec3` | 86.5 | 81.65 | 79.7 | 82.6 |
| 10 | `bba41b4` | 85.6 | 83.95 | 77.6 | 82.4 |

| Category | Weight | Round 1 / 10 | Round 10 / 10 |
|---|---:|---:|---:|
| Intuitive UX | 20% | 7.63 | 8.20 |
| Chess visualization | 20% | 7.67 | 8.67 |
| Visual design | 15% | 8.03 | 8.10 |
| Simplicity | 15% | 8.23 | 8.20 |
| Interaction polish | 10% | 6.57 | 8.10 |
| Creativity and identity | 10% | 7.47 | 7.73 |
| Coaching | 10% | 7.37 | 8.37 |

## What the reviews changed

Each row describes feedback on the build in that round. Changes appear in the following round. The last row records two follow-up fixes after scoring.

| Round | Findings and decision |
|---|---|
| 1 | All three flagged mobile movement. Two flagged the reply label or differences between boards. Reserve the board position, name the player who actually moved and show the fork in Blitz. |
| 2 | Two wanted identical knight paths and two wanted the next move to take priority. Draw both arms as L shapes. Keep the pawn visible during tap travel, including during delayed grading. |
| 3 | Two flagged the check cue or covered arrows, and two wanted a clearer continuation. End attack arrows before the king, show check, and make the continuation the main action. |
| 4 | All three raised the visibility of the rook path or the capture. Two wanted a playable follow-up. Strengthen short arrows and dotted travel, trace the payoff and lift touch drags above the finger. |
| 5 | Two flagged passive replay. Add a playable follow-up for a check followed by a capture by that same piece, with retry and reveal. The score stays fixed. Improve coordinates and preserve the king movement. |
| 6 | Two flagged premature exit actions. Remove duplicate lines, group controls with the explanation, and make the original game move optional. On a wrong follow-up, point to the target. |
| 7 | Two flagged ambiguity about whose turn it is and two wanted the payoff explained. Defer extra actions, describe the fork only after verifying both attacks and open Blitz on the actual attempt. |
| 8 | Two flagged a capture described in the future tense. Describe the completed move. Separate puzzle and move counts, label the active turn and keep the progress and action positions stable across comparison views. |
| 9 | Two raised the Blitz reveal, one flagged a hidden capture target and one requested additional guidance on the reply. Lead with Show solution without spelling out the answer, restore the capture ring, and fix the recap retry that reopened the wrong move. |
| 10 | Two flagged a prompt that implied immediate Blitz retry. One flagged the lifted piece obscuring the drop location. After scoring, clarify the missed mate and highlight the active capture square. One judge each also raised shifting review tabs, loss of the fork cue and blocker styling. These remain opportunities. |

## Decisions and limits

- Keep the follow-up playable. Showing the full winning arrow immediately would answer the question. A missed attempt marks the square and **Reveal capture** is always available during that exercise. This is guided practice on the recorded line. It does not evaluate arbitrary alternatives on that step.
- Keep the board at a consistent height through the move. Secondary details can scroll on a small phone. On the 390 × 844 fixture the main action fits. Larger text and long translated lines still need physical-device testing.
- Keep the original result visible on a Blitz miss. The solution view explains the tactical idea. Untimed practice starts from the recap. The test verifies that asking for the solution there opens the right move without changing the score.
- These ratings cover two positions, one knight fork and one back-rank mate. They cannot establish learning gains, input latency on physical devices, performance for every motif or a ranking against live competing sites.

## Evidence

The same 390 × 844 and 1440 × 900 Chromium fixtures ran with delayed Daily grading. The test samples the board top, knight position and pawn visibility on animation frames. It exercises selecting and cancelling, mouse and emulated touch drag, click-to-move, the reply, a wrong follow-up, playing or revealing the capture, a missed mate, comparing lines, reduced motion in Blitz and an untimed retry. Separate browser contexts isolate the scores for the two viewports.

| Check on the 390px fixture | First sample | Final verification |
|---|---:|---:|
| Daily tap, board top before → after | 252 → 227px | 252 → 252px |
| Blitz tap, board top before → after | 239 → 177px | 237 → 237px |
| Daily tap, pawn disappeared | 26ms | 158ms |
| Blitz tap, pawn disappeared | 126ms | 127ms |

The early run tracked DOM removal. Later runs count a piece as gone when opacity drops to 5% or it leaves the DOM. These sample times include input dispatch and frame scheduling. The useful check is that the pawn remains visible until the knight gets there. A drag has already travelled to the target at release.

Run `pnpm test:browser` with Chrome installed, setting `CHROME_PATH` when needed. For the interaction fixture alone run `pnpm build:web` and then `node --import tsx test/web/board-feel.mjs`. Set `BOARD_FEEL_OUTPUT` to choose a directory for the PNGs, frame samples and summary. Default output is `.data/board-feel`.

The browser suite passed, as did type checking and 52 focused tests. Each layout pass checked the two puzzle entry states in Chromium and WebKit at 360, 390, 768, 1024, 1100, 1280, 1440, 1683 and 1920px. After the last changes in `f8919ce` and `c086e90` we reran the interaction fixture, type check and 36 layout checks. The panel did not score those two adjustments.

## Individual scores

Each cell uses the judge's 10-point scale. Totals apply the weights above, and the panel averages unrounded totals.

| Round | Judge | UX | Board | Design | Simplicity | Polish | Identity | Coaching | / 100 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | Astra | 8 | 7.5 | 8.2 | 8.5 | 7 | 7.4 | 7.5 | 77.95 |
| 1 | Neon | 7.3 | 7.6 | 8.2 | 8.4 | 5.8 | 7.8 | 7.2 | 75.5 |
| 1 | Opus | 7.6 | 7.9 | 7.7 | 7.8 | 6.9 | 7.2 | 7.4 | 75.75 |
| 2 | Astra | 8.2 | 8.5 | 8.4 | 8.2 | 7.8 | 7.4 | 7.9 | 81.4 |
| 2 | Neon | 7.8 | 7.4 | 8 | 8.4 | 6.7 | 8.1 | 7.6 | 77.4 |
| 2 | Opus | 8.1 | 8.3 | 7.9 | 8 | 7.7 | 7.6 | 7.8 | 79.75 |
| 3 | Astra | 8.2 | 8.6 | 8.1 | 8.4 | 8.3 | 7.3 | 7.8 | 81.75 |
| 3 | Neon | 7.4 | 7.8 | 8 | 8.1 | 7.5 | 8.2 | 6.5 | 76.75 |
| 3 | Opus | 8.2 | 8 | 8.1 | 8.3 | 7.9 | 7.2 | 7.6 | 79.7 |
| 4 | Astra | 8.5 | 8.7 | 8.2 | 8.5 | 8.6 | 7.7 | 8.6 | 84.35 |
| 4 | Neon | 7.8 | 8 | 8.4 | 8.6 | 7.7 | 7.9 | 7.5 | 80.2 |
| 4 | Opus | 7.8 | 7.5 | 7.7 | 7.8 | 7.6 | 7 | 7.3 | 75.75 |
| 5 | Astra | 8.3 | 8.8 | 8.2 | 8.1 | 8.6 | 7.6 | 8.5 | 83.35 |
| 5 | Neon | 7.8 | 8.6 | 8.4 | 8.2 | 8.3 | 8.1 | 7.3 | 81.4 |
| 5 | Opus | 8.3 | 8.4 | 8 | 8.2 | 7.9 | 7.4 | 7.8 | 80.8 |
| 6 | Astra | 8.2 | 9 | 8.3 | 7.8 | 8.6 | 7.6 | 8.5 | 83.25 |
| 6 | Neon | 7.8 | 8.8 | 8.4 | 7.9 | 8.3 | 8.2 | 8.1 | 82.25 |
| 6 | Opus | 7.6 | 7.8 | 7.9 | 7.7 | 7.4 | 7 | 7.3 | 75.9 |
| 7 | Astra | 8.6 | 9.2 | 8.5 | 8.1 | 8.8 | 8 | 8.7 | 86 |
| 7 | Neon | 7.6 | 8.6 | 8.1 | 7.4 | 8 | 8 | 8.4 | 80.05 |
| 7 | Opus | 8 | 8.3 | 7.8 | 7.4 | 7.9 | 7.2 | 7.4 | 77.9 |
| 8 | Astra | 8.8 | 9.2 | 8.5 | 8.8 | 8.7 | 8.1 | 8.6 | 87.35 |
| 8 | Neon | 8.2 | 8.8 | 8.3 | 8.4 | 8.4 | 8.3 | 8.1 | 83.85 |
| 8 | Opus | 7.9 | 8.5 | 8 | 7.6 | 8 | 7.4 | 8.1 | 79.7 |
| 9 | Astra | 8.7 | 9.2 | 8.3 | 8.5 | 8.8 | 7.8 | 8.9 | 86.5 |
| 9 | Neon | 8 | 8.2 | 8.1 | 8.6 | 8 | 7.8 | 8.4 | 81.65 |
| 9 | Opus | 8.2 | 8.3 | 7.8 | 8 | 7.9 | 7 | 8.1 | 79.7 |
| 10 | Astra | 8.6 | 9.1 | 8.3 | 8.5 | 8.7 | 7.7 | 8.6 | 85.6 |
| 10 | Neon | 8.1 | 8.8 | 8.4 | 8.3 | 8.2 | 8.3 | 8.6 | 83.95 |
| 10 | Opus | 7.9 | 8.1 | 7.6 | 7.8 | 7.4 | 7.2 | 7.9 | 77.6 |

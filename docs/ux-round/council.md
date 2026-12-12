# Chess Rivet puzzle council · December 12, 2026

The panel reviewed Daily and Blitz for a player who struggles to picture a line. Each review covers finding a puzzle, playing a move, seeing what went wrong and practising it again. The navy and ice palette stayed fixed. The previous three-judge review at `456797a` counts as round one. Four revisions reached the five-round limit. The goal was 9 or higher in every category from every judge.

| Review | Astra | Neon | Opus | Mean / 100 |
|---|---:|---:|---:|---:|
| Round 1 | 69 | 65 | 66 | 66.7 |
| Round 2 | 81.4 | 71 | 66 | 72.8 |
| Round 3 | 77 | 74 | 68 | 73.0 |
| Round 4 | 78 | 76 | 68 | 74.0 |
| Round 5 | 78 | 73.5 | 70 | 73.8 |

The final build is `c300f98`. Round four scored 0.2 points higher than round five after rounding. We kept the final changes because they restore session replay after navigating away, promote retries and make the board explanation match the selected line. The final round lacked evidence for a reliable change in overall preference.

## What changed

1. **Access and feedback.** At least two judges flagged explanations that made players sort out several moves. All three flagged the weak Daily finish. The direct puzzle URL also returned 401 locally. Both routes now open the same screen and preserve query parameters. Review opens on the actual attempt, and stalemate marks the closed squares. The compact layout keeps the main action within reach.
2. **Practice and continuation.** All three flagged overlapping Blitz arrows and an unhelpful Daily finish. Two flagged the stale timer. The clock now clears on result. Separate views compare moves, every Blitz attempt opens from the recap and retries leave the score alone. Daily gained a replay list. Puzzles from imported games can open a Nemesis study at the original decision, including from terminal results. An existing first line can resume.
3. **Board explanations.** All three wanted stronger connections between the move, the geometry and the explanation. Two called out conflicting Blitz colours and recap alignment. Dotted lines identify guards, the mate caption names the checking line, and both misses and timeouts offer practice. A theme from training history no longer competes with the current tactic. Catalog reviews omit the unrelated game tab.
4. **Emphasis and clarity.** Two wanted retry ahead of finish, two flagged the Blitz headline and two flagged duplicate retry controls. Own-game misses now lead with Try again. Blitz follows the viewed move, distinguishes a move path from a check and uses one retry row per miss. Daily shows the original game move until selection, puts replay above other modes and stores completed reviews for this player and day in the current tab. Switching accounts clears those reviews.
5. **Remaining feedback.** All three judges flagged a thin mobile rook path and the small Daily recap thumbnail or its limited explanation. Two wanted a clearer key for the original game arrow and flagged the dim desktop finish. The later screenshot confirms the dimming came from a capture during the entrance animation. The test now waits for it to settle. The score still reflects what the panel saw. The next usability check should ask a player to explain a non-mating tactic from the board and replay it without hints.

## Decisions

- Keep separate comparison views when two candidate moves share a path. Offset arrows and a second ghost risk covering the same piece again.
- Retain the established ½ badges. The heading and text spell out stalemate and the draw. Keep the Draw tool on a playable recap to let players annotate retries.
- Keep the player's perspective on each Blitz position. A permanent white orientation would reverse the player's side on black puzzles.
- Only a puzzle with a source game, matching game hash and ply can open a historical Nemesis study. Generic catalog positions support review, and Blitz supports untimed retries for them.

## Evidence

Chrome loaded the active player's Daily and Blitz pages without submitting moves to the account. Isolated tests exercised alternatives, stalemate, hint and move controls, touch emulation, a multi-move solution, persisted replay, score preservation and practice links. The puzzle-to-study test checks the request and navigation against a stub. Study tests separately exercise play and restart. Layout checks covered the two entry screens at 360, 390, 768, 1024, 1100, 1280, 1440, 1683 and 1920 pixels in Chromium and WebKit.

| Viewport | Daily board bottom, before → after | Hint bottom | Blitz start bottom |
|---|---:|---:|---:|
| 360 × 740 | 780 → 580 | 994 → 638 | 780 → 705 |
| 390 × 844 | 771 → 610 | 985 → 668 | 810 → 751 |
| 1280 × 720 | 821 → 635 | 578 → 315 | 581 → 522 |
| 1440 × 900 | 821 → 771 | 578 → 315 | 590 → 564 |

These are CSS pixels measured from the top of the page. Local screenshots include real opponent names and stay out of version control. The desktop finish capture shown to round five caught a fade. A later settled capture checks the same screen and does not change any score.

## Scores

UX and chess visualization each carry 20%. Visual design and simplicity each carry 15%. Interaction polish, identity and coaching each carry 10%. The weighted score averages the unrounded totals. Independent reviewers saw screenshots, with no prior round scores in the new briefs. The reference scores come from the earlier review of available screenshots and public documentation. They stayed fixed through the rounds. The evidence differs by site. Small changes in score have limited meaning. Neither move feel on a physical phone nor player improvement was measured.

| Review | Judge | UX | Board | Design | Simplicity | Polish | Identity | Coaching | / 100 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Round 1 | Astra | 6.5 | 7.5 | 7 | 5 | 7 | 8.5 | 7.5 | 69 |
| Round 1 | Neon | 6 | 6 | 7 | 7 | 6 | 8 | 6 | 65 |
| Round 1 | Opus | 7 | 6 | 7 | 7 | 6 | 7 | 6 | 66 |
| Round 2 | Astra | 8.5 | 7.5 | 8.8 | 9 | 8 | 8.2 | 6.5 | 81.4 |
| Round 2 | Neon | 7 | 7 | 8 | 8 | 6 | 7 | 6 | 71 |
| Round 2 | Opus | 7 | 7 | 7 | 7 | 6 | 5 | 6 | 66 |
| Round 3 | Astra | 8 | 8 | 8 | 8 | 7 | 7 | 7 | 77 |
| Round 3 | Neon | 7 | 8 | 8 | 8 | 6 | 7 | 7 | 74 |
| Round 3 | Opus | 7 | 7 | 7 | 7 | 6 | 6 | 7 | 68 |
| Round 4 | Astra | 8 | 8 | 8 | 8 | 7 | 7 | 8 | 78 |
| Round 4 | Neon | 7 | 8 | 8 | 8 | 7 | 8 | 7 | 76 |
| Round 4 | Opus | 7 | 7 | 7 | 7 | 6 | 6 | 7 | 68 |
| Round 5 | Astra | 8 | 8 | 8 | 8 | 7 | 7 | 8 | 78 |
| Round 5 | Neon | 7 | 8 | 7 | 8 | 6 | 8 | 7 | 73.5 |
| Round 5 | Opus | 7 | 8 | 7 | 7 | 6 | 6 | 7 | 70 |

### Reference scores

| Review | Astra | Neon | Opus | Mean / 100 |
|---|---:|---:|---:|---:|
| Chess.com | 78.5 | 74 | 72.5 | 75.0 |
| Lichess | 83 | 77.5 | 75 | 78.5 |
| ChessTempo | 67 | 54.5 | 60 | 60.5 |
| ChessPuzzle.net | 76.25 | 81.5 | 71.5 | 76.4 |

| Review | Judge | UX | Board | Design | Simplicity | Polish | Identity | Coaching | / 100 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Chess.com | Astra | 8.5 | 7.5 | 8.5 | 6.5 | 8.5 | 8 | 7.5 | 78.5 |
| Chess.com | Neon | 8 | 6 | 9 | 7 | 8 | 8 | 6 | 74 |
| Chess.com | Opus | 8 | 6 | 8 | 7 | 8 | 8 | 6 | 72.5 |
| Lichess | Astra | 9 | 8 | 8 | 9 | 8.5 | 7.5 | 7.5 | 83 |
| Lichess | Neon | 8 | 7 | 8 | 9 | 8 | 7 | 7 | 77.5 |
| Lichess | Opus | 8 | 7 | 7 | 9 | 8 | 6 | 7 | 75 |
| ChessTempo | Astra | 6.5 | 7 | 5.5 | 5.5 | 7 | 8 | 8.5 | 67 |
| ChessTempo | Neon | 5 | 5 | 5 | 4 | 6 | 7 | 8 | 54.5 |
| ChessTempo | Opus | 5 | 8 | 4 | 4 | 6 | 7 | 9 | 60 |
| ChessPuzzle.net | Astra | 7.5 | 8.5 | 6.5 | 7 | 7 | 8.5 | 8.5 | 76.25 |
| ChessPuzzle.net | Neon | 8 | 9 | 7 | 8 | 7 | 9 | 9 | 81.5 |
| ChessPuzzle.net | Opus | 7 | 8 | 6 | 7 | 7 | 7 | 8 | 71.5 |

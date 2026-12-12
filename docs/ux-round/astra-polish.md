# Puzzle identity and interaction polish

We used five passes and four concurrent Astra perspectives, including the implementer. The first pass split the work across board gestures, Daily review, Blitz and the shared layout. The next four used three fresh screenshot reviews per pass alongside my own assessment. All reviewers used the same model. The comparison images came from the previous Chess Rivet build.

## What changed for a player

- Tap or drag a piece in Daily, Blitz or a rematch. The original square remains visible during a drag. A touch lift stays over the file under your finger, including when you start at the edge of a piece. The sprite shrinks near the top edge to keep the target and clock readable.
- Miss a capture in a catalog puzzle with a recorded recapture. Your move appears first. You can try again or play the reply to see the cost.
- Finish Daily. The first miss opens on the same board at the same scale. In longer sets you can select another position, review it and return to it. The review list comes from completed attempts saved in this tab.
- Finish Blitz. Numbered results let you revisit positions. The first view of a missed mate holds back the checking hint. Practice still leaves the timed score alone.

## Scores

Each pair is visual identity and interaction polish out of ten. The designers scored separate surfaces in the first pass, so those numbers do not form a comparable panel average.

| Pass | Astra A | Astra B | Astra C | Implementer | Main finding |
| --- | --- | --- | --- | --- | --- |
| 1 | 8.0 / 7.0 board | 7.0 / 6.5 Daily | 6.0 / 6.5 Blitz | 6.3 / 6.8 shell | The result diagram was tiny and the mode switch moved. |
| 2 | 8.6 / 8.2 | 8.6 / 8.2 | 8.6 / 8.4 | 7.7 / 7.9 | Two reviewers saw the pre-move diagram contradict the caption. Three flagged the early mate clue. |
| 3 | 8.8 / 8.5 | 8.6 / 8.3 | 8.8 / 8.5 | 8.1 / 8.2 | All three saw the recapture before requesting it. |
| 4 | 8.6 / 8.4 | 8.7 / 8.4 | 8.6 / 8.7 | 8.3 / 8.4 | The results header displaced the board. The lift and drop square were hard to associate. |
| 5 | 8.8 / 8.6 | 8.7 / 8.5 | 8.7 / 8.4 | 8.4 / 8.5 | All three saw the knight cover the progress strip. Two flagged the crowded move counter. |

For the last pass, the three screenshot reviewers rated the baseline at 7.3 / 7.0, 7.1 / 6.7 and 7.1 / 6.5. Their average for the updated UI was 8.7 / 8.5. The lift limit and separate mobile counter row were verified after scoring. There was no additional scored pass.

## Checks and limitations

- TypeScript and 122 targeted tests passed. The full browser suite passed before the last touch and counter adjustments. The affected browser scenarios passed again afterward.
- The capture traces at 390 and 1440 pixels kept the board within one pixel of its starting height. The catalog fixture also checks the board position through Daily completion, returning to a saved miss, and switching between results without submitting more moves.
- The touch fixture measures off-center grips, the overlap with the Blitz progress strip, and how much of a top-rank target remains visible. Keyboard selection, Escape and replay navigation have separate browser checks.
- Both Daily and Blitz passed 36 combined layout checks across nine widths in Chromium and WebKit. Touch was emulated. Physical phone feel and learning gains remain unmeasured.

We kept the first review step free of automatic solution arrows. Revealing the winning move before an untimed retry would make it hard to tell whether the player found the tactic independently.

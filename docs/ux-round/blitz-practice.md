# Blitz and Daily practice

A player who misses a Blitz move can now try the position again immediately, ask for a hint and return to the round with the original score intact. A legal fork example lets the player make the follow-up capture. The sample king move illustrates a possibility. It carries no engine ranking or claim of a forced win.

## What the reviews support

Astra, Neon and Opus gave 60 independent screenshot reviews. The opening Blitz panel averaged **76.3/100**. The last Blitz panel averaged **79.2/100**. The highest panel average was **81.7/100** on a Daily fork. No round met the goal of 9 from every reviewer on every dimension. Simplicity gained a point. The mean for interaction polish stayed at 7.7. Chess visualization slipped from 8.3 to 8.0 across the two Blitz panels.

Each judge received fresh images without the round number, previous scores or target. The brief kept the navy and ice palette fixed and asked about an improver who struggles to visualize lines. Reviewers used the [earlier reference assessments](council.md#reference-scores) as context. The comparison sites were not retested. Some slower reviews arrived after work began on the next change. The scores below belong to the images each judge saw.

The first five panels looked at a Blitz miss, solution, recap and retry. Rounds 6–10 covered starting Blitz and seeing a fork. Rounds 11–15 focused on the Daily board. The last five returned to Blitz with extra evidence of untimed practice. Starting in round 17 the test played ten positions instead of three, matching the production difficulty thresholds. These panels cover different tasks. Small score differences are descriptive and cannot establish learning gains or physical touch quality.

| Criterion | Weight | First panel / 10 | Last panel / 10 |
|---|---:|---:|---:|
| Intuitive UX | 20% | 7.3 | 8.0 |
| Chess visualization | 20% | 8.3 | 8.0 |
| Visual design | 15% | 7.7 | 7.7 |
| Simplicity | 15% | 7.7 | 8.7 |
| Interaction polish | 10% | 7.7 | 7.7 |
| Creativity and identity | 10% | 6.7 | 7.0 |
| Coaching | 10% | 7.7 | 8.0 |

## Iterations

Numbers are weighted totals out of 100. Means use unrounded totals.

| Round | Astra | Neon | Opus | Mean | Change or finding |
|---|---:|---:|---:|---:|---|
| 1 | 81.0 | 77.0 | 71.0 | 76.3 | Three reviewers flagged competing retry and round controls. Start with the unmodified Blitz flow. |
| 2 | 82.5 | 76.0 | 74.5 | 77.7 | Isolate untimed practice. Two reviewers found it hard to spot the retry action. |
| 3 | 82.5 | 79.0 | 74.5 | 78.7 | Give each miss its own retry row. Two reviewers found the solution button visually fused to the active move. |
| 4 | 81.0 | 74.0 | 74.5 | 76.5 | Separate the two move views and check for a real pawn wall. All three reviews raised problems with leaving practice or getting a clue. |
| 5 | 82.5 | 80.5 | 75.5 | 79.5 | Add Hint and Back to recap. Two reviewers wanted a stronger contrast between a move and a checking line. |
| 6 | 80.5 | 77.0 | 72.5 | 76.7 | Review entry, legal destinations and result together. The starting board did little to explain the task. |
| 7 | 79.5 | 80.5 | 76.0 | 78.7 | Use a separate teaching position and explain scoring. Reviewers asked to see how the fork wins material. |
| 8 | 81.5 | 75.5 | 72.5 | 76.5 | Show one legal reply and capture. All three reviewers found the selected step too dim. |
| 9 | 82.5 | 80.5 | 75.5 | 79.5 | Match the Daily step styles. The straight knight path on the capture looked inconsistent with the fork. |
| 10 | 82.5 | 83.5 | 74.0 | 80.0 | Play or reveal the capture using a bent knight path. Reviewers wanted an immediate retry on a miss. |
| 11 | 82.5 | 82.5 | 78.0 | 81.0 | Inspect Daily dragging, legal captures and the follow-up. Reviewers disagreed on whether to mark the rook immediately. |
| 12 | 84.5 | 80.5 | 75.5 | 80.2 | Move the piece name behind a hint. Reviewers asked for a visible move counter and a way to revisit the idea. |
| 13 | 82.5 | 81.5 | 79.0 | 81.0 | Reduce touch lift and improve the landing highlight. The check stood out more than the second target. |
| 14 | 82.5 | 81.5 | 77.5 | 80.5 | Explain why check comes first and restore Move 2/3. The diagram needed a clearer difference between the two attacks. |
| 15 | 85.5 | 81.5 | 78.0 | 81.7 | Mark the check and threatened rook separately. Two reviewers found the same orange on the king’s previous move confusing. |
| 16 | 82.5 | 77.0 | 78.0 | 79.2 | Use a neutral history arrow and add immediate Blitz practice. Two reviewers questioned the next difficulty shown below the current puzzle. |
| 17 | 82.5 | 81.5 | 75.5 | 79.8 | Exercise ten positions and place the target beside the round score. Two reviewers wanted distinct styles for comparison and action buttons. |
| 18 | 82.5 | 79.0 | 74.5 | 78.7 | Use a segmented control and outline the selected recap result. All three reviewers saw clipped corners on the active segment. |
| 19 | 80.5 | 80.5 | 77.0 | 79.3 | Round both segments, add an arrowhead and introduce a second hint. Two reviewers questioned the blocker marks or what they disclosed. |
| 20 | 80.5 | 81.5 | 75.5 | 79.2 | Show the squares covered on the back rank. The panel still flagged early clues, changing button emphasis and a low Play again button. |

## Decisions after review

- Keep the two attack paths on the first Daily fork diagram. Clear the target when the player must play the capture. Hints restore guidance in stages. Historical arrows on the final position could imply attacks on squares the king already left, so the replay returns to the actual position.
- Keep the timed result separate from the practice attempt. A correct retry leaves the original miss in the recap. The player can still advance directly. Links out to a source game stay in the completed round.
- Keep the missed move visible and hold the solution until the player requests it. On a back-rank mate the marked pawns block escape and the crosses identify the nearby empty squares the checking piece covers.
- After round 20, move the pawn clue behind Hint, keep Retry prominent when comparing the solution, return keyboard focus to the practice board, and put the two actions side by side for a single miss. Those changes in `f53af2e` received browser checks without a further judging round. Multiple misses keep individual retry rows and can require scrolling.

## Verification

Each round built the web client and ran an isolated Chrome walkthrough of the relevant flow. The entry layout checks recorded 36 cases per round across Daily and Blitz, Chromium and WebKit, and nine widths from 360 to 1920 pixels. Gameplay checks used fixtures at 390 and 1440 pixels. The board stayed at 165px for Daily and 181px for Blitz on the phone during sampled captures. Tests cover tapping, dragging, the follow-up, hints, cancelling practice, preserving scores and reduced motion. The ten-puzzle test repeats a synthetic position to exercise the full progress strip.

TypeScript passed and 120 targeted tests passed in 15 files. A new test initially expected a pawn-wall marker for a queen mate supported by a king. The corrected test distinguishes those positions. The full browser suite passed, including Rematch, historical studies, puzzle feedback, capture timing and tactical walkthroughs.

## Individual scores

| Round | Reviewer | UX | Chess | Design | Simplicity | Polish | Identity | Coaching |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | Astra | 8 | 9 | 8 | 8 | 8 | 7 | 8 |
| 1 | Neon | 7 | 8 | 8 | 8 | 8 | 7 | 8 |
| 1 | Opus | 7 | 8 | 7 | 7 | 7 | 6 | 7 |
| 2 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 8 |
| 2 | Neon | 7 | 8 | 8 | 8 | 8 | 7 | 7 |
| 2 | Opus | 8 | 8 | 7 | 8 | 7 | 6 | 7 |
| 3 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 8 |
| 3 | Neon | 8 | 8 | 8 | 8 | 8 | 8 | 7 |
| 3 | Opus | 8 | 8 | 7 | 8 | 7 | 6 | 7 |
| 4 | Astra | 8 | 9 | 8 | 8 | 8 | 7 | 8 |
| 4 | Neon | 7 | 7 | 8 | 8 | 8 | 7 | 7 |
| 4 | Opus | 8 | 8 | 7 | 8 | 7 | 6 | 7 |
| 5 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 8 |
| 5 | Neon | 8 | 8 | 8 | 9 | 8 | 7 | 8 |
| 5 | Opus | 8 | 8 | 7 | 8 | 7 | 6 | 8 |
| 6 | Astra | 8 | 8 | 8 | 9 | 8 | 7 | 8 |
| 6 | Neon | 8 | 7 | 8 | 8 | 8 | 8 | 7 |
| 6 | Opus | 7 | 8 | 7 | 8 | 7 | 6 | 7 |
| 7 | Astra | 8 | 8 | 8 | 9 | 8 | 7 | 7 |
| 7 | Neon | 8 | 8 | 8 | 9 | 8 | 8 | 7 |
| 7 | Opus | 8 | 8 | 8 | 8 | 7 | 6 | 7 |
| 8 | Astra | 8 | 9 | 8 | 9 | 7 | 7 | 8 |
| 8 | Neon | 7 | 8 | 7 | 8 | 7 | 8 | 8 |
| 8 | Opus | 7 | 8 | 7 | 8 | 7 | 6 | 7 |
| 9 | Astra | 9 | 8 | 8 | 9 | 8 | 7 | 8 |
| 9 | Neon | 8 | 8 | 8 | 9 | 8 | 7 | 8 |
| 9 | Opus | 8 | 8 | 7 | 8 | 7 | 6 | 8 |
| 10 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 8 |
| 10 | Neon | 8 | 9 | 8 | 9 | 8 | 8 | 8 |
| 10 | Opus | 7 | 8 | 8 | 8 | 7 | 6 | 7 |
| 11 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 8 |
| 11 | Neon | 8 | 9 | 8 | 9 | 8 | 8 | 7 |
| 11 | Opus | 8 | 8 | 8 | 8 | 8 | 6 | 8 |
| 12 | Astra | 9 | 9 | 8 | 9 | 8 | 7 | 8 |
| 12 | Neon | 8 | 8 | 8 | 9 | 8 | 8 | 7 |
| 12 | Opus | 8 | 8 | 7 | 8 | 7 | 6 | 8 |
| 13 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 8 |
| 13 | Neon | 8 | 8 | 8 | 9 | 8 | 8 | 8 |
| 13 | Opus | 8 | 8 | 8 | 8 | 8 | 7 | 8 |
| 14 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 8 |
| 14 | Neon | 8 | 8 | 8 | 9 | 8 | 7 | 9 |
| 14 | Opus | 8 | 8 | 8 | 7 | 8 | 7 | 8 |
| 15 | Astra | 9 | 9 | 8 | 9 | 8 | 7 | 9 |
| 15 | Neon | 8 | 8 | 8 | 9 | 8 | 8 | 8 |
| 15 | Opus | 8 | 8 | 8 | 8 | 7 | 7 | 8 |
| 16 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 8 |
| 16 | Neon | 8 | 8 | 8 | 8 | 7 | 7 | 7 |
| 16 | Opus | 8 | 8 | 8 | 8 | 8 | 6 | 8 |
| 17 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 8 |
| 17 | Neon | 8 | 8 | 8 | 9 | 8 | 8 | 8 |
| 17 | Opus | 8 | 8 | 8 | 7 | 8 | 6 | 7 |
| 18 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 8 |
| 18 | Neon | 8 | 8 | 7 | 9 | 8 | 7 | 8 |
| 18 | Opus | 8 | 8 | 7 | 8 | 7 | 6 | 7 |
| 19 | Astra | 8 | 8 | 8 | 9 | 8 | 7 | 8 |
| 19 | Neon | 8 | 8 | 8 | 9 | 8 | 7 | 8 |
| 19 | Opus | 8 | 8 | 8 | 8 | 7 | 6 | 8 |
| 20 | Astra | 8 | 8 | 8 | 9 | 8 | 7 | 8 |
| 20 | Neon | 8 | 8 | 8 | 9 | 8 | 8 | 8 |
| 20 | Opus | 8 | 8 | 7 | 8 | 7 | 6 | 8 |

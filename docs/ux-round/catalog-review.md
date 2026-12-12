# Daily puzzle review · Learning from a late miss

The most useful change was letting the player make the second decision again. A player who finds the opening check and then misses the follow-up can see the reply, retry that turn, or compare the material in the two lines. The original score stays intact.

## Reading the results

The panel average was **66.5/100** in round 1 and **78.8/100** in round 20. The highest average was **81.0/100** in round 14. Coaching and chess visualization gained the most. Visual design was flat. The final panel gave identity the lowest mean. The target of 9 from every reviewer on every dimension remains open.

These are subjective ratings of screenshots and test notes from one Lichess puzzle, 00sO1. They cannot establish learning gains or physical touch quality. The evidence changed as each part of the flow became available. Rounds 1–5 emphasize the miss, 6–10 the retry, 11–15 the replay, and 16–20 the session recap. Treat small score differences cautiously.

Astra, Neon and Opus each contribute one score per round. After a context handoff, I re-rated the saved images for the first four Astra entries because the original Astra numbers were unavailable. Those four entries are retrospective. The reviews used the [earlier reference assessments](council.md#reference-scores), with no new competitor tests. Some feedback arrived after the next change had started. Each score belongs to the version shown to that reviewer.

| Criterion | Weight | First panel / 10 | Last panel / 10 |
|---|---:|---:|---:|
| Intuitive UX | 20% | 7.0 | 8.0 |
| Chess visualization | 20% | 5.3 | 8.0 |
| Visual design | 15% | 7.7 | 7.7 |
| Simplicity | 15% | 8.0 | 8.7 |
| Interaction polish | 10% | 7.0 | 7.7 |
| Creativity and identity | 10% | 6.3 | 6.7 |
| Coaching | 10% | 5.0 | 8.0 |

## Iterations

Each reviewer’s total is out of 100. The panel mean uses the unrounded totals.

| Round | Astra | Neon | Opus | Mean | Change or finding |
|---|---:|---:|---:|---:|---|
| 1 | 66.0 | 67.0 | 66.5 | 66.5 | The miss displayed a green check arrow and explained only that Black had to answer check. |
| 2 | 69.0 | 70.5 | 68.0 | 69.2 | Show the mistaken move in red and use the recorded explanation. The reply was still missing. |
| 3 | 72.0 | 75.5 | 70.0 | 72.5 | Keep the legal reply alongside the explanation and let the player step to the capture. |
| 4 | 70.0 | 72.5 | 69.0 | 70.5 | Test a preview of the second rook. It looked like a move through the first rook, so remove that preview. |
| 5 | 79.5 | 75.0 | 72.0 | 75.5 | Show a legal exchange one move at a time. Reviewers caught an arrow pointing at a future move. |
| 6 | 79.5 | 73.0 | 69.5 | 74.0 | Add an unscored retry at the missed turn. The position lost its last-move highlight. |
| 7 | 79.5 | 76.5 | 74.0 | 76.7 | Restore the highlight and add progressive hints. The correction looked identical to a reveal. |
| 8 | 82.5 | 78.5 | 75.0 | 78.7 | Acknowledge a correct retry. Preview the potential recapture separately from the move played. |
| 9 | 80.5 | 77.0 | 77.0 | 78.2 | Highlight the other capture and exercise Escape and a different legal move. The hint gave away too much. |
| 10 | 80.5 | 77.5 | 74.0 | 77.3 | Explain which move the player tried, strengthen the target ring and handle promotion choices. |
| 11 | 79.5 | 80.5 | 77.0 | 79.0 | Trace the last reply and replay from the beginning. The heading called an already correct move a better move. |
| 12 | 82.5 | 79.5 | 77.0 | 79.7 | Prioritize advancing the replay. The pawn caption and arrow described different moves. |
| 13 | 82.5 | 80.5 | 77.0 | 80.0 | Show the checking move clearing a square. The open rook path disappeared one step too early. |
| 14 | 85.5 | 79.5 | 78.0 | 81.0 | Keep the rook path visible after the block. Describe the actual bishop-for-pawn trade on a miss. |
| 15 | 82.5 | 80.5 | 75.5 | 79.5 | Show the block and the open path together. Count the moves continuously, with optional examples labeled. |
| 16 | 82.5 | 74.5 | 75.5 | 77.5 | Open the missed position directly from results. Play Blitz still dominated the recap. |
| 17 | 80.5 | 78.5 | 75.5 | 78.2 | Promote Try again. Reviewers found that the label made the attempted move sound like the solution. |
| 18 | 80.5 | 80.5 | 75.0 | 78.7 | Identify the played move and preview the remaining threat to the bishop. The two captures competed visually. |
| 19 | 82.5 | 78.5 | 78.0 | 79.7 | Give the bishop capture its own step. The three completion metrics wrapped on a narrow phone. |
| 20 | 82.5 | 78.5 | 75.5 | 78.8 | Align the metrics and contrast the two trades in words. Reviewers wanted a visual comparison and a direct way to see the solution. |

## What the chess supports

- **Ba5+** frees e1. Black can block the check with **…b6**, leaving the f1 rook a path to the rook on d1. The replay checks the geometry before labeling a clearance.
- **Bxb6+ axb6** trades a bishop for a pawn. White can still play Rxd1. The extra check is costly even though the rook capture remains legal.
- **Rxd1** immediately is the catalog answer. At 100,000 nodes, local Stockfish preferred it to Bxb6+ and continued with …bxa5. The optional **…Rxd1 Rxd1 bxa5** branch demonstrates how the second rook can recapture. White trades a bishop for a rook in that example. The example is legal and carries no claim of best play.
- The server can attach a legal mate or favorable capture when explaining a miss. Coverage is limited to recognizable short lines. Quiet continuations can still rely on text. Practice follows the recorded line. A different legal move receives a prompt to find that line. Scored submissions retain their engine check for alternatives.

## Verification

The four implementation commits are `fe3ee0a`, `2f5765c`, `97cb22c` and `5a0a7c9`. After the last scores I added material icons to the line selectors, a separate Solution action on missed results, and the threat arrow on the penultimate step. These edits received browser checks without a further scoring round.

Each round ran a web build and an isolated Chrome walkthrough at 390 and 1440 pixels. The walkthrough uses a real position and scripted grading with the application’s move explanation. It checks board stability and horizontal overflow. Separate entry layout checks covered Daily and Blitz at nine widths from 360 to 1920 pixels in Chromium and WebKit. Each round logged 36 entry checks. The final run also exercised hints, Escape, returning from review, direct solution access and the original two submissions.

TypeScript and 122 targeted tests in 15 files passed. The full browser suite passed on a clean rerun after an initial timeout waiting for the transient Rematch reconnect status. A supplemental browser check loaded a saved review without a reply, tried the wrong promotion and found the recorded underpromotion without changing the submission count. A SQLite regression checks that a miss retains its legal reply across duplicate delivery while the scored solution remains unchanged.

## Individual scores

| Round | Reviewer | UX | Chess | Design | Simplicity | Polish | Identity | Coaching |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | Astra | 7 | 5 | 8 | 8 | 7 | 6 | 5 |
| 1 | Neon | 7 | 5 | 8 | 8 | 7 | 7 | 5 |
| 1 | Opus | 7 | 6 | 7 | 8 | 7 | 6 | 5 |
| 2 | Astra | 7 | 6 | 8 | 8 | 7 | 6 | 6 |
| 2 | Neon | 7 | 6 | 8 | 9 | 7 | 7 | 5 |
| 2 | Opus | 7 | 6 | 8 | 8 | 7 | 6 | 5 |
| 3 | Astra | 7 | 7 | 8 | 8 | 7 | 7 | 6 |
| 3 | Neon | 7 | 8 | 8 | 9 | 7 | 7 | 6 |
| 3 | Opus | 7 | 7 | 8 | 8 | 7 | 6 | 5 |
| 4 | Astra | 7 | 6 | 8 | 8 | 7 | 7 | 6 |
| 4 | Neon | 7 | 6 | 8 | 9 | 8 | 7 | 6 |
| 4 | Opus | 7 | 6 | 8 | 8 | 7 | 6 | 6 |
| 5 | Astra | 8 | 8 | 8 | 9 | 7 | 7 | 8 |
| 5 | Neon | 8 | 7 | 8 | 8 | 7 | 7 | 7 |
| 5 | Opus | 7 | 7 | 8 | 8 | 7 | 6 | 7 |
| 6 | Astra | 8 | 8 | 8 | 9 | 8 | 7 | 7 |
| 6 | Neon | 7 | 7 | 8 | 8 | 7 | 7 | 7 |
| 6 | Opus | 7 | 7 | 7 | 8 | 7 | 6 | 6 |
| 7 | Astra | 8 | 8 | 8 | 9 | 8 | 7 | 7 |
| 7 | Neon | 8 | 7 | 8 | 9 | 7 | 7 | 7 |
| 7 | Opus | 8 | 7 | 8 | 8 | 7 | 6 | 7 |
| 8 | Astra | 9 | 8 | 8 | 9 | 8 | 7 | 8 |
| 8 | Neon | 8 | 7 | 8 | 9 | 8 | 7 | 8 |
| 8 | Opus | 8 | 7 | 8 | 8 | 7 | 6 | 8 |
| 9 | Astra | 8 | 8 | 8 | 9 | 8 | 7 | 8 |
| 9 | Neon | 8 | 7 | 8 | 8 | 8 | 7 | 8 |
| 9 | Opus | 8 | 8 | 8 | 8 | 7 | 6 | 8 |
| 10 | Astra | 8 | 8 | 8 | 9 | 8 | 7 | 8 |
| 10 | Neon | 8 | 7 | 8 | 9 | 7 | 8 | 7 |
| 10 | Opus | 8 | 7 | 8 | 8 | 7 | 6 | 7 |
| 11 | Astra | 8 | 8 | 8 | 9 | 7 | 7 | 8 |
| 11 | Neon | 8 | 8 | 8 | 9 | 7 | 8 | 8 |
| 11 | Opus | 8 | 8 | 8 | 8 | 7 | 6 | 8 |
| 12 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 8 |
| 12 | Neon | 8 | 8 | 8 | 9 | 7 | 8 | 7 |
| 12 | Opus | 8 | 8 | 8 | 8 | 7 | 6 | 8 |
| 13 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 8 |
| 13 | Neon | 8 | 8 | 8 | 9 | 8 | 7 | 8 |
| 13 | Opus | 8 | 8 | 8 | 8 | 7 | 6 | 8 |
| 14 | Astra | 9 | 9 | 8 | 9 | 8 | 7 | 9 |
| 14 | Neon | 8 | 7 | 8 | 9 | 8 | 8 | 8 |
| 14 | Opus | 8 | 8 | 8 | 8 | 7 | 7 | 8 |
| 15 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 8 |
| 15 | Neon | 8 | 8 | 8 | 9 | 8 | 8 | 7 |
| 15 | Opus | 8 | 8 | 7 | 8 | 7 | 6 | 8 |
| 16 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 8 |
| 16 | Neon | 8 | 7 | 7 | 8 | 7 | 7 | 8 |
| 16 | Opus | 8 | 8 | 7 | 8 | 7 | 6 | 8 |
| 17 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 6 |
| 17 | Neon | 8 | 7 | 8 | 9 | 8 | 8 | 7 |
| 17 | Opus | 8 | 8 | 7 | 8 | 7 | 6 | 8 |
| 18 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 6 |
| 18 | Neon | 8 | 8 | 8 | 9 | 8 | 7 | 8 |
| 18 | Opus | 8 | 7 | 8 | 8 | 7 | 6 | 8 |
| 19 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 8 |
| 19 | Neon | 8 | 7 | 8 | 9 | 8 | 7 | 8 |
| 19 | Opus | 8 | 8 | 8 | 8 | 7 | 7 | 8 |
| 20 | Astra | 8 | 9 | 8 | 9 | 8 | 7 | 8 |
| 20 | Neon | 8 | 7 | 8 | 9 | 8 | 7 | 8 |
| 20 | Opus | 8 | 8 | 7 | 8 | 7 | 6 | 8 |

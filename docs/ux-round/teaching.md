# Show what changed on one board

A player should be able to point to the piece in trouble, see the reply, then see what a different move changes. Keep the board in the same place, with their own pieces at the bottom. Let the player take as long as they need on each position.

## A short lesson

1. **Before your move**. Start at `fenBefore`. Mark the piece at risk with a ring and show one relationship with an arrow. For a guard about to leave, show the guard pointing to its piece. For an existing threat, show the attacker pointing to its target. If neither applies, identify the piece about to move. Don't ask the player to decode a move list.
2. **Your move**. Play the move. Keep the same target in view. Replace the previous arrow with the opponent's legal reply. Say what changed while the endangered piece is still visible. For a moved guard, “Your pawn moved to e4. It can’t take back on f4 anymore.”
3. **See their reply**. Move one piece per press. Name what disappeared and who took it. If there is a recapture, let the learner step through it before summarizing the trade. Switch to “They could…” at the first difference from the game. Keep the hypothetical label for the rest of that line.
4. **Show a better move**. Reset visibly to the same decision position with “Back to your turn.” Play the saved suggestion and show its effect on the same piece or square. If the identical reply is still possible, a legal response can demonstrate the difference. Label this “If they try the same move.” A hypothetical test makes no prediction about how they would actually respond.
5. **Try it**. Return to the decision position without marks. Give a task tied to the lesson, such as “Can you keep your bishop protected?” Accept other sound moves. Keep a way to revisit the comparison without having to solve the position.

Use one changing forward button and Back. Back always restores the prior board, marks and sentence, including across the return to the decision. Put the caption and buttons together within reach of the board on phones. Show whose turn it is in words. A ring and a named piece work without color. Keep the same steps without animation when reduced motion is enabled. Show notation and estimates as secondary detail.

## Worked positions

These examples were replayed with chess.js. Alternatives illustrate legal responses to the specific threat. Use the actual saved suggestion in production. No engine ranking was assumed for these examples.

### A guard walked away

From the “a guard that walked away” test in `test/analysis/moment-story.test.ts`, White to move.

`r3k2r/p1pq1pb1/1pn1b1pp/1Q1n4/3P1B2/3BPN2/PP1N1PPP/R4RK1 w kq - 1 12`

- Ring f4 and draw e3 to f4. “Your pawn on e3 protects your bishop on f4.”
- Play 12.e4. Keep the ring. Change the arrow to d5 to f4. “Your pawn has moved past the bishop. Their knight can take it.”
- Play 12…Nxf4. “Their knight took your bishop. You can’t take the knight back.”
- Reset. Play 12.Rac1. “Moving the rook leaves your pawn on e3.” Show e3 to f4 again.
- If demonstrating 12…Nxf4, pause after it. “This time your pawn can take the knight.” Play 13.exf4. “You traded a bishop for a knight.”

### A queen moved into danger

After 1.e4 e5 2.Nf3, the learner is Black. The previous move attacked e5. That fact alone misses the lesson.

- Play 2…Qg5. Ring g5 and point from f3. “Your queen landed where their knight can take it.”
- Play 3.Nxg5. “Their knight took your queen on g5.”
- Reset and play 2…Nc6. “Your queen stays on d8. Your knight now protects the pawn on e5.” Point from c6 to e5. A concrete demonstration is 3.Nxe5 Nxe5. “If they take your pawn, you can take their knight.”

### A check that can be blocked

After 1.f3 e5, White to move.

- Play 2.g4. Show the queen's route from d8 to h4. “Your pawn went past g3.”
- Play 2…Qh4#. Point from h4 to e1. “Their queen gives check. You can’t block it, take the queen or move your king out of check.”
- Reset and play 2.e4. “Your pawn is still on g2.”
- Show 2…Qh4+ on the same board. “The same check has an answer now.” Show g2 to g3. Play 3.g3. “Your pawn blocks the queen’s path to your king.”

### A quieter mistake

For the test ending 11…Qb4 12.Nxc7 Rb8, show one consequence per position. “Their knight took your pawn on c7.” Then point from c7 to a8. “It attacks your rook, too.” Show the rook moving to b8. Don't claim a rook was lost. If no concrete difference is provable after the alternative, name the suggested move and show it without inventing a reason.

## Evidence and limits

- `src/server/analysis/moment.ts` builds `MomentReplay` from the saved game analysis. The existing `replay=1` path supplies before and after positions, the played move, up to five recorded half-moves, a possible continuation after the played move, and an optional suggested move. Its suggested score reuses the before estimate. There is no stored reply to the suggestion. Build the first comparison locally without evaluating every legal move. Reserve `moment/try` for actual exploration.
- `src/web/analysis/shared/film.ts` currently advances through the reply sequence in one action. Its hint shows the suggestion as an arrow. Reuse `Stage.set`, `play`, `ring` and `arrow` for individually reversible steps. Generate captions from each move's **preceding** position and verbose chess.js move, including the captured piece. Keep the existing cancellation guard when switching steps or games.
- `src/server/analysis/focus.ts` distinguishes the attack that starts an exchange from the most valuable piece lost in it. The two targets can differ. `cost.at` is zero-based in the reply line. Use the actual board at each step. Include later recaptures in the evaluated four half-moves and account for anything the learner took on the initial move. Avoid a net result when the exchange is unfinished.
- `src/server/analysis/moment-story.ts` identifies newly attacked pieces and likely causes. Use the finding to select a lesson and verify the specific relationship on the board. A count of defenders cannot establish that a pinned piece can recapture. For immediate threats, apply the same legal capture on each branch and compare legal recaptures. Check the victim's identity, promotion and square. En passant removes a pawn away from the destination.
- Never append the original punishment to the suggestion. For a comparison, check the exact reply in legal moves after the suggestion. If the move disappears, distinguish a moved target, captured attacker or blocked path only with board evidence. A move can remain legal but cease to be a capture or mate. For longer combinations, show the verified steps and skip unsupported claims about safety.
- At mate, the stored blocked squares are all neighbors of the final king. Some contain friendly pieces. Show the checking line on the final board and avoid describing every neighbor as attacked. If the saved continuation ends before mate, say the engine predicts mate and stop at the last available position.
- A missing recorded reply can mean the game ended. A recovery can mean this mistake was temporary. Keep the distinction between history and possibilities visible. For a held move, absent suggestion or identical suggestion, omit the better-move comparison. A player should never be asked to correct a move the analysis recommends.

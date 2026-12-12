# Chess you can work out on the board

Eight parallel Astra explorations produced ten proposals apiece. Related ideas recur across themes. The examples below illustrate the designs. None of the learning effects has been measured.

## The first experiment

Open **Analysis → The moment → Play their side** at the start of a reviewed line with an engine reply. Your move appears, and you play the opponent’s pieces from your usual viewing angle. The board recognizes the recorded reply and the engine reply separately. Other legal moves invite another try without a verdict. A hint identifies the piece. You can reveal the reply at any point.

If the replay identifies a fork involving two targets among your king, queens and rooks, find them yourself. Each tap draws one attack. For example, after Black promotes to a knight on h1, the game continuation in the test fixture is Nd6+. White can also play Nf6+, attacking the king on e8 and queen on d7. Tap the two targets to see why the move matters. Comparing Black’s queen promotion shows how giving check first prevents the knight jump. The exercise uses saved moves, changes no score and sends no new move for evaluation.

This combines **Their turn** and **Steal both pieces** from the opponent round.

## Puzzle lab

Open **Puzzles → Lab** to play these exercises. Each has a direct URL under `/drills?mode=lab&lesson=` followed by the name in the first column. No Lab attempt changes your practice history or scores.

| Lesson | Exercise | What to try |
| --- | --- | --- |
| `mate` | Mate or exit | Watch one pawn move. Tap the rook’s mating destination or the king’s escape. Each round uses four pairs of positions. Retry misses without a clock. |
| `pin` | Change one move | Try to recapture with a pinned knight. Change the king’s preceding move and try the same recapture. |
| `diagonal` | Rebuild the diagonal | Watch the moves, then tap the squares two pieces vacated, starting with the last one. Step through the line and play the bishop capture. |
| `nemesis` | The move Nemesis didn’t play | Defend a fork, then try the old knight check yourself and prove you can capture the knight. |
| `king` | Hold the king | Find mate before seeing your game move. Hold the opposing king or press Space on it to revisit the lesson. Release to reveal the game. |

**Personal positions.** Rebuild the diagonal searches the latest 16 games for up to two additional lines. The Nemesis exercise in Lab is an example. A saved **Take my turn** line offers the same exercise when your first different move permits the original knight fork but makes a legal recapture possible, and Nemesis chose a different reply. The temporary board replays that hypothetical check without changing the saved line.

**Mate opportunities.** Hold the king starts with a verified, graded mate-in-one lesson from your own games. It checks up to 24 candidate games on each side of practice for up to 16 reviewed rated Chess.com Blitz games per period. The scan skips ambiguous timing, unreadable games and PGNs over 8 KiB. Only your first opportunity per game counts, and any immediate mate counts as a conversion. Later positions are playable even if there are no earlier games to compare. When there are earlier games, the displayed counts use equal numbers of games from each period. A labeled example is available when a personal pair is missing.

These counts describe the games sampled. They do not measure the effect of Lab practice. To test learning, compare unassisted first attempts on unfamiliar positions with ordinary replay. The [original untimed prototype](mate-or-exit.html) is still available for comparison.

## All 80 proposals

### Reading the opponent

1. **Their turn** — Pause before “See their reply” and hide the tactical cue. Let me play their pieces without flipping the board. Reveal what they played and what the engine suggested separately. If they resigned, skip the historical comparison.
2. **What changed?** — Scrub their last move backward with one finger, then tap a piece they newly attack. Trace the opened line in ice. Include attacks from a stationary bishop uncovered by a pawn push, even when the pawn attacks nothing.
3. **Find another way** — After predicting a strong reply, rewind one ply and invite a different move. Accept either reply within a stated evaluation tolerance from the same search. Check unlisted guesses before judging them. Skip the invitation when only one move is legal.
4. **Steal both pieces** — Drop their knight onto a fork, then tap both victims before the arrows appear. The knight springs back, leaving two faint rings to guide your defense. Distinguish an attacked queen from a guaranteed material gain if she can escape.
5. **What would they play?** — Draw one reply you expect from your opponent and another you fear most. Tap either path to replay its consequence. Compare the first with the game and evaluate the second independently. Let one move answer both questions.
6. **Find the refutation** — When your predicted capture looks promising but fails, keep it on the board and switch sides. Find your own immediate recapture before seeing the engine line. Offer this retry only when a legal recapture demonstrably changes the evaluation.
7. **One square** — Hide the reply and ask only where they can give mate. Tap any mating square to see one legal finish. If two pieces can reach it, show the mating move without requiring the player to name the attacker.
8. **Set the trap again** — After a pawn reaches the last rank, let me change its promotion in place and predict my available escapes. Replay each result from the same position. Distinguish a queen that stalemates from a rook that keeps play alive.
9. **Same danger, different game** — After solving a back rank mate, jump to an unseen imported game with another immediate mating threat. Leave the board unmarked and ask for their finish, then your prevention. Skip repeated positions even when the move numbers differ.
10. **Bring both threats back** — Play two different mates for their side, rewinding after each. Both paths stay faintly visible as you take back your mistake. Make one defense, then tap each path to test it. If a move became illegal, show what blocked it.

**First test** · Proposal 10 makes the player prove one defense against two replies while the board remembers both routes. With White’s king on g1 and pawns on b2, f2, g2 and h2 against Black’s king on g8 and rooks on a8 and e8, b3 allows both Ra1# and Re1#. Replace b3 with h3 and try each check. Both allow Kh2. Compare the share of players who prevent every immediate mate on their first try in a new position after this exercise versus ordinary replay. Effort is moderate using the existing board and legal move generator. The main risk is implying lasting safety. Check every legal reply for immediate mate and limit the verdict to this turn.

### Seeing long lines

1. **Watch this square** — Tap b7 in a completed replay. As you step through moves, a thin ice line appears only when a new attacker reaches b7. The player sees threats develop away from the last move. Switching lines clears the watch.
2. **Follow the bishop** — Tap a bishop instead. Its diagonal ends at the first blocker, lengthening or shrinking as other pieces move. This shows how a stationary piece gains reach. If the bishop is captured, stop tracking even if another bishop takes its place.
3. **Skip the captures** — After review, tap the final capture’s destination to replay only positions where the eventual attacker gained or lost sight of that square. Quiet moves become landmarks. Keep the original move numbers visible so skipped replies never look consecutive.
4. **Pull the thread** — Before a capture in review, drag the target toward its attacker. Each thumb width rewinds to an earlier blocker’s departure, restoring the whole position. Release to see the open line again. Reverse direction on a flipped board to check continuity.
5. **Which line opens first?** — At the shared start of Your line and Solution, tap a bishop and a target, then predict which line connects them first. Selecting either existing label jumps to its first connection. Allow ties and lines that end without connecting.
6. **Find the obstruction** — After a miss, tap where you expected your rook to reach. If a piece blocks the file, the ice stroke stops there. Tap that piece to revisit when it arrived. For an original blocker, show the starting position.
7. **One empty square** — Hide all arrows during replay. Outline only the last square vacated along the attack path. Tap it to alternate the positions immediately before and after it emptied. This isolates the clearance. Skip paths that were always open.
8. **Can it take back?** — Tap a pinned defender after a capture. A solid path shows a legal recapture. If moving exposes its king, show the uncovered ray instead. Test a rook recapturing along the pin or taking the pinning piece.
9. **Spot it elsewhere** — After a clearance replay, open another reviewed game where two blockers left a different diagonal. Pause before the second departure and ask which target would come into view. Tap to predict, then step forward. Skip if no game matches.
10. **Rebuild the diagonal** — Freeze just before a bishop capture. Tap empty squares in reverse order of clearance. Each correct tap restores the position before that blocker left, revealing how the attack formed. Offer a single rewind when the same square emptied twice.

**First test** · Proposal 10 stands out because it asks the player to reconstruct the move order from empty squares before replay gives it away. After 7.Ne5 d4 8.a4 a5, pause before 9.Bxb7. Tap d5 to bring the pawn back, then f3 to restore the knight blocking the g2 bishop. Compare first-try accuracy identifying the last blocker on an unseen diagonal after this exercise versus ordinary replay. Effort is moderate using saved positions and move history. The main risk is guessing what to tap on a small phone. Use the existing caption to ask “Which square cleared last?” and keep ordinary stepping available.

### Discovering tactics

1. **Take it back** — After a missed capture, play the defender and try to recapture. If a pinned knight snaps home, a thin ice line connects rook and king through its square. Check for a second legal defender before calling the target loose.
2. **Trace the opening** — Freeze a discovered attack one move early. Draw from the hidden bishop to its eventual victim. The stroke stops at the blocker, then continues as the recorded move clears the diagonal. A second blocker must stop it again.
3. **Decline the fork** — After a checking knight fork, try to capture the knight instead of moving the king. This separates attacking two pieces from surviving the reply. Accept every legal capture of the checker, including one by the king.
4. **Plug the diagonal** — Slide a translucent defender between bishop and king to interrupt a skewer. On release, the queen behind the king stays visible while the checking line ends at the block. Only offer positions with a legal interposition.
5. **Choose the king’s exit** — Two legal king escapes end the same check. Tap the one that protects the forked rook, then take back after the knight lands. Verify the king can actually recapture on that square despite any distant bishop.
6. **Undo the order** — After a premature capture gets punished, rewind and play the recorded deflection. Repeat the identical capture and watch the old defender’s square fade. If another piece can still recapture, let it do so before drawing conclusions.
7. **One empty square** — Hide the arrows after a clearance combination. Tap the now empty square the rook needed to cross. Briefly restore the former occupant under your fingertip to show the obstruction. Accept only squares strictly between rook and victim.
8. **Slide along the pin** — Try two recaptures with a pinned rook in separate positions. One exposes the king and springs back. The other travels along the file and sticks. Include a case where taking the pinning rook itself is legal.
9. **Find the other end** — In a later imported game, pause before a similar capture with colors reversed. Tap the distant piece preventing a recapture, then play the capture unaided. Skip positions where an unrelated check also prevents the reply.
10. **Change one move** — Rewind one turn before a pin costs a pawn. Steer the defending king elsewhere, watch the identical capture replay, then drag the previously stuck knight to take back. Offer only branches where the same capture remains legal.

**First test** · Proposal 10 stands out because the player makes a failed gesture work by changing its cause. With White’s rook on e1 and Black’s knight on e7, try …Ke8 from f8. After Bxf5 the knight cannot budge. Rewind, play …Kg8 and repeat Bxf5. Now …Nxf5 lands. Compare first try accuracy on unseen recapture decisions after this drill versus ordinary replay, balancing pinned and free defenders. Effort is moderate using legal move generation and a temporary replay branch. The main risk is implying the alternate king move is best. Ask only whether the knight can take back.

### Thinking under time pressure

1. **Finish the thought** — When five seconds expire, freeze the clock and let the player finish the move before revealing the answer. Show how much longer it took to spot the tactic. A release exactly at zero stays a timeout even if it mates.
2. **Leave room to move** — A thin ice line recedes along the board edge. A notch marks the final second for finishing a drag. Rehearse when to stop searching and commit. Keep the notch fixed when playing Black.
3. **Borrow a second** — Give two positions ten seconds together. Carry unused time to the next board as soon as the move lands. Learn to bank time on a forced reply and spend it checking a fork. Pause during loading and verification.
4. **Steal the king** — After a rushed check misses mate, hand the player the defending king for five seconds without rotating the board. Escape to discover the hole in the net. Skip positions where only another piece can answer the check.
5. **Catch the change** — Replay two possible last pawn moves from the same position in random order. Tap the pawn that gave its king an escape before trying the rook check. Reject pairs where another piece still guards the opening.
6. **Beat your old move** — Replay your check from a time-pressure loss. Take five seconds to find the opponent’s reply, then rewind to repair the mistake. Practice looking for counterplay first. Accept other legal escapes and label the historical reply separately.
7. **Mate or exit** — A faint trace proposes a rook check as the opponent’s pawn lands. Within five seconds tap the rook’s destination for mate or the king’s escape square to refute it. Practice checking exits before committing. Exclude legal interpositions and captures.
8. **The false exit** — Leave an escape square open but guarded by a distant bishop. On a mistaken tap, trace the diagonal to teach a quick scan for defenders. Calculate coverage after the proposed check in case moving the rook uncovers the bishop.
9. **Lose the trace** — After a retry, deal an unseen position from another game with the same back-rank pattern. Play unaided in five seconds. Test recognition with a different rook file and reversed colors. Skip repeats even when move counters differ.
10. **Protect the last second** — Try to finish four fresh decisions with more of your twenty seconds left than before. Spend freely on ambiguous escapes. Only perfect runs qualify. Match prior difficulty and outcome mix, shuffle positions and keep Blitz records separate.

**First test** · Proposal 7 stands out because a single tap tests whether the player noticed what changed before firing off a familiar check. With a white rook on a1 and Black’s king on g8 behind f7, g7 and h7, tap a8 after …b6 for Ra8#, or h7 after …h6 because Ra8+ allows Kh7. Compare false mate calls on unseen five-second positions after this drill versus ordinary retries, tracking missed mates too. Effort is moderate for curated pairs, legal reply filtering and keyboard input. The main risk is dependence on the trace, so test transfer without it as in round 9.

### Training against Nemesis

1. **One move earlier** — Tap the rook you lost in a reviewed game. The board backs up to your last chance to prevent the fork. Play a defense against Nemesis. If the fork was already forced, rewind further or skip that example.
2. **Trace the hinge** — After reliving a fork, drag the two attacked pieces toward the square where the knight landed. Their ice trails meet there. The board rewinds for a live defense. Accept either target first and preserve Black’s orientation.
3. **Borrow my knight** — Play the fork yourself against your recorded mistake, then switch sides before the mistake and stop it against Nemesis. Learn which approach square matters. Label an unplayed punishment as analysis, even if it matches the rival’s plan.
4. **Pull the thread** — Drag the knight that took your rook backwards along its actual route. Each landing undoes one pair of moves. Release where you think the trap began and defend from there. Keep the original continuation intact when you branch.
5. **Bet on the reply** — After defending, tap where you expect the rival’s knight to land. Reveal its actual move, then try your prediction on a practice copy. Learn why a tempting check fails. A different reply alone never proves your prediction wrong.
6. **Hunt the repair** — If your bishop stopped a fork last time, Nemesis now prefers a safe move attacking that bishop before trying again. Learn to protect the defender or replace it. Only target a bishop that actually answered the fork in a saved line.
7. **Leave one footprint** — After a repeated fork costs material, the study rewinds and leaves one ice ring on the knight’s landing square. Play immediately to deny it. On the next attempt the ring disappears. Never rewind a normal rematch automatically.
8. **Dare the fork** — Replay a loss alongside a near match where the same knight check permits a recapture. Leave both targets in place if you dare. Nemesis tests the difference. Verify the recapture is legal even when the apparent defender is pinned.
9. **Change the address** — In a fresh rematch, Nemesis favors a safe approach to the same fork on another file. Only after the exchange, tap the knight to toggle between both games. Compare target geometry. Count no attempt if the threat never arose.
10. **The move I didn’t play** — When Nemesis replies elsewhere, drag its ghost knight onto the old fork square. Capture it on a temporary board, then resume play. Discover what your defense prevented. Offer only legal checks with verified recaptures.

**First test** · Proposal 10 stands out because the player can prove a defense worked even when the rival declines the trap. In a sample loss, h3 allowed …Nc2+ and Kd1 …Nxa1. Replay with Bd3 instead. When Nemesis moves elsewhere, drag its b4 knight to c2 and play Bxc2 before returning to the live game. Compare unprompted defenses per verified fork opportunity in later unfamiliar rematches against ordinary replay, counting only first encounters. Medium effort using saved positions and an isolated board. The main risk is implying the rival considered that check. Label the branch “Try the old check” and keep it out of match history.

### Comparing alternatives

1. **Find the split** — Open a saved attempt directly at its first departure from your game. Tap the last shared move to replay both choices in turn and see where your plan changed. If the attempt matches so far, resume at its tip.
2. **Follow one piece** — Touch the rook you lost. As you scrub, an ice outline tracks where that rook went in Line B while your game fills the board. See which retreat escaped the attack. Track both rooks through castling by origin.
3. **Same reply** — Drag the opponent’s recorded reply onto your alternative position. See whether the same capture still works before watching what Nemesis actually played. If the route is blocked, stop the piece at its origin and ring the obstruction.
4. **Pull the thread** — Tug a checking bishop backwards along its diagonal. The board rewinds until the pawn that opened the diagonal slips back into place. Release to try another pawn move. Offer a tap equivalent and skip the gesture for knight checks.
5. **Call the escape** — Before revealing either continuation, tap where your king could step after the same check in both lines. Flip between legal exits on the board to spot which escape your move bought. Accept multiple answers and allow “No exit”.
6. **Test the defender** — After losing a piece, tap the defender you expected to recapture. Try the recapture in your game and a saved line. If moving it exposes your king, trace the pin. Accept a legal recapture even when it loses material.
7. **One square** — Hold a contested square to switch from your game to Line A at the same turn. Only legal captures onto that square get ice dots at their origins. Release to compare. If one line ended earlier, stop at the last shared turn.
8. **The missing castle** — When two lines reach identical piece layouts, tap the king to try castling in each. Replay the rook’s round trip to explain the lost right. Check the saved move history and distinguish lost rights from a temporarily attacked crossing square.
9. **Carry the question** — In a later reviewed loss, replay a familiar question from your study, such as “Can I block this check?” Try a block before revealing the game move. Match by legal interpositions regardless of board orientation and skip double checks.
10. **Keep the queen there** — Tap the mating queen to keep her still. Slide your pawn between its played and saved squares. Watch the checking ray snap shut and find the capture. Require the same legal queen move in both lines.

**First test** · Proposal 10 isolates one decision more clearly than replaying two replies and keeps the threat in sight throughout. After 1.f3 e5 2.g4 Qh4#, slide the pawn back to Line B’s g3. The diagonal closes and you can play gxh4. Measure the share of players who find the block unaided on a different eligible position after trying this versus Compare lines. Medium effort using saved Rivet histories and a local preview. The main risk is mistaking the hypothetical reply for Nemesis’s choice. Label it “Same reply” and leave both matches untouched.

### Playing without notation

1. **Stay with my piece** — In Blitz fork review, tap the checking knight to play the recorded reply. Focus stays on the knight. The caption and screen reader say “King moved. Knight still on d6.” Let the player find the second target before naming it.
2. **Walk the line** — In Daily recap, slide from a bishop toward its target or press Enter to advance one diagonal square at a time. Speak each square and occupant so the player can locate the obstruction. Stop at the first piece, even on a flipped board.
3. **Start at the loss** — Activate a captured queen’s square to rewind directly to the last position where she was shielded. Name the piece that stood between her and the attacker. Skip the shortcut if the attack was already open.
4. **Try the exits** — After mate, nudge the king toward a neighbour or activate that square. The king springs back with a caption and spoken reason, “Your pawn blocks f7.” Recalculate attacks through the vacated square. With reduced motion, keep the king still.
5. **Bet on a guard** — Before replaying your missed move, tap or keyboard-select a piece you think will lose protection. Play the move and read that piece’s defenders before and after. If one guard remains, name it so the player can check their prediction.
6. **Put it back** — After the queen takes your bishop on e2, tap e2 to undo the capture. Tap again to undo your rook move. Hear “Rook on e1 guards the bishop again.” Offer this repair only for a verified lost guard with no immediate recapture.
7. **One square tells the trade** — Keep activating d1 through a reviewed exchange. Each activation replaces the occupant and announces just who took whom. The player can count what each side surrendered without tracking origins. Stop when the next move leaves the exchange.
8. **Where did it go?** — In en passant review, activate the empty square the captured pawn occupied. Alternate the two positions under one fingertip, announcing the pawn removed from d5 and the captor landing on d6. Preserve focus on d5 through both changes.
9. **Find the hinge again** — In another imported game with a verified skewer, pause before the king moves. Ask which occupied square must clear to reach the queen. Accept a tap or keyboard choice, then play the recorded reply. Skip positions with another blocker.
10. **Through the king** — In skewer recap, slide along the checking diagonal until the king stops you. Push again to play its recorded escape, then continue to the exposed piece. Repeated activation of the bishop gives the same spoken stops. Never slide through a blocking reply.

**First test** · Proposal 10 stands out because one continuous gesture lets the player feel exactly when the diagonal opens. From Black’s bishop on b4, stop at “White king, d2.” Advance to hear “King moves to c2. Path open.” Continue to “White queen, e1.” Mirror each phrase in the existing caption. Compare first unaided capture accuracy on a different skewer after this recap versus ordinary replay, recording touch and screen reader results separately. Medium effort using the recorded line and existing skewer detection. The main risk is accidentally skipping the king’s reply. Require a fresh push or activation at the stop and keep focus fixed.

### Using a lesson in a later game

1. **Tomorrow’s last move** — A day after reviewing a missed mate, the board stops one move short with every arrow gone. Finish from memory, then tap the king to see its blocked exits. A hinted finish stays separate from unaided recall.
2. **Trace the cage** — On a fresh position, swipe across the pawns trapping the opposing king before playing the check. Only after the move do ice outlines connect matching blockers from yesterday’s game. At a corner, expect just two pawns.
3. **Let the king out** — Sometimes the familiar rook check fails. Play the defending side and escape it, learning when a pawn gap actually matters. Accept a legal block or capture too, even if the puzzle author expected a king move.
4. **Steal one square** — In an ungraded sandbox, slide one defending pawn forward before the rook lands. Try to give the king a single exit. Replay the check and watch the king walk through, unless another piece still guards that square.
5. **Call the escape** — Two real positions take turns on one board. Predict which rook check mates by tapping the square where the other king can run. Tap to alternate between the two checks. Skip pairs where interposition also saves the king.
6. **Borrow their reply** — After your attempted mate fails, the board hands you the opponent’s pieces. Find the saving reply yourself, then retry the attack with that defense in mind. If your check actually mates, accept it immediately, even off the recorded line.
7. **One quiet move** — Days later, slip an unseen mating position into ordinary mixed practice. No theme, timer or special prompt. Play one move to test whether the trapped king stands out unaided. Reject repeats even when only move counters differ.
8. **The missing promotion** — Replay a missed finish with the promotion chooser intact. Try each piece and watch the king’s legal exits change, including the possibility of stalemate. Count every immediate mate and leave a dismissed chooser unanswered.
9. **Hold the king** — After a later rated Blitz game, retry your first mate in one without hints. Then hold their king to revisit the original lesson. Release to see what you actually played. A replay solve never rewrites the game.
10. **Beat your best finish** — Start with a mate you found unaided. Tap its checker to challenge yourself on a fresh board where the same move leaves one exit. Find a different mate without help. If no verified pair exists, keep the original finish.

**First test** · Proposal 9 stands out because holding one piece lets the player compare the exits outlined in ice without remembering a line, and the original game supplies independent evidence. After learning Re8#, hold White’s king in a later game to revisit that lesson, then release to see whether you played …Rd1#. For validation, scan equal windows of reviewed rated Blitz games before and after the first graded mate lesson, including wins and draws. Report immediate mates played at each game’s first chance to mate in one, such as 2 of 6 before and 4 of 7 after. Accept any mate, exclude games spanning practice or with uncertain timing, and show “No opportunities” for an empty denominator. Medium effort involves replaying game records and wiring the board swap. Rare chances and varying difficulty make these descriptive counts weak evidence of a training effect.

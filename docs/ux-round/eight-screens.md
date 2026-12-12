# Ten passes across eight chess screens

Eight Astra workers each carried one area through ten rounds in parallel. Each numbered entry records a check or change that informed the next pass. The work used targeted fixtures and shared integration checks. These were continuous passes on each area, with no independent vote on every intermediate build.

## What to try

* **Play a move.** Press a piece, drag to a destination, or use Enter and the arrow keys. Turn on Draw and enter two squares to draw the line instead. Escape clears it. Legal moves and captures have separate markers.
* **Practise a miss.** Return to the reply you were looking at after a Daily retry. Use Home, End and the arrow keys to reach individual Blitz results, then try one again without changing your timed score.
* **Review a game.** Go straight from a game row to its largest drop. Compare the played move and alternative, then return to the same history page. Progress shows the sample size behind practice results.
* **Test Nemesis.** Inspect the two targets in a fork, then start a rematch. In a saved study, compare two lines or type your next question while analysis is running.

## How to read the notes

Ratings are individual designers’ judgments about screens they inspected. Different exercises, viewports and fixtures make a single average misleading. The later Play their side experiment is outside the scoring. The screen notes below reflect the state during each pass. Integration subsequently moved Analysis to its own download, made the knight arrows consistent, and added keyboard drawing checks on both board implementations.

## Board interaction

1. Blitz lacked Home and End and took modified arrows. Shared screen-order navigation passed 768 direction and edge cases across both orientations, plus Ctrl checks.
2. Direct focus could leave a second tab stop. Updated Stage on focus and verified a single stop after direct focus, Home, End, edge arrows and mouse selection in Chrome.
3. Holding Enter toggled selection. Suppressed repeats and keyboard activation during presses. Daily and Blitz passed repeat, Space, drag cancellation and Escape checks.
4. Stage rewrote labels and pressed state on all 64 buttons. Updated changed squares only and reserved pressed state for own pieces. Observed 9, 0 and 9 attribute changes on knight selection, re-grab and deselection.
5. The whole Stage blocked phone scrolling. Reserved touch gestures on own pieces. In 390px Chrome emulation, a piece drag held the page still and an empty-square swipe scrolled.
6. Dragging to the right edge widened the page from 390px to 413px. Clipped the piece layer horizontally. Measured 390px both during and after release.
7. Blitz hover obscured the capture ring. Highlighted the existing marker instead. Checked ring identity, all eight targets, and hover cleanup through capture, empty and illegal squares.
8. A flick without pointermove synthesized an unnecessary lift. Both boards now resolve the drop directly. A synthetic release after real mouse-down reached the correct result once on each board without creating a ghost.
9. A destination press gave no feedback and scrolling could clear selection. Highlighted the pending target and kept selection on scroll cancellation. Verified touch, scroll, eight retained targets and a successful retry.
10. Compared the final Daily and Blitz captures at 390px and 1440px. Kept the existing motion and lift timings. Isolated board-feel passed, including reduced motion and top-rank clearance. All six traces kept board position stable. TypeScript and diff checks passed.

Daily board at 390px and 1440px scored 9/10 for visual identity and 9/10 for interaction polish. Blitz board at the same sizes scored 9/10 and 9/10 respectively. The top-rank sprite still lightly overlaps the rook at phone size while leaving the ring and piece readable.

## Daily move review

1. A one-move line had no visible way forward after ←. Gave the starting position a clear heading and step controls. At 320px, tapping forward restored the stalemate.
2. Back to review reset a missed position to move one. Restored the entry step. Checked both the late bishop miss and the pawn reply after a failed retry and a hint at 390px.
3. Replay inherited grading feedback. Cleared spent verdicts and hints and kept the badge on the solution move. At 1440px the initial miss and correction had feedback, revisiting had none, and only one attempt was sent.
4. The phone move counter cost a separate row. Put it between 44px controls. Miss and reply fit the same row at 320, 360 and 390px, saving 27px.
5. At 768px the board was only 288px wide. Shared responsive columns between play and results brought it to 383px. Board bounds matched through completion at 390, 768 and 1683px.
6. The square prompt risked wrapping above the board. Shortened it and matched the loading metadata size. Marking f7 kept board top at 165px at both 320 and 390px.
7. A long opponent name left a clipped fragment at 320px. Prioritized progress and the explicitly requested game move. Checked the long-name fixture with the original move hidden and shown.
8. Knight wrapped off the 320 × 640 screen. Placed all four promotion choices together ahead of practice actions. Retried knight, then rook, with no second submission.
9. Start lacked a selected state. Shared the replay button renderer and added 44px minimum targets with a pressed underline. Checked Start and → on the desktop stalemate.
10. Inserting steps closed Move details and dropped focus. Keyed the panel and confirmed both persist. Tightened the trade tally to remove a 9px shift. At 390px all four exchange steps held y=642px. Three-line captions at 320px left the board fixed, though lower actions can require scrolling.

Viewed Daily review screens in Chromium with reduced motion. Visual identity and interaction polish respectively scored 9/10 and 9/10 for the 390px dark exchange, 9/10 and 8/10 for the 320px light solution, and 9/10 and 9/10 for the 1440px desktop replay.

The isolated web build and type check passed.

## Blitz

1. Start ended at y=655 on a 568px screen. Sized the example and heading to fit. At 320×568 Start ends at y=561, including with 60s selected.
2. The countdown relied on fine ticks. Joined them with a 2px baseline and checked the 60s light view, reduced-motion urgency at 1.5s, and timeout.
3. Landscape clipped the timer at 667×375. Removed the empty playing row and fitted the board to short views. Checked both back ranks and clock from 568×320 through 844×390.
4. Keyboard instructions were only in the board label. Exposed them on keyboard focus and restored focus after keyboard moves. Checked Tab, Enter, arrows, Escape and Next puzzle.
5. Replacing practice controls lost focus. Returned keyboard users to the active comparison or result. Verified Back, Show solution and correct retry with the timed score still zero.
6. The fork reply stranded keyboard users off-board. Added the existing next-step cue and moved focus into the exercise and back to Capture. Verified Nxe8 stayed hidden until played and the score stayed at one.
7. Strengthened comparison text, selection underline and missed-move arrow edges. Compared light and dark screenshots. Switching solutions kept Next puzzle at the same height at widths 320, 390 and 1280.
8. The review strip looked passive and took ten Tab stops. Labelled it, outlined selection and added arrow, Home and End navigation. Checked initial puzzle 2, selection changes and Tab into comparison on phone and desktop.
9. With ten misses the last retry started at y=1238. Promoted the selected retry and condensed other misses into two columns. Puzzle 10 retry now fits at 390×844 and practice keeps 0/10.
10. Play again dropped keyboard focus. Restored the saved duration control and checked keyboard replay, pointer continuation and touch replay. The one-miss retry held the board at y=224. Two-miss touch practice retained 8/10.

Observed phone and desktop setup, play, review and recap screens — visual identity 8.5/10, interaction polish 8.5/10.

Isolated web build, TypeScript, seven Blitz unit tests and focused Chrome checks passed. In one combined harness, Chrome did not dispatch the first click after a forced navigation between fixtures. The scenarios passed separately, including in-app replay.

## Analysis

1. A long opponent name hid the date. Put the date first and ellipsize the native picker. Verified the full option and the closed control at 390px.
2. The opening showed five actions. Hide disabled Back and defer Compare until the played move. Verified three opening actions at 360px and the return path.
3. Wraps moved the replay controls. Balanced caption space and increased notation size. Measured the same control position across four desktop turns.
4. Comparing outcomes required remembering a changing meter. Put the same estimates on both options and suppress the duplicate meter. Verified 37% and 90% in dark and light, with the meter restored in practice.
5. Keyboard comparison skipped its choices. Focus the selected option on keyboard entry and stabilize phone caption height. Verified Enter, Shift+Tab, selection and unchanged button position at 390px.
6. Later replies made the estimate ambiguous. Identify the original move when switching lines and highlight the active line. Confirmed h1=N appeared with the fork and disappeared in practice.
7. Two-move reviews lost their picker. Keep both choices and return focus to the new heading after selection. Checked both moves using the reviewed bishop fixture.
8. A neutral selection looked like a mistake. Distinguish the current step, enlarge phone targets and honor reduced motion. Checked a 24px target and zero transition time on the three-move scan.
9. Guess labels crowded the edges and Change lost focus. Adjusted padding, contrast and focus return. Checked 360px light, clock feedback and preserved first guess after a change.
10. A single streak result had duplicate replay controls. Put the invitation on its board. Checked keyboard opening, ply zero and all three board tools at 390px.

| Screen inspected | Visual identity /10 | Interaction polish /10 |
| --- | ---: | ---: |
| Moment and comparison, phone and desktop | 8.5 | 8.5 |
| Your guess, phone | 8 | 8 |
| Your streak, phone | 8 | 8 |

Isolated production build, TypeScript, 26 targeted tests and phone/desktop promotion and hint checks passed.

## Nemesis

1. The phone and desktop screenshots introduced a generic profile. Added the shared plan symbol and name. Verified Fork, the rematch symbol and unchanged review counts.
2. Both actions looked equal. Made Play Nemesis primary and kept practice underlined. Measured 44–48 px targets at 288, 328, 358 and 1120 px.
3. The diagram lacked the player's move. Added played notation or the side to move. Verified Black’s h1=N on move 14 without showing the better promotion.
4. Board scan order could bury a check in a fork. Ranked legal targets and checked that Nf6+ names the king on e8 and queen on d7.
5. The arrow alone left players to locate both targets. Outlined the named pieces and verified their flipped coordinates in dark phone and light desktop renders.
6. The caption left d7 alone on a line. Balanced wrapping and strengthened the defensive advice. Checked eight widths from 288 to 1120 px without overflow.
7. Recent games gave a generic note. Added move numbers and fork descriptions. Verified the example links to the recorded ply and revision.
8. The secondary board was tiny and the reveal read like an arrow description. Stacked narrow examples, measured a 256 px board and verified Enter reveals Qxd5 with a plain-language explanation.
9. The disclosure chevron clipped at the left edge. Inset the control, enlarged review links and respected reduced motion. Checked Space, zero transition duration and 44 px links.
10. Live refresh discarded a deliberate reveal. Restored matching answers and history summary focus. Simulated a count update and a different revision, which stayed hidden. Typecheck and 13 focused tests passed.

### Rendered profile scores

| Screen seen | Visual identity | Interaction polish |
| --- | --- | --- |
| Dark phone, fork, 358 px frame | 9/10 | 8/10 |
| Light desktop, fork, 1120 px frame | 9/10 | 8/10 |
| Light phone, missed capture, 328 px frame | 8/10 | 9/10 |

Very long opponent names still truncate. Checks used isolated profile renders and existing fixtures.

## Rematch and studies

1. White’s last move lost its underline when the Black cell was empty. Marked the actual latest half-move and removed phantom empty rows. Checked 120 list lengths and starting sides, then verified Nf3 in Chrome.
2. Short games left a large gap above review. Kept three full rows on phone and five on desktop during play, then collapsed unused rows at game end. Checked empty, three-ply and resigned states at 360 and 1280.
3. Duplicate thinking dots shifted the phone board down 28px. Kept the single breathing square and sized status text to its column. Confirmed identical turn and thinking positions at five widths from 320 to 1280.
4. The phone toolbar occupied a second row. Set a compact heading with 44px icon controls through 400px. Checked eight widths and saw the 360px study board end at 708px instead of 762px.
5. The board showed through opening dialogs. Removed opacity transitions, widened phone review content and respected reduced motion. Checked promotion opacity, four targets and Escape at 320–1280.
6. Resign became Confirm under a second tap. Kept Cancel at the same spot, separated confirmation and underlined review links. Verified keyboard cancellation, restored board input and 44px review target at 320.
7. Changing half-move counts moved the slider. Reserved label space and gave phones a full-width track. Checked Home, ArrowRight, End, accessible values and fixed track geometry at 360 and 1280.
8. Scrubbing rebuilt every board. Retained stages and skipped unchanged positions. Checked three stable board nodes, six highlighted squares and unchanged move text across keyboard seeks.
9. A late coaching reply could erase draft edits or be replaced by old history. Kept new text, surfaced pending analysis and prioritised fresh results. Delayed both responses in Chrome to verify.
10. The active continuation appeared below the original. Paired them visually, marked the current line and clarified note focus. Checked alignment, controls and overflow at eight widths, then inspected the light 360px comparison.

Visual identity and interaction polish respectively, based on inspected screens and local interaction checks

- Rematch play, dark phone 8.5/10 and 9/10
- Study comparison, light phone 8.5/10 and 9/10
- Study play and review, light desktop 8/10 and 8.5/10

Used an isolated web build and focused Chrome checks with local fixtures.

## Games and game review

1. Recent games sat several phone screens below the heading. Added a direct jump and verified focus on the list, followed by Tab to the first game.
2. The first percentage was clipped at ply zero and the result overlapped the trace. Moved percentages into the win chance line, using a bar for one moment. Checked 90% → 37% and the multi-move highlight.
3. Long opponents and promotion notation exceeded the copy column. Bounded the name and sized notation to its column. Verified no horizontal overflow at 320, 390, 1024 and 1280 px.
4. One long opening consumed 265 px and shifted the column alignment. Aligned the rows, retained opening context on phones and hid redundant pagination. Measured 50 px desktop rows and 74 px phone rows.
5. The annotated move only opened the full review. Made it an independent link to the largest drop. Tab and Enter opened and focused ply zero, with the full review still available on the game.
6. Returning from older games reset history. Carried the page offset and selected row through navigation. Verified both Game history and browser Back on the second page.
7. Long headers and empty takeaways buried the board. Condensed the report and omitted filler. Verified the full heading text, unchanged replay parameters and first board within the phone viewport.
8. Multiple positions lacked a reading order and short return route. Sorted by ply and linked the largest drop, adjacent moves and history. Checked all jumps and takeaway targets with reordered fixture moments.
9. Polling removed keyboard focus. Restored the selected control across refreshes and withheld the explicit reply before practice. Verified focus after polling, one pattern example and no reply in the practice preview.
10. Direct links needed a visible destination and long openings squeezed the result. Marked the focused heading, reserved result width and localized event times. Rechecked four widths, original ISO timestamps, pending and clean states.

Inspected the supplied 390 and 1280 px screens and fresh dark phone and light desktop renders. Games scored 8.5/10 for visual identity and 9/10 for interaction polish. Game review scored 8/10 and 8.5/10 respectively. Very long names and openings remain visually truncated.

TypeScript, isolated Vite build, targeted headless Chrome checks with reduced motion and scoped whitespace checks passed.

## Training progress

1. The large average lacked a numerator. Reduced its size and paired it with the actual sample. Verified 15 flags in 30 games at 320px.
2. The leading theme implied a unique pattern. Added the share of flagged moments, tie wording and a named practice link. Inspected Fork and a long tied theme at 390px and 320px.
3. Different count widths distorted the comparison. Aligned meter tracks and separated the practice action. Both tracks measured 189px at 360px with unequal digit counts. Checked all five fixture states.
4. Empty histories repeated empty sections. Removed the blank plot and duplicate action. Checked no reviews and older reviews outside the twelve weeks.
5. Filtering changed the apparent size of each weekly rate. Fixed the scale across themes and removed growth animation. Verified a 0.5 rate fills 25% of a 0–2 axis and missing weeks differ from zero.
6. Phone users needed hover to see sample sizes. Added aligned counts and date ticks. Inspected the chart at 320px and 1280px. Exact data stays in the weekly table.
7. Recent counts filled a bar even when split across kinds. Used the fraction of all flags and kept prior-only legacy rows. Verified 14 of 15, reviewed both tables at 320px and fixed a split heading.
8. A single unaided solve could show 100%. Show exact counts immediately and display practice rates from five attempts. Checked 1 of 1 without a meter and 60 of 80 at 75%.
9. Retry removed the focused button. Restored focus to the relevant selector and distinguished theme controls. Verified both retries with Enter, including retained filters and expanded details after a 500-game retry.
10. Checked the full page in navy and ice. Fixed the overwritten large-sample class, bounded table bars and limited announcements to the summary. Isolated build, type check, retry and comparison checks passed. Checked overflow at eight widths from 320px to 1280px, including a separate 127-game week at 320px.

On the inspected 390px navy screen, visual identity 8/10 and interaction polish 8/10. On the inspected 1280px ice screen, visual identity 8/10 and interaction polish 8/10. Long weekly counts on narrow screens use the expandable table.

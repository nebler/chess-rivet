# Matchbook

Open [index.html](index.html) offline. Select the queen on h5 and capture f7. The contrasting rings stay outside occupied squares while filled dots mark empty destinations. Try a wrong move and replay the solution. Under Analysis, open The moment and choose Take my turn.

The daily position gets the cover. The rook in the masthead reappears as a tower in a hand-built, hatched landscape. Cream stock, evergreen ink and orange corrections carry through the interior pages. The illustration moves below the controls on phones. A stable board, its turn indicator and local tools take precedence over prose.

## Existing app review

I traced the routing and state handling in `src/web` and compared it with the supplied desktop and phone captures in `chess-rivet-rematch` and `chess-study-*`. These are inspection findings. I did not sign into or modify the live application. The captures include long-name fixtures, sparse data and multiple terminal games. Account, parts of Games and the other analysis modes were primarily source reviews.

| Surface | Finding and recommendation |
| --- | --- |
| Entry, account and theme | The destination changes the submit action. Preserve that intent through local sign-in, explicit logout, invalid player, rejected token and retry. Keep the player name visible while clearing the secret. Pair the theme and account controls with accessible names and restore focus after changing accounts. |
| Games, import | Discovery, estimated review progress and batch updates can compete with results, patterns, turnaround examples and pagination. Keep the current page stable while rows fill. Make the first reviewed game actionable during import and keep old results through network failure. Distinguish no games from no reviewed lessons. |
| Timeline report | Long opponents can overwhelm the report heading on phones. Wrap names at text size and lead with the actual board, result, played move, better move and chance change. Distinguish review pending, no turning point, unavailable game and retry. Keep a return link to the original page. |
| Daily and practice | Lead-in replay, square identification, promotion, hints, defer and line replay share a small space. Keep the prompt and side visible. Expose escalating hints in place and reserve a stable result area for played versus best. Preserve arrow-key replay, daily completion, graded retry and the originating review. |
| Blitz | The phone timer above the board is useful. Keep seconds, side and score visible through answer, check, miss and timeout. Freeze the clock during validation and preserve the no-penalty retry. Recap should link misses directly to practice and analysis and retain seconds, target and best by round. |
| Rematch and profile | The long page puts learned behavior below the board and move log. Surface the pinned plan at side selection, then separate the current game from the evolving profile and standalone Nemesis history. Preserve random side, restore and reconcile states, promotion cancellation, explicit resignation confirmation, checkmate, draw, stalemate and review pending or ready. Return focus to the game after closing review. |
| Saved studies | Comparing a short branch with the original on a narrow phone makes move alignment hard. Keep a shared ply scrubber with explicit end markers. Distinguish a fresh branch from a copy with notes. Show which line owns coaching, analysis and private notes. Explain the permanent study choice and effect on future matches before applying a plan. |
| Analysis | Retain keyboard tabs, loss picker and deep links. Streak needs cause counts and sample size. Guess needs all six choices, change, scanning progress and an ungraded state. Moment needs move selection, estimated chance, recovery and played versus best replay. Separate free exploration, practice and Take my turn. Provide import and retry actions for no losses or stalled scans. |
| Progress | The long mobile stack hides the connection between practice and later games. Put the window and game type beside the chart, label motif and denominators, and show counts for small samples. Keep equal before and after windows, daily themes, the last loaded data and retry scoped to the failed selection. |
| Shared board | Keep tap, drag, cancellation, right-drag, circle, arrows, clear, sound, keyboard selection and Escape. Legal targets must remain distinct over dark squares, last move, checks and pieces. Test promotion, flipped navigation, accidental scrolling and touch cancellation on real devices. |

## Motion decisions

| Trigger | Purpose and implementation |
| --- | --- |
| Pointer press | Frequent confirmation. A 130 ms ease-out scale on controls acknowledges input. |
| Click move, reply or replay | Preserve spatial continuity. A 195 ms transform moves the actual piece with a fast departure and soft landing. Direct drag follows the pointer without a second landing animation. |

Keep the existing app’s reduced-motion intent. Skip flight for keyboard input and reduced motion. Reject looping illustration, tab entrances and ticking scale effects because they distract from tactical reading. Prioritize a physical touch check and filmstrip inspection of capture timing before release.

## Verification and scope

Chrome via Puppeteer on a local file tested document width on all 13 views at 360, 390, 820 and 1280 px. I inspected the desktop and phone Daily renders, including capture indicators. I exercised click and drag mate, keyboard e2 to e4, all three sample game replays, an accelerated Blitz timeout, a Black-side opponent reply and a reduced-motion Line B checkmate with zero active animations.

This is a design sample. The demo uses three positions, in-memory branches and notes, illustrative progress, a simulated import failure and a simple legal-move opponent. Server persistence, authentication, Stockfish, adaptive grading, full comparisons, detailed review and coaching remain production integrations. The demo uses straight annotation arrows. I did not test a screen reader, physical touch, promotion or every result dialog.

Embedded assets come from the project’s public chess pieces, Newsreader and Schibsted Grotesk in `design/a-chess-book/fonts`, and the installed chess.js package. Font and engine license notices are included in the HTML.

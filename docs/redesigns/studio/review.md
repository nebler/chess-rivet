# Studio · Chess Rivet

Open [Studio](index.html) and scrub from **The pin** to **Mate**. Return to **The bait**, choose **Try a defense** and take the knight on e5. Save the line, then open Nemesis → Studies. The hinge of the lesson is one decision. The original, its consequence and a playable alternative should always be within reach.

Aubergine frames the position like a dark theater. Apricot and rose keep the board warm. Coral ties the spoken emphasis to the played line. Mint marks possible destinations and the alternate path. The waveform illustrates narrative tension, with no numerical engine score implied. A production version should plot labeled win chances from the review and indicate gaps. The compact screen gives the full board and transport priority, with coaching below. That can push instructions below the fold. A timed round needs its clock above the board on phones.

## Current experience and proposed changes

I inspected the web route dispatcher, board, styles, feature source and supplied desktop and phone captures, including the study layouts, long opening, small sample and game endings. These are inspection findings. I did not sign into or exercise the live app.

| Surface | Observation and design response |
| --- | --- |
| Access and import | Local sign-in and the manual username and owner token form converge on the requested route. Keep its title visible during authentication, retain the username after a rejected token and name the current account beside the theme switch. Separate archive discovery, review count, empty archive and interruption. Keep retry beside the affected step. |
| Games and /timeline | Recent game rows acquire turning points asynchronously. Reserve that column so pagination and selection stay stable. Long opponent or opening strings can dominate the report. Lead with the position and result, wrap metadata below, and retain a way back for pending, failed and missing reviews. Connect the report’s move to a precise playback frame. |
| Daily and targeted puzzles | The threat-square question, playing a move and replaying the lead-in use the same squares for different tasks. Name the task at the turn indicator. Keep hints, promotion, submit pending, alternatives, played line, defer and finish in the same control area. Distinguish an uncertain submission from a wrong move on retry. |
| Blitz | Start, clock, miss, timeout and recap share a strong timer but the next action changes while the board stays put. Freeze the clock and last move together. Separate a failed check from a miss. Keep best score, skipped positions and untimed links available in recap. |
| /rematch and /nemesis | The plan and example sit far apart on mobile. Show the current plan beside the turn, with the evolving profile accessible separately. Preserve side choice, thinking, restored game, promotion and resign confirmation. Pair mate, resignation, draw or stalemate with its reason and indicate review readiness independently. Keep the last profile visible on reconnect. |
| Take my turn and saved studies | Comparison boards become small on phones. Pin the fork point and switch the displayed line without losing the original. Mark inherited annotations, retain draft notes on failure and distinguish analyzing a position from applying or clearing a future training plan. |
| Analysis | Keep the loss picker and keyboard tab navigation. Your streak needs an explicit partial scan count and recovery for failed games. Your guess should hide the evaluation until reveal and allow changing the guess. The moment needs replay, defense and engine response anchored to one ply. Preserve Back, stale game recovery, polling, no losses and no confirmed turning point. |
| Progress | Filters separate rated games and Nemesis, but rates, weekly counts and after-practice groups take several screens. State the two sample sizes beside the comparison, retain raw tables, and link a motif to practice. Show the minimum sample and keep the last valid selection after a failed reload. |
| Board | Preserve tap, captured drag, cancellation, roving arrow focus, Enter or Space, Escape, flip, sound and annotation tools. Distinguish empty targets from captures by shape. Keep right-drag marks separate from moves and leave the page scrollable outside the board. |

## Motion and verification

Scrubbing updates immediately. Only an adjacent move travels, using the existing 200 ms travel curve. Changing position replaces the moving piece, so a second input interrupts the first. The clock and drag track input directly. Reduced motion removes travel, entry and press transitions while preserving square highlights and notation. No continuous ambient animation competes with calculation.

I opened the standalone file in Chrome through Puppeteer, visually inspected 1280 and 360 px layouts, and checked horizontal overflow across primary pages, Import and Report at 360, 390, 900 and 1440 px. I exercised board clicks, the keyboard defense, slider keyboard input, playback, save and restore, Daily mate, Blitz start and a Black game start. I did not benchmark hardware, test physical touch, verify screen readers or run a full timed round.

This is a local interaction study. One sample game supplies the coaching and puzzle. Chess.js validates moves, promotion defaults to queen, Nemesis uses a short script and legal replies, and the last saved line lasts until reload. Import, analysis and progress use examples. Full authentication, engine grading, persistent coaching, annotation tools, theme switching and network recovery remain production concerns.

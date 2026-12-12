# Night Shift

The board is the most useful shared reference across this app. Keep it still as the question changes from “What do I play?” to “Why did I lose?” The owl gives the learned opponent a face. Its tilted head signals a pending reply. Mint marks legal landings, amber rings mark captures and a square fill identifies the selected piece. The first screen has f3 selected. Try d4.

## Current experience and recommendations

| Surface | Inspection and design decision |
| --- | --- |
| Access and navigation | The shell in `src/web/main.ts` supports local sign-in, a route-specific username and owner token form, and explicit account switching. Keep the requested destination through retries, explain where the token comes from and distinguish an expired session from a failed import. Preserve the existing theme choice in production. |
| Games, import and report | `/games` distinguishes discovery from review, supports manual refresh and pagination, then mixes recurring patterns with recent games. Give the first playable example priority as soon as it arrives. Retain the progress count during partial failure. In `/timeline` keep the opponent, result and position together. Long names consume much of the phone viewport in the supplied report. Wrap them in a bounded summary with the full name available. Keep Check again for pending insights and Try again for failed requests. |
| Daily | `/drills` and direct moment links combine threat, square and answer hints, move feedback and replay. Place the side to move right at the board edge. Keep progressive hints available without revealing the solution on a first miss. When empty, distinguish a completed set from games still under review. |
| Blitz | `/drills?mode=blitz` has a configurable deadline, score strip, alternative-move check, retry, miss, timeout and recap. Pin time above the mobile board during a round. Freeze it while checking, preserve points on failure and use separate labels for timeout and wrong move. Preserve answer arrows on recap. |
| Rematch and profile | `/rematch` handles side choice, restored matches, thinking, promotion, resignation, checkmate, draw, stalemate and review. A second board far down the page competes with the current one. Give the active board one turn label and a plan link to `/nemesis`. Show the latest weakness and evidence there. Retain a stale profile on refresh failure and offer retry. Confirm a resignation or game replacement. |
| Studies | `/rematch?study=…&line=…` separates the live branch, synchronised comparison scrubber, coach notes, inheritance and future training choice. On mobile keep the line switcher near the board. Label the original and branch at the same ply, show which notes were copied and make it explicit when a plan applies to future games. Preserve drafts through a failed coach request. |
| Analysis | `/analysis` selects a recent loss and supports deep links. Your streak needs a route from a repeated pattern to a single example. Your guess should lock the player's choice before revealing the swing. The moment needs replay and a concrete alternative. Keep the loss and ply on tab changes where valid, preserve arrow and Home/End tab navigation and link the no-loss state to Games. Keep the board visible while scanning. |
| Progress | `/progress` separates rated time classes and Nemesis, adjacent reviewed groups, motifs and practice comparisons. Put the sample sizes beside each change and suppress a verdict for insufficient reviews. Keep the practice link beside the pattern and avoid implying practice caused the difference. |

## Input and motion

The current Board.ts already handles pointer capture, drag threshold, cancellation, keyboard activation, highlights and badges. boardTools.ts adds right-drag and touch drawing, clearing, Escape and optional sound. Preserve those affordances and use a roving focus stop in production. Daily already checks reduced motion before moving the viewport. For Night Shift the piece travels for 165 ms, the legal dots appear over 150 ms and the owl reacts once during calculation. Transform and opacity carry those effects. Reduced motion removes them. The deadline and numerical feedback remain available.

## Evidence and limits

Inspected the web source, route dispatch, product description and existing desktop and mobile captures in the rematch and chess-study sets as a contact sheet. This was an inspection of the current application, without a live account or server session.

Opened this standalone file in local Chrome via Puppeteer. Visually checked the opening at 1280 and 390. Checked all prototype pages for document overflow at 360, 390, 800, 1280 and 1600 with reduced motion. Exercised Nxd4 and the opponent reply, move history, saving a position and entering a note, Daily mate, Blitz timeout and the sample account form.

The prototype embeds the project pieces, Figtree and chess.js. Legal movement is real. It uses a simple local opponent, sample games, scripted coaching, in-memory branches and simulated account and import actions. No credentials or network are needed. The three analysis views illustrate the sequence with one opening. Full engine judging, persistent history, paired replay, additional themes, server failures and reconnects are outside the demo. Touch hardware, screen readers and every terminal chess position were not tested.

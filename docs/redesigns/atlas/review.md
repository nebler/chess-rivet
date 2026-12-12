# Atlas · Follow a recurring mistake

A player who missed a fork yesterday should be able to find it again without remembering the opponent or move number. The four island stops give patterns stable locations. A blue bird marks the current trail, and the same pattern name travels into a report, puzzle and study. The map stays out of focused play. On phones, picking a stop opens the puzzle directly.

## Current experience

I inspected the route dispatcher, screen implementations, shared board, tools, themes and motion in `src/web`. I compared desktop captures in `/tmp/chess-rivet-rematch` and the temporary chess-study captures, including selected 360/390 px views. The captures show fixtures in dark mode. Source informed states without captures, including sign-in. I did not run the live app.

| Surface | What to keep and what to change |
| --- | --- |
| Entry and account | Local sign-in, session restoration and explicit Change account spare repeat entry. On /games the credential submit also starts import. Separate account confirmation from import so the scope is visible. Keep inline validation and return focus after connection. |
| /games | Discovery, review totals, ETA and late-loading turning points let the list become useful early. Preserve pagination, refresh and selected rows. Give a first-time visitor a single import action. During partial review, link finished patterns without moving rows as the remaining results arrive. |
| /timeline | The win-chance drop and board before a mistake provide evidence. A long opponent name dominates the narrow fixture. Put the move and recurring theme first, wrap names in secondary text and keep practice next to each position. Keep a return path for missing reports. |
| /drills | Daily and targeted practice combine own and unfamiliar positions. Preserve lead-in, staged Threat/Square/Answer hints, saved hint use, promotion, grading and replay of alternative lines. On narrow screens the explanation can push the board down. Keep the prompt short, then reveal evidence after the move. Link exhausted sets back to trails. |
| /drills?mode=blitz | Keep configurable seconds, best result, source mix, stopped clock during checks, retry without loss, separate miss and timeout states and practice links from recap. The desktop timer consumes considerable space. Pair remaining time with puzzle number and put both above the phone board. |
| /rematch and /nemesis | Side selection, restored turns, move list, optimistic replies, promotion, resignation and distinct checkmate, draw and stalemate outcomes deserve the board as their anchor. The profile sits below a full match and recent studies. Expose a profile link before play and connect the learned weakness and its changing evidence to a trail. Retain the match while reconnecting. |
| /rematch?study=…&line=… | Take my turn, original vs branches, synchronized scrubber, notes, inherited coaching and selecting or clearing a future plan form one workflow. The comparison and coach are far down a phone screen. Put line switching and the active plan beside the board. Preserve recent studies after invalid links and keep unsent notes through failures. |
| /analysis | Keep the loss picker and keyboard tabs. Your streak needs per-game retry during partial scans. Your guess should withhold the verdict until commitment and allow changes. The moment needs replay, move selection, recovery and try-a-move beside the position. Retain explicit loading and retry states. Turn the no-loss message into a direct Games link. |
| /progress | Retain separate rated time classes and Nemesis practice, adjacent game windows, trend, clean attempts and before/after theme counts. The tall phone report buries the practice action. Lead with the selected pattern, sample size and a practice link. Preserve small-sample and noncausal caveats. |
| Shared controls | Preserve pointer capture, drag cancellation, tap pairs, arrow-key focus, Escape, right-drag marks, Draw/Clear/Sound, flipped coordinates and replay shortcuts outside board focus. Existing dark dots and capture rings compete with dark pieces. Atlas uses blue dots with white edges, orange capture rings, amber selection and spoken destination labels. Keep theme switching available in production. |

## Motion and checks

The bird lands when a trail changes. A move travels for 200 ms using the shared board curve. Selection, timer updates and keyboard navigation remain immediate. Reduced motion removes travel, landing and press scale. Hover styling requires a fine pointer. These checks cover behavior, not physical-device frame timing.

I opened the standalone file with puppeteer-core and local Chrome. I inspected the landing screen at 1320 and 390 px and checked 19 views for horizontal overflow at 320, 360, 390, 820, 821 and 1320 px. I exercised click, drag, emulated touch, keyboard solving under reduced motion, all four answer positions, forced timeout, a local opponent reply and independent study histories. No live credentials, imports or writes were used.

This is a concept with sample data. The embedded chess.js library handles legal moves. Answers follow one scripted line per puzzle, promotion defaults to queen and the local rival chooses captures or random legal replies. Sign-in, import, profile learning, coaching, analysis and progress are illustrative. Branches and notes last until reload. The prototype omits production replay, sound, annotations, full filters, theme switching and server recovery. It uses the project’s Figtree font and piece artwork.

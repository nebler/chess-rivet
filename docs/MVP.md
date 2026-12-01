# Chess Rivet MVP (v2: "your nemesis learns you")

Revised 2026-12-01. Launch by the evening of **December 9, 2026**. The previous scope (public endgame challenge as the
launch) is kept in `archive/MVP-v1-challenge.md`; most of its acceptance criteria still apply to the shared base and
are referenced below. Chess rules come from `chess/01–04` ("Implementable rules").

> **Build 1 scope override (author, 2026-12-01; see `docs/BUILD-1.md`):**
> - **Self-hosted Rivet** (local embedded engine / `registry.startAndWait()`), no Rivet Cloud for now.
> - **Chess.com only** (monthly archive polling every 5 minutes); Lichess import is deferred.
> - **No notifications / Telegram outbox** for now; actor timeline rows (`poll`, `reviewCommitted`, `nemesisCommit`) stay.
> - **grove in `nemesis[playerId]`** stays as a hard requirement (linked via `grove-store` + `grove-format-napi`, working end-to-end).

## The journey (and the demo)
You play a rated game. **Nothing happens during the game** (no engine help while a game is running; fair play).
When the game ends, your phone buzzes within a minute or two:

> "2 moments from your game vs X · Your nemesis (gen 7) learned: you missed a knight fork again."

You tap it, train the moment as a Drill (name their threat, then defend), and see that your nemesis's knowledge of you
is a **grove repository**: every analysed game is a commit, `git log` shows how it learned you, `git diff` shows what
one game changed. Playing against the nemesis is the next launch (Rematch); at launch the nemesis is a **profile**
that learns.

What it shows:
- **Useful**: post-game review while you still remember the game, a drill for the mistake that matters, a running
  picture of your weaknesses.
- **Rivet**: a chain of actors that wake on their own (watcher timer → review → nemesis update → notification
  exactly once), each with its own SQLite, asleep in between.
- **grove** (hard requirement): the nemesis profile is a versioned, cloneable repo inside the nemesis actor's SQLite.
- **Engineering**: hand-written rules, exactly-once counting and notification, crash tests, timings published.

## Must-have scope and acceptance

**1. Game watcher (Lichess first, Chess.com kept).**
- Lichess: poll `GET /api/games/user/{username}?since=<last>` for finished games (verify the exact endpoint, params
  and rate guidance at lichess.org/api). Poll every 30 s while the player has a game in progress or finished one in
  the last hour, otherwise every 5 min. Use Lichess for the live demo: finished games appear immediately.
- Chess.com: the existing monthly-archive import on a 5-minute timer (archive can lag; daily use, not the live clip).
- Acceptance: on the launch host, for 5 real Lichess games, the review is committed within **2 minutes** of game end
  (p95 reported with raw samples). Duplicate polls never create a second review (same as v1 criteria).

**2. Review → moments (mistake bank).** Same as v1: pinned engine profile, `missed-threat` and `thrown-win` per
`chess/01` and `chess/02`, at most two trainable moments per game, a clean game shows "reviewed, 0 moments".

**3. Nemesis profile in grove.**
- One `nemesis[playerId]` actor with a grove `Repository` in its own SQLite (grove's `packages/store` API:
  `init`, `commit({ expect, message, changes })`, `log`, `diff`, `read`).
- Files: `weaknesses.json` (counts and recent examples per pattern: missed threat by motif, thrown win by ending
  type), `openings.json` (your lines as White/Black and results), `style.json` (the settings a future bot will use:
  which patterns to steer towards, aggression), `README.md` (a human summary regenerated each commit).
- After each review commits, the bank sends the moment summaries to the nemesis; the nemesis commits **once per
  game** (commit message names the game and what changed; idempotent by game ID + profile version).
- Read-only `git clone` of the player's nemesis repo via grove's smart-HTTP, owner token required.
- Acceptance: replaying the same game's update twice produces one commit; `git clone` + `git log` shows one commit
  per reviewed game; `git diff` of the latest commit matches the notification text.

**4. Notification, exactly once.** Telegram bot message (fastest to build; web push/email later).
- The outbox row is keyed by (game ID, profile version); delivery uses effect-contracts-style receipts: before a
  retry, check whether the message was already sent (Telegram returns a message ID; store it).
- Acceptance: kill the process after Telegram accepted the message but before the receipt is stored → on recovery,
  no second message (or, if the provider can't confirm, the gap is documented honestly in the README).

**5. Drill.** Same as v1: name the threatened square, then a legal defence judged by Stockfish; thrown-win drills keep
the win; spaced 1/3/7/14 days; an attempt counts exactly once (v1 acceptance criteria apply unchanged).

**6. Actor timeline view.** A small panel showing, for the latest game: watcher woke (time), review committed
(time), nemesis commit (hash), notification sent (time, receipt). This is both a debugging tool and the clip's
Rivet beat. Times come from stored rows, not from the UI.

## Should-have (only if must-haves pass by Dec 7)
- Progress report (baseline 30 games vs the next batch) from v1.
- Public read-only page of the nemesis profile ("what my nemesis knows about me").

## Out of launch
Rematch (playing the nemesis), evolving nemesis forks, public challenge (becomes the second post), Sealed Reply, Maia,
unseen variants, multi-user onboarding beyond the owner (plus the girlfriend's account if trivial).

## December 2–9
| Day | Write by hand | Reuse / generate |
|---|---|---|
| Wed 2 | Game identity rules; Lichess finished-game detection | RivetKit skeleton on pinned 3.1.2-rc.9; smoke test: scheduled wake on the launch host; bring over Chess.com import, Engine, Review |
| Thu 3 | threat.ts + classify.ts with chess/01–02 fixtures | Review pipeline into the bank actor with resumable slices |
| Fri 4 | Nemesis update rule (moments → weaknesses/openings/style files) | grove store inside `nemesis[playerId]`; build grove's native addon on the host |
| Sat 5 | Outbox + receipt logic (exactly-once notification) | Telegram bot wiring; actor timeline panel |
| Sun 6 | attempt.ts (exactly-once drill counting), schedule.ts | Drill UI from chess-coach |
| Mon 7 | Crash tests (rivet-faults): kill mid-review, after send before receipt, double poll | End-to-end runs on real Lichess games; decide should-haves |
| Tue 8 | Write-up: actor chain, receipts, grove commits | Record the clip on a real game; README, benchmark samples |
| Wed 9 | Fix regressions | Final smoke test; launch |

## The clip (15 s)
- **0–4s** The last moves of a real Lichess game; checkmate or resignation. Caption: "No engine during the game."
- **4–7s** Phone buzzes: "2 moments · Nemesis gen 7 learned: you miss knight forks."
- **7–11s** Timeline panel: watcher woke 12:01:03 → review 12:01:41 → nemesis commit `a3f9c1e` 12:01:44 →
  sent once 12:01:45. Caption: "Each step is a Rivet actor that was asleep."
- **11–15s** Terminal: `git clone …/nemesis.git && git log --oneline` → one commit per game; `git diff HEAD~1`
  shows `knight_fork_missed: 2 → 3`.

**Post:** "I built a chess nemesis that studies every game I play. When a game ends it wakes up, finds my mistakes,
turns them into drills, and commits what it learned about me to a git repo. Here's gen 7."

## Metrics at launch (honest)
Game-end → notification p50/p95 with raw samples and host; number of games processed; duplicate commits/notifications
observed in crash tests (target 0); drill attempts and solves; nemesis commits. No claims about rating improvement yet.

## Risks and fallbacks
1. **Lichess endpoint/rate limits** → poll less often; demo still works with a 1–2 min delay.
2. **grove native addon on the host** → run grove's store in a small separate process on its tested pin, called by
   the nemesis actor; or record the clip locally and say so.
3. **Telegram delivery can't be confirmed after a crash** → store the message ID immediately after send; document the
   remaining window honestly.
4. **Review too slow** → lower the pinned node budget after re-checking chess fixtures; analyse only the player's
   moves first.
5. **Noisy nemesis learning** (e.g. one fork counted as a pattern) → require a pattern seen in ≥2 games before
   `style.json` changes; the commit says "observed once" otherwise.

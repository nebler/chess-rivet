# Review calibration for 1000 rapid

The review uses the engine to find positions worth revisiting. The report can still teach from the clock, the result, or the endgame when none of the positions make a good puzzle.

## Scan and confirmation

The 15,000-node scan evaluates every nonterminal position. It sends standalone FENs to the shared engine cache and checks for repetition and other terminal positions with the actual game history. The shortlist keeps up to six ordinary candidates by scan drop, with priority for concrete motifs and short mates. Positions that might have thrown a won endgame are also checked. Equal scores sort by ply. Confirmation works through the shortlist in that order and stops when the game has two verified lessons.

Confirmation compares an unrestricted search and a search forced to start with the actual move. Both searches retain game history. The recent-game budgets are 300,000 nodes and 600,000 for a recheck. The older-game budgets are 50,000 and 100,000. See `src/review/index.ts` for the runner interface.

The ordinary threshold remains a 12-point win-chance drop. A concrete attack can qualify at eight points. When the best position is already at 90%, a concrete attack can also qualify at a drop of 180 centipawns. This catches a fork the player missed while still ahead. A confirmed mate in one to three moves qualifies if the played move gives up the short mate. The replay has to reach checkmate for the short-mate tag. Near a threshold, a second search checks the decision. Each game can recheck at most two positions.

Each game keeps up to two moments. The first thrown endgame win and positions with drill evidence take priority, then the biggest drop. An unexplained motif never earns a drill. The defensive lesson can cite a later capture when the punishment keeps a material gain and the better line avoids it. Generic drops still get a sentence comparing the played move and the better move.

## Game insights

The review compares consecutive clock readings from the same player and subtracts the increment when estimating time spent. It reports decisions made with little time left and decisions made in three seconds or less while time remained. Opening losses need a three-point deficit established by move twelve and no recovery to within one point. The review also checks playable positions lost by flag or resignation, a lost winning advantage, stalemate, and endgame conversion.

## Run the acceptance sample

Save the Chess.com archive response as a JSON fixture with an `account` string and a `games` array of standard chess games with PGNs. Use the same fixture for each run. Keep the fixture and the optional evaluation cache outside the checkout. The command prints moment counts, annotation coverage, insight coverage, and the explanations it generated.

```sh
pnpm exec tsx test/review/acceptance.ts /path/to/fixture.json /path/to/eval-cache.jsonl
```

Pass a scan node count as the third argument to compare scan budgets. Add `backfill` as the fourth argument to use the older-game confirmation budget. An existing evaluation cache saves engine calls, so use a fresh path for a timing run.

## Owner sample

The December 2, 2026 run used the same 31 Chess.com games for both profiles. Both runs started with an empty evaluation cache, used two concurrent reviews, and shared the machine with other development work. Motif counts include moments with multiple tags.

| Measure | Recent | Backfill |
| --- | ---: | ---: |
| Wall time per game | 10.67 s | 4.38 s |
| Missed tactics | 20 | 18 |
| Missed threats | 3 | 4 |
| Blunders | 16 | 17 |
| Thrown wins | 1 | 1 |
| Moments with a motif and explanation | 38 of 40 (95%) | 37 of 40 (92.5%) |
| Games with an insight | 31 of 31 | 31 of 31 |
| Insights per game | 1.13 | 1.13 |

Both profiles found the missed knight fork after `6...Nc6`. The recent profile exceeded the roughly eight-second target on this run.

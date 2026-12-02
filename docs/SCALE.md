# Whole-profile review measurements

The public Chess.com account `nonschi` returned 1,050 standard games across 29 monthly archives on December 2, 2026. Runs used an Apple M4 Pro with 24 GiB RAM, Node 24.22.0, Stockfish 19, and RivetKit 3.1.2-rc.9.

## Import and review

The benchmark uses a fresh Rivet data directory and free loopback ports for each run. It counts every UCI `go` command, samples the total RSS of the server and its descendants, and measures SQLite with `page_count × page_size`. All times start when the benchmark submits the poll. Parallel runs and concurrent tests affected throughput on this host.

| Metric | Build 3 baseline `9ec97a3` | Scale replay before the final recheck cap |
| --- | ---: | ---: |
| Games in replay | 20 | 50 |
| First lesson observed | 35.1 s | 48.4 s |
| Time to seven completed reviews | 544.7 s | 247.4 s |
| Wall time per completion through seven | 77.8 s | 35.3 s |
| UCI searches through that milestone | 559 | 548 |
| Peak process-tree RSS through that milestone | 740 MiB | 1,715 MiB |
| Failed reviews at that milestone | 0 | 0 |

Counts at a milestone include work already started on later games. The baseline had 426 scans at 100k nodes, 103 confirmation searches at 300k, and 30 rechecks at 1.2M. The new runner issued 402 scans at 15k, 19 searches at 100k, 97 at 300k, and 30 at 1.2M. The corresponding requested search work dropped from 109.5M to 73.0M nodes. Actual searched nodes vary and can fall below the requested budgets.

The baseline was stopped with seven completed reviews. At shutdown, the bank held 620 evaluation rows in 720,896 bytes. Grove held 63 compressed objects in 200,704 bytes of SQLite, and Git cloned the seven commits in a 22,309-byte pack.

The replay was stopped after 14 reviews in 548.0 seconds, with zero failed reviews. The bank held 1,080 evaluation rows in 1,093,632 bytes. Grove held 148 compressed objects in 270,336 bytes of SQLite, and Git cloned the 14 commits in 71,506 bytes of pack data and indexes.

An initial live run imported all 1,050 games with zero failed reviews in the observed interval. It wrote one lesson after 80.5 seconds and reached 1,599 MiB peak process-tree RSS. That run used the first 15k scan with serial confirmations, before the shortlist, two-game scheduling, and slice deadline fixes.

## Final live import

The final run used the confirmation limits in `11dd150`. It found 1,050 games in 19.8 seconds and published its first review by 56.9 seconds. The bank occupied 4,136,960 bytes at the import milestone, including 90 evaluation rows from the first reviews.

| Completed reviews | Wall time | UCI searches | Bank SQLite | Grove SQLite |
| --- | ---: | ---: | ---: | ---: |
| 7 | 159.5 s | 470 | n/a | n/a |
| 50 | 704.6 s | 3,182 | 6,111,232 bytes | 643,072 bytes |
| 100 | 930.0 s | 6,589 | 8,232,960 bytes | 1,355,776 bytes |
| 200 | 1,281.8 s | 12,798 | n/a | n/a |
| 205 | 1,295.4 s | 13,164 | 12,439,552 bytes | 3,051,520 bytes |

The first 50 took 14.1 seconds per game and used the higher confirmation budgets. Games 51 through 205 averaged 3.81 seconds and about 64 UCI searches per game, within the eight-second target for historical reviews.

Peak sampled process-tree RSS was 1,803,312 KiB (1.72 GiB) at 50, 100, and 205 reviews. The Rivet engine's own sampled peak reached 135 MiB at 205. The bank held 14,564 evaluation rows at that point. All 1,050 games were present, 205 reviews had completed, and zero had failed before SIGTERM. The review queue still held 845 games.

## Graceful restart

The server stopped on SIGTERM at 205 completed reviews and reopened the same storage on free ports. There was no manual poll or review request. The server published its first new lesson after 1.21 seconds and reached 252 completed reviews after 120.02 seconds, with all 1,050 games still present and zero failed reviews.

Bank SQLite was 14,331,904 bytes and Grove SQLite was 3,878,912 bytes. The Git clone began after the status sample and included 253 commits and 253 unique game IDs. Its history included the pre-restart tip. Peak sampled process-tree RSS on the resumed run was 1,993,296 KiB (1.90 GiB). Both production servers exited with status 143 and left zero surviving engine processes.

## Projections

At 3.81 seconds per older game after the first 50, the projected total is 75 minutes for 1,050 games and 10 hours 44 minutes for 10,000. The estimate uses the observed first 50 and the measured rate through game 205. Review time varies with the number of plies, candidate searches, and available CPU.

The bank used 4.14 MB after importing 1,050 games. Its SQLite file added about 40.5 kB per completed review through game 205, including evaluation, insight, and moment storage. At the same rates, bank SQLite reaches about 47 MB for 1,050 fully reviewed games and 444 MB for 10,000. The separate Grove publication test measured 166 MB of Grove SQLite at 10,000 commits.

## What makes the import bounded

The importer fetches and commits the two newest months first. It then pulls up to five missing historical months per scheduled poll. SQLite keeps month validators, backoff deadlines, and the next alarm across restarts. A single request stream spaces production requests by at least 350 ms. On HTTP 429 the importer pauses the stream and honors `Retry-After`. [Chess.com PubAPI guidance](https://support.chess.com/en/articles/9650547-what-is-the-pubapi-and-how-do-i-use-it)

The judge has a dedicated worker. Review uses up to four one-thread Stockfish workers, sized from available CPU parallelism, with bounded queues and at most two leased games per player. The review service's 8,192-entry evaluation cache reuses cold standalone FEN searches across games. It keeps rule-50 clocks, castling rights, and en passant in the key. It includes the effective engine profile and node limit. Confirmation uses the game’s move history.

The newest 50 Chess.com games use 300k-node confirmation and up to two 600k-node rechecks per game. Older games use 50k and 100k. Both tiers scan at 15k. Newer games get the first available review slots. Insight publication takes place with the moment commit, so a review with zero moments can appear while its Grove commit is pending.

`POST /api/players/:id/import` schedules a first poll and returns immediately. `GET /api/players/:id/import-progress` reports games found, reviewed, and failed. It reports an ETA once archive discovery finishes and there are at least two recent review commit timestamps.

## Review queue and evaluation reads

The Build 3 queue reproducer measured the mean of 30 in-memory SQLite
iterations on an Apple M4 Pro with Node 24.22.1. Each iteration claimed the
next job for one profile, reset the claim to queued, and looked up the next
due time. Both runs used the same fixture and two scan slots.

| Queued reviews | Before (`5398d71`) | Indexed queue |
| --- | ---: | ---: |
| 1,000 | 2.73 ms | 0.43 ms |
| 10,000 | 35.01 ms | 0.38 ms |

The claim index orders active revisions by profile, phase, and game date.
The due-time index orders them by the later of the lease and retry deadlines.
The scheduler checks scan slots separately. SQLite updates the claim index's
game date when an import changes the active PGN revision.

A scan reads only the stored evaluations in its current ply window, up to 25
positions per slice. Confirmation reads the ordered scan once per attempt and
loads cached confirmation probes by key. The runner caps the conversion
shortlist at six candidates per game in addition to the ordinary shortlist.

## Grove history

Keep one commit per game for live reviews and backfill. Each review keeps its published hash, so Rematch can pin that exact generation. New receipts use two levels of hash prefixes. Grove retains lifetime counts and recent examples in the profile files. Its durable per-game ledger owns game membership. Legacy flat receipts remain readable during recovery.

The storage benchmark applies one synthetic moment per game to the public archive PGNs using local SQLite and Grove. The flat case retains the old receipt directory and historical membership arrays. The sharded case uses the compact production profile.

| Games and layout | SQLite bytes | Compressed Grove objects | `weaknesses.json` |
| --- | ---: | ---: | ---: |
| 1,050, flat | 54,464,512 | 50,046,250 bytes | 90,247 bytes |
| 1,050, sharded | 11,964,416 | 8,527,167 bytes | 17,949 bytes |
| 2,500, sharded | 36,954,112 | 26,226,518 bytes | 18,129 bytes |
| 5,000, sharded | 80,080,896 | 58,031,692 bytes | 18,075 bytes |
| 10,000, sharded | 166,412,288 | 125,590,988 bytes | 18,264 bytes |

The 10,000-commit run reused the public PGNs with distinct game IDs after the first 1,050. It took 433.2 seconds to publish 100,029 Grove objects and read the tip. This measures SQLite and Grove publication cost without review searches or Git pack transfer. Opening variety can increase the profile size beyond the sample.

## Reproduce the measurements

Run from the checkout with Node 24 and Stockfish 19. The live and replay commands start and stop production servers. The script prints the measured wall time, search counts, peak RSS, Git pack size, and surviving child PIDs as JSON lines.

```sh
node scripts/bench/scale.mjs snapshot /tmp/nonschi.json
SCALE_SQLITE=1 node scripts/bench/scale.mjs replay /tmp/nonschi.json 50
SCALE_SQLITE=1 SCALE_KEEP_STORAGE=1 SCALE_STOP_AFTER=200 node scripts/bench/scale.mjs live 1050
SCALE_SQLITE=1 SCALE_KEEP_STORAGE=1 node scripts/bench/scale.mjs resume /path/from/live-start-output/storage 1050
node --import tsx scripts/bench/grove.mjs /tmp/nonschi.json 1050 flat
node --import tsx scripts/bench/grove.mjs /tmp/nonschi.json 10000 sharded
```

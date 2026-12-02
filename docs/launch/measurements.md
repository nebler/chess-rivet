# Review and publication timing

Five controlled archive replays on December 1, 2026. Host Apple M4 Pro, arm64, macOS 26.6.1 (25G76). Node 24.22.0, pnpm 11.1.3, RivetKit and rivet-engine 3.1.2-rc.9, Stockfish 19, and Grove revision `464463cc822d50438ff92c5b9b406e5a1d95133e`. Project HEAD was `ee57acbbeb88ec440c9dd91b277f6e4716debcc0` with working-tree changes for launch views and parallel drill work during measurement.

Fresh temporary SQLite storage and server processes for each run. Each run warmed the worker by reviewing one seed game. The target was Chess.com game `188158699936`, with 18 evaluation steps and one detected moment in each run. The profile used one thread, 64 MiB hash, hash reset per evaluation, embedded `nn-1a298aa575a0.nnue`, and 100,000 nodes per evaluation. Poll interval was 8 seconds and review slice size was 12. [Recording procedure](recording-runbook.md)

| Metric | Median (n = 5) | Range |
| --- | ---: | ---: |
| Archive visible → first month request (ms) | 1,427 | 745–2,112 |
| Archive visible → review committed (ms) | 8,095 | 6,979–8,735 |
| Archive visible → nemesis recorded (ms) | 8,176 | 7,007–8,775 |
| Import → review committed (ms) | 6,295 | 6,233–7,307 |
| Review committed → nemesis recorded (ms) | 31 | 26–81 |
| Server sampled peak RSS (MiB) | 207.2 | 187.2–217.3 |
| Rivet engine sampled peak RSS (MiB) | 64.6 | 62.9–66.2 |
| Stockfish sampled peak RSS (MiB) | 310.3 | 308.0–312.2 |

The replay makes the target archive-visible at a known instant. The first monthly request is the observed poll boundary. The import time and the review commit come from bank SQLite. The publication timestamp marks when the bank durably records the Grove receipt, so the Grove write occurs at or before that timestamp. Import-to-review includes scheduler wait and review work. RSS is the highest process sample observed at roughly 500 ms intervals, including the seed and target. Every run exited 143 on SIGTERM with zero observed surviving sampled processes.

The games were already archived at the time of download. These samples measure local scheduling and processing, with external publication lag and live network latency outside the interval. The benchmark worker was warm at target release. Initial cold startup was outside the timed interval.

Regenerate the samples with `node scripts/measure-launch.mjs 5`. Raw timestamps are Unix milliseconds.

```jsonl
{"host":"darwin 25.6.0 arm64 Apple M4 Pro","node":"v24.22.0","git":"ee57acbbeb88ec440c9dd91b277f6e4716debcc0","interval":8000,"sliceSize":12,"mode":"controlled archive replay","observedOnChessComAt":1796157885358}
{"run":1,"archiveVisibleAt":1796157903569,"archiveRequestAt":1796157905368,"importedAt":1796157905369,"reviewAt":1796157911664,"nemesisRecordedAt":1796157911745,"hash":"0fa08ffd3379f3add34680fe09be36ace90091e1","steps":18,"moments":1,"reviewMsFromImport":6295,"rssPeakKiB":{"node":191728,"esbuild":18928,"rivet-engine":64416,"stockfish":319728}}
{"run":1,"shutdown":[143,null],"survivingProcesses":[]}
{"run":2,"archiveVisibleAt":1796157933235,"archiveRequestAt":1796157934662,"importedAt":1796157934663,"reviewAt":1796157941970,"nemesisRecordedAt":1796157942010,"hash":"ad1e55c3d7b25c16bfebf1c5851a08b90b77d8d1","steps":18,"moments":1,"reviewMsFromImport":7307,"rssPeakKiB":{"node":200832,"esbuild":15824,"rivet-engine":66192,"stockfish":315376}}
{"run":2,"shutdown":[143,null],"survivingProcesses":[]}
{"run":3,"archiveVisibleAt":1796157963525,"archiveRequestAt":1796157964462,"importedAt":1796157964463,"reviewAt":1796157971380,"nemesisRecordedAt":1796157971406,"hash":"12b37b9fffaa72b0db31dffd5165a74de7e114d6","steps":18,"moments":1,"reviewMsFromImport":6917,"rssPeakKiB":{"node":212144,"rivet-engine":64944,"stockfish":317744}}
{"run":3,"shutdown":[143,null],"survivingProcesses":[]}
{"run":4,"archiveVisibleAt":1796157990492,"archiveRequestAt":1796157992604,"importedAt":1796157992605,"reviewAt":1796157998892,"nemesisRecordedAt":1796157998923,"hash":"691e7189ee3de836e7fb3936d6b4ae731752a265","steps":18,"moments":1,"reviewMsFromImport":6287,"rssPeakKiB":{"node":222560,"rivet-engine":66944,"stockfish":316160}}
{"run":4,"shutdown":[143,null],"survivingProcesses":[]}
{"run":5,"archiveVisibleAt":1796158020106,"archiveRequestAt":1796158020851,"importedAt":1796158020852,"reviewAt":1796158027085,"nemesisRecordedAt":1796158027113,"hash":"f00ddd86324e7066a778b4c988851caa251413bf","steps":18,"moments":1,"reviewMsFromImport":6233,"rssPeakKiB":{"node":219312,"rivet-engine":67776,"stockfish":317872}}
{"run":5,"shutdown":[143,null],"survivingProcesses":[]}
```

## Live Chess.com archive review after the durability fixes

One live run on December 2, 2026 at 12:47 UTC imported all 31 archived games for `nebleroni` into fresh Rivet storage. The server used Node 24.22.0, Stockfish 19 with profile `sf19-1t-64m-100k-v1`, and the local Maia weights directory. Other project tests ran on the same host during the measurement.

The explicit `POST /api/players/nebleroni/poll` started the clock. The observer read `GET /status?player=nebleroni` about once a second. Completion times include the wait for each review and its Nemesis publication, plus the time until the next status sample.

| Event | Elapsed |
| --- | ---: |
| Server start to ready | 3.514 s |
| Poll request to import response | 0.438 s |
| Poll request to first completed review | 21.137 s |
| Poll request to 10 completed reviews | 176.686 s |
| Poll request to 20 completed reviews | 504.290 s |
| Poll request to all 31 completed reviews | 829.151 s |
| SIGTERM to server exit | 1.200 s |

The final status reported 31 completed reviews, zero failed reviews, and 37 moments. The highest sampled scanning count was one. The server exited with status 143. The embedded `rivet-engine` and every observed Stockfish process had exited before the post-shutdown process check.

In a separate Rematch run, the process check observed real lc0 and Stockfish workers. Two SIGTERM signals, 50 ms apart, produced exit status 143 after 2.770 s. The process check found zero surviving workers or embedded Rivet processes.

## Rematch move latency

Timed 12 sequential calls to `chooseMove` per path on an Apple M4 Pro with Stockfish 19 and lc0 0.32.1. Both paths used the same positions, starting at the initial board and advancing through `e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5`. Each call used an eight-second deadline, an empty style profile, and a fresh Stockfish service. The Maia path loaded the v1.0 1500 model with the BLAS backend.

| Path | Median (ms) | p95 (ms) | Range (ms) |
| --- | ---: | ---: | ---: |
| Maia with Stockfish safety checks | 463 | 468 | 444–468 |
| Stockfish limited with MultiPV | 859 | 1,749 | 535–1,749 |

The p95 uses nearest rank. Timing covers engine startup, move selection, and teardown. Match actor scheduling and network time are outside the interval. These samples cover opening positions on one host.

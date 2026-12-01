# Chess Rivet shared architecture

Design dated 2026-12-01. The mistake bank owns the player's imported games, evidence, and training history. The engine pool evaluates positions for all modes. Drill writes its results to the bank. Challenge and Rematch consume immutable position snapshots and own their own gameplay.

## Revision 2 (MVP v2: "your nemesis learns you")

This section overrides the rest of the document where they differ; see `MVP.md`.

```mermaid
sequenceDiagram
    participant L as Lichess / Chess.com
    participant B as mistakeBank[playerId]
    participant E as Engine service
    participant N as nemesis[playerId] (grove repo in its SQLite)
    participant O as Outbox (in bank) → Telegram
    participant U as Player
    Note over B: cron wakes the bank (30 s while a game is live/recent, else 5 min)
    B->>L: finished games since cursor
    B->>B: upsert game, enqueue review (idempotent by provider game ID)
    loop resumable slices
        B->>E: evaluate positions (pinned profile)
    end
    B->>B: commit review + moments + drills (one transaction)
    B->>N: applyGame(gameId, profileVersion, momentSummaries)
    N->>N: grove commit once per (gameId, profileVersion): weaknesses.json, openings.json, style.json, README.md
    N-->>B: commit hash (or the existing one on replay)
    B->>O: outbox row keyed (gameId, profileVersion) with text from the nemesis diff
    O->>U: Telegram message; store message ID as receipt before marking sent
    U->>B: open drill (Drill flow unchanged)
```

**Providers.** `src/import/lichess.ts`: finished games for a username since a cursor (verify endpoint, params and
rate guidance on lichess.org/api before coding); `src/import/chesscom.ts` unchanged (monthly archives). The bank stores
one cursor per (provider, account). Polling cadence is adaptive: 30 s after a recently started or finished game,
otherwise 5 min, implemented with `c.schedule.at` re-armed after each poll (SQLite owns `nextPollAt`; reconciliation
re-arms after a crash). No engine work runs on a game that has not finished (fair play).

**Nemesis actor.** `nemesis[playerId]` embeds grove's store (`packages/store`: `new Repository(sql)`, `init`,
`commit({ expect, message, changes })`, `log`, `diff`, `read`) in its own SQLite. Tables besides grove's:
`applied(gameId, profileVersion, commitHash)` (unique; makes `applyGame` idempotent), `settings(key, value)`.
Action `applyGame` reads the current files, applies the hand-written update rule (counts per pattern and ending
type; a pattern changes `style.json` only after it is seen in ≥2 games), commits with `expect = current tip`, records
the hash, and returns it. A replay returns the stored hash. `clone` is grove's smart-HTTP, read-only, behind the owner
token. Later stages (Rematch, evolving nemesis) read `style.json` and fork this actor; the grove history forks with it.
Risk: grove's Rust core is a Node addon built per platform; fallback is a small sidecar process on grove's tested pin.

**Outbox and notification.** Table `outbox(effectId = gameId:profileVersion, kind, payload, status, providerMessageId,
attempts, retryAt, sentAt)` in the bank. Send → store Telegram's message ID → mark sent, in that order; before a retry,
a row with a stored message ID is never resent. The window between Telegram accepting and the ID being stored is the
one gap; it is tested with rivet-faults and documented.

**Timeline.** Each step writes a timestamped row (`timeline(gameId, step, at, ref)`: poll, reviewCommitted,
nemesisCommit, notificationSent) so the UI shows the chain from stored facts.

**Unchanged.** Engine service, review slices with leases/fences, moments, drills, attempts and receipts, hand-written
rule modules (plus the new `nemesis-update.ts`: moments → profile file changes, with fixtures).

## Actors and native processes

```mermaid
flowchart LR
    Web --> API[Effect HttpApi]
    API --> Bank["mistakeBank [playerId]"]
    Bank --> Chess[Chess.com PubAPI]
    Bank --> Engine[Private engine service]
    Engine --> SF[Warm Stockfish processes]
    Engine --> Maia[Warm lc0 processes with Maia weights]
    API -.-> Room["challenge [shareId]"]
    Room -.-> Visitor["challenge [shareId, attemptId]"]
    API -.-> Match["match [matchId]"]
    Match -.-> Bot["nemesis [playerId]"]
    Bot -.-> Candidate["nemesis [playerId, roundId, candidateId]"]
    API -.->|Position snapshot| Bank
    Visitor -.-> Engine
    Bot -.-> Engine
```

**Mistake bank.** Key by the application's stable player ID. Keep provider account names in SQLite so account changes preserve training history. Rivet documents isolated actor state, per-actor SQLite, and lifecycle hooks. Use SQLite for durable records and ephemeral state for Effect runtimes and service handles. Serialize local writes through a transaction-capable store. Treat action interleaving across awaits as possible. [State](https://rivet.dev/actors/docs/state/) · [SQLite](https://rivet.dev/actors/docs/sqlite/) · [Lifecycle](https://rivet.dev/actors/docs/lifecycle/)

| SQLite table | Primary key and important columns |
| --- | --- |
| `imports` | `(provider, account, month)`, validators, nextPollAt, failures |
| `games` | `gameId`, unique provider + canonical external ID, PGN hash, PGN, playedAt, color, result, rated, clock, ratings |
| `profiles` | `profileId`, canonical configuration JSON |
| `reviews` | `(gameId, pgnHash, profileId)`, phase, cursor, leaseUntil, fence, retryAt, error, completedAt |
| `evaluations` | `(gameId, pgnHash, profileId, stepKey)`, score, WDL, PV, nodes |
| `moments` | `(momentId, revisionId)`, review reference, ply, kind tags, evidence JSON, patternKey |
| `drills` | `drillId`, moment revision, dueAt, interval, generation, enabled |
| `assignments` | `assignmentId`, drill and generation, pinned position, variant flag, expiresAt, unique consumed attempt |
| `attempts` | `attemptId`, unique assignmentId, payloadHash, submittedAt, status, verdict, receipt |
| `reports` | `(cohortId, batchNo, reportRevision)`, member review IDs, metrics, generatedAt |
| `outbox` | `effectId`, kind, payload, retryAt, sentAt |

Public actions are `getReview`, `nextDrill`, `submitAttempt`, `getAttempt`, `getProgress`, and `exportPosition`. Service-only actions are `pollArchives`, `processWork`, `drillsDue`, and `measureTransfer`. Emit `reviewReady`, `attemptJudged`, `drillsDue`, and `progressUpdated` after commit. Clients refresh the corresponding query on reconnect. Keep the token server-side and enforce player ownership in the API and actor. If exposing direct connections, authenticate subscriptions with `onBeforeConnect` and scope broadcasts to that player's connections. [Events](https://rivet.dev/actors/docs/events/) · [Connections](https://rivet.dev/actors/docs/connections/) · [Production checklist](https://rivet.dev/actors/docs/production-checklist/)

Use named `c.cron.set` or `c.cron.every` jobs for import, recovery, and weekly measurement. Use `c.schedule.at` for the earliest pending due time with an expected generation. SQLite owns deadlines. Reconciliation checks overdue rows and re-arms missing timers after a crash. Stale callbacks re-read the current generation. The schedule docs describe wake-on-fire and millisecond timestamps. Verify the cron methods and startup reconciliation on the pinned build before depending on them. [Schedule and cron](https://rivet.dev/actors/docs/schedule/)

**Engine pool.** Run a private Node service with supervised UCI children. Start with one Stockfish child reserved for judging, one for background work, and one optional lc0 child per loaded Maia profile. One request owns each UCI stream until `bestmove` or process disposal. Each lane has a bounded admission queue and deadlines. Reject overflow with retryable `Busy`. Separate CPU budgets for the lanes and measure throughput before increasing concurrency. The service holds ephemeral work. The calling actor owns checkpoints and retries. `evaluate(request)` and `reply(request)` accept a request key, profile, position with history, and deadline. There are no engine actors, engine SQLite tables, events, or schedules. Rivet node pools place Rivet actors across app processes. The chess engine pool manages subprocesses, memory, and CPU independently. [Nodes and node pools](https://rivet.dev/docs/nodes/)

## Position evidence and versions

A `Moment` has stable identity `(gameId, ply)`. Its immutable revision identifies the PGN hash and analysis profile. Store pre-move FEN and a replayable root plus UCI prefix for repetition, mover color, played UCI, evaluation percentages before and after the move, mate fields, typed evidence, and best and punishment lines. A line identifies its starting position and stores UCI moves with derived SAN. A threat line starts from the validated passed position. Every explanation references its line and records the squares it mentions.

`missed-threat` requires a legal hypothetical pass, a confirmed threat before the move, and an equivalent tactic in the actual punishment line. For the first classifier, confirm a capture with a legal replay and a material or evaluation consequence after the best defence. Check tactical identity by victim and consequence, including captured-square differences for en passant. `thrown-win` attaches to the first qualifying conversion mistake in a game that ended in a draw or loss after the player reached a simplified position with at least 90% evaluation. Start with at most six non-pawn, non-king pieces on the board in total, queens included (the definition behind the measured 23-of-94 statistic); record the material signature (e.g. Q+R vs R, R vs R, pawn ending) so drills can be grouped by ending type. Version this rule and the provisional 12-point mistake threshold. Count conversion opportunities from first entry even when there is no qualifying mistake. Keep other tags such as `hung-material`, `allowed-mate`, `missed-mate`, and `other`.

Hash a manifest containing engine build and network checksums, UCI options, reset policy, scan and confirmation node budgets, root-search recipe, score normalization, chess rules library, and classifier, explanation, and judging versions. Start with Stockfish 19, one thread, 64 MiB hash, cold hash per logical evaluation, and a 100k-node scan. Benchmark a 300k-node single-PV confirmation for both baseline and forced candidate searches at the same root. Share the confirmed baseline between review and drill. Keep mate and terminal outcomes explicit and normalize all scores to the mover before applying the Lichess curve. A comparison uses one profile, and a newly graded move requires that build. Re-analysis writes a new revision and publishes it only when complete. Existing assignments, shares, and reports keep their original references.

## Import, practice, and transfer

```mermaid
sequenceDiagram
    participant U as Review client
    participant C as Chess.com
    participant B as Mistake bank
    participant D as Actor SQLite
    participant E as Engine service
    B->>C: Conditional monthly archive fetch
    B->>D: Upsert games and enqueue versioned reviews
    loop Bounded work slice
        B->>D: Claim review with fence and cursor
        B->>E: Evaluate next positions
        B->>D: Save evaluations and advance cursor
    end
    B->>D: Publish review, moments and initial drills atomically
    B->>B: Reconcile earliest due alarm
    B-->>U: reviewReady after commit
```

```mermaid
sequenceDiagram
    participant U as Drill client
    participant B as Mistake bank
    participant D as Actor SQLite
    participant E as Engine service
    U->>B: Submit assignment, attempt ID, threat and move
    B->>D: Claim assignment and persist pending attempt
    B-->>U: Pending or existing receipt
    B->>E: Judge legal move under pinned profile
    B->>D: Finalize receipt and advance drill generation atomically
    B->>B: Reconcile earliest due alarm
    B-->>U: attemptJudged
```

Alternate spaced reviews with unseen positions drawn by pattern and difficulty. Include verified safe and unsafe examples. Record exposure on assignment, so a reconnect cannot make an old example unseen. Score the threat answer separately from move quality. Initial intervals are one, three, seven, and fourteen days after successful reviews. A miss returns to one day. Apply the schedule once against the assignment's generation. Variant attempts count toward practice history and leave the source interval intact.

```mermaid
sequenceDiagram
    participant B as Mistake bank
    participant D as Actor SQLite
    participant U as Progress view
    B->>D: Select eligible rated rapid games in played order
    B->>D: Require complete reviews under cohort profile
    B->>D: Freeze 30-game memberships and upsert report revision
    B-->>U: progressUpdated
    U->>B: Read counts, denominators and pending games
```

Start with rated Chess.com 10+0 games. Order by `(playedAt, gameId)` and seal batches behind a configurable archive freshness window. Report missed threats and thrown wins per game, plus wins, draws, and losses per eligible conversion opportunity. Report sample size and rating range. Keep incomplete batches provisional. A late archived game creates a corrected report revision if it changes a sealed cohort. Compare batches under the same profile and reprocess the baseline before comparing across changes. A delivery outbox uses a stable report ID as the downstream idempotency key. A provider without deduplication can deliver twice after an ambiguous acknowledgment.

## Failure and replay

Poll current and previous UTC archives serially, with validators, a descriptive User-Agent, and a shared per-origin concurrency limit. Respect cache headers and `Retry-After` when supplied. Apply jittered exponential backoff on 429 and transient errors. Commit validators with game imports. Refresh can lag by hours and the same game may reappear. A revised PGN generates a separate review. [Chess.com PubAPI](https://support.chess.com/en/articles/9650547-what-is-the-pubapi-and-how-do-i-use-it)

On UCI exit, timeout, or malformed output, discard the child and handshake with a replacement before the next request. Retry transient work under the same evaluation key. Bound retries and retain a failed review with its diagnostic. Claim review slices in SQLite with expiry and a monotonically increasing fence. Save evaluations and the cursor in one transaction. Reclaim stale leases and reject commits with stale fences. Keep network waits outside transactions and slice analysis under the action budget. Current docs list a 60-second default action timeout and a 128 MiB changed-page ceiling per transaction. [Limits](https://rivet.dev/actors/docs/limits/)

Deduplicate games by provider ID, evaluations by review and step, drills by source and training policy, and attempts by issued assignment and client attempt ID. Reject a reused attempt ID with a different payload. Finalization checks the pending row and generation inside the transaction that updates the drill. Derive counts from final receipts. After an ambiguous commit, read the receipt or checkpoint before retrying.

In `rivet-faults`, retry against real actor storage after killing the runner before a slice commit, after commit before reply, and during review publication. Race two submissions and kill after judge commit but before the timer call. Assert identical receipts, one final row, one generation advance, and eventual due notification eligibility. Kill a UCI child mid-search and replay stale lease callbacks. Compare the final database with an uninterrupted run. Fault hook integration for this app remains unverified.

## Future fork boundaries

`PositionSnapshot` carries a schema version, immutable revision, replayable position, profile IDs, and permitted evidence. Strip account identifiers and private PGNs from public snapshots. Reserve `challenge[shareId]` for templates with `seed(snapshot)` and `results(attemptId, outcome)` tables. A visitor fork owns `session(visitorId, position, status)` and `moves(ply, uci)`. Later actions are `start`, `move`, and `finish`, with `movePlayed` and `finished` events. Deduplicate results at the parent. Reset visitor ownership and copied result rows before play. Keep sealed replies out of visitor-readable responses.

`match[matchId]` owns `match(position, clocks, result)` and `moves(ply, uci)`, with `move` and `getMatch` actions, `movePlayed` events, and an optional clock deadline. Challenge sessions may schedule expiry. Nemesis schedules are deferred until tournament recovery needs them. `nemesis[playerId]` owns `policy(generation, settings)`, `rounds(roundId, baseGeneration, suiteHash, winner)`, and `scores(roundId, candidateId, result)`. Candidate forks get immutable benchmark positions and have no external notification authority. Use `evaluateCandidate` and `promote`, with `generationPromoted` after a transaction guarded by round ID and expected generation. Later grove stores code and diffs. Keep the canonical bot as a shallow parent for successive rounds.

Rivet documents database forks and `onFork`. Reconcile ambiguous fork replies by destination key and verify lineage before using a child. Verify what schedules and metadata copy on the pin. Give source templates no live jobs or credentials. Grove measured a depth ceiling of 16 on 3.1.1 and observed retryable overload. Seed a new actor from the snapshot if launch fork behavior fails its smoke test. [Forking](https://rivet.dev/actors/docs/forking/) · [Grove measurements](/Users/noah/code/ai/grove/docs/rivet-notes.md)

## Code and deployment

Use `src/domain` for pure rules, `src/actors/bank` for SQLite migrations and actions, `src/engines` for supervised workers, `src/import` for providers, `src/server` for HttpApi, and `src/web` for Effect UI. Carry over board interaction helpers from `src/web/model.ts` and `ChessCom.ts` parsing and mapping helpers unchanged where types match. Change `ChessCom.ts` fetching for conditional imports, `Engine.ts` for pool requests and UCI supervision, `Review.ts` for resumable steps, `Explain.ts` for structured evidence, and `src/shared/Api.ts` and `src/web/model.ts` for revisions and receipts. Replace `Reviews.ts` file cache and detached work with SQLite jobs. Keep `main.ts` as composition root and replace its handler wiring.

Start on Node 24, pnpm, and exact `rivetkit@3.1.2-rc.9`. Grove demos pin 3.1.1 and keep the repository inside actor SQLite. Jom records restart and fork runs on rc.9, and Claptraps pins the matching Effect SDK with Effect 4.1.5. Keep Effect services behind plain Rivet actions initially. Evaluate matching `@rivetkit/effect` after compiling against the chosen Effect and UI versions. The documented Effect SDK exposes typed actor contracts, events, and SQLite. The separate `@rivet-dev/effect-cluster` backend is experimental. [Effect SDK](https://rivet.dev/actors/docs/clients/effect/) · [Effect Cluster](https://github.com/rivet-dev/rivet-effect-cluster) · [Jom run evidence](/Users/noah/code/jom/docs/STATE.md)

For local development, define `pnpm dev` to run the registry with `registry.start()`, engine service, HttpApi, and Vite. With no remote endpoint, use RivetKit's local control plane. Install the pinned Stockfish build, confirm `uci` returns `uciok`, and set `STOCKFISH_PATH` to that binary and optionally configure `LC0_PATH` and `MAIA_WEIGHTS`. For production, connect a long-running app node to Rivet Cloud or run the self-hosted control plane with persistent disks and object storage. Run engine processes on a private VM or container service in the same region. Cloud quotas, managed native-binary support, and rc.9 compatibility with the deployed control plane remain unverified. [Architecture](https://rivet.dev/docs/architecture/) · [Deployment](https://rivet.dev/docs/deploy/) · [Self-hosted control plane](https://rivet.dev/docs/deploy/self-host/control-plane/)

## Hand-written rules and launch risks

The exact chess definitions, thresholds, edge cases and fixtures for these modules live in
`docs/chess/01-threats-tactics.md` (threat.ts), `02-endgames-thrown-wins.md` (classify.ts, Challenge
adjudication, tablebase grading), `03-drills-transfer.md` (schedule.ts, transfer.ts) and
`04-classification-explanations.md` (judging, explain.ts). Where those documents and this one differ, the
chess documents win for chess rules and this document wins for actor/storage design.

- `threat.ts detectThreat(position, profile): Effect<ThreatEvidence | null, EngineError>`. Test illegal passes, poisoned captures, en passant, and genuine threats.
- `classify.ts classify(move, evidence, outcome): Kind[]` and `conversionEntry(review): Ply | null`. Test sign inversion, threshold boundaries, draws, and counting first entry once.
- `schedule.ts nextDue(previous, result, now): Schedule` and `pickVariant(catalog, exposures, seed): Snapshot | null`. Test deterministic ordering, safe and unsafe fixtures, expiry, and repeated delivery.
- `attempt.ts commitVerdict(tx, attemptId, verdict): Receipt`. Test commit ambiguity, conflicting payloads, stale generations, and concurrent replay.
- `explain.ts explain(evidence): Explanation[]`. Replay cited lines and require every named square and arrow endpoint to occur in its cited moves, including special-move squares.
- `transfer.ts measure(reviews, profile): BatchMetrics`. Verify denominator membership, one conversion per game, and reproducible late corrections.

Benchmark Maia weights on CPU and GPU with lc0's intended one-evaluation configuration before enabling Challenge. Hosting the GPL engines as private server processes generally avoids conveying copies to players. Review corresponding-source obligations and the separate network licenses before distributing images or browser builds. Run the pinned SQLite transaction, timer wake, and fork smoke tests against the launch environment. Measure archive delay on the actual accounts before advertising fresh-game turnaround.

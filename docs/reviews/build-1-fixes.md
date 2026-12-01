# Build 1 fix list (from two Sol reviews, 2026-12-01)

Full reviews: see the T3 threads "Review 1 (Sol): correctness, Rivet usage, exactly-once" and "Review 2 (Sol): run it for real".

## Fixer A (bank / import / review / server)
- P0-1 Scheduler wakes for unclaimable reviews: use the same eligibility predicate for the due-time query and the claim query (store.ts ~625 and ~1009); mark superseded PGN revisions explicitly; reject unsupported profiles at configure/enqueue; never re-arm an alarm for a row the worker cannot claim.
- P0-2 Slice overruns lease and action timeout: one absolute deadline per action, capped below lease and RivetKit action timeout with a reserve for SQLite/publication/scheduling; consume the action's cancellation signal; checkpoint completed evaluations before yielding (actor.ts ~147/~450, resumable.ts ~341). Test with slow evaluations and competing claims.
- P1-3 Poll fencing: claim the poll in SQLite before fetching, publish conditionally against claim + config generation, coalesce timer and manual polls, serialize schedule reconciliation.
- P1-4 Lost alarm recovery: durable recovery wake or independent reconciler; test kill right after the SQLite commit and before schedule registration with no RPC afterwards; test natural sleep separately.
- P1-6 Publication: a missing nemesis client/receipt is a failure (stay in nemesis_pending, retry), completion requires a valid receipt and current fence; test kill after nemesis commit before bank records reply → one grove commit, one timeline row.
- P1-7 Chess.com backoff: persist and enforce index + month retry state, honor Retry-After, one cancellation budget across requests; tests assert request counts.
- P1-9 (HTTP side) Authenticate owner routes before actor lookup, validate/canonicalize player keys, cap body sizes and work params; keep the actor endpoint private.
- Server lifecycle: on SIGTERM/SIGINT stop the embedded Rivet engine and Stockfish children; mount the nemesis git endpoint in the production entry point (coordinate with Fixer B, who owns the git handler).
- pnpm 11: in pnpm-workspace.yaml use `allowBuilds: { cbor-extract: true, esbuild: true }` and remove `onlyBuiltDependencies`; confirm `pnpm check` and `pnpm test` work.
- P2 chunk large archive imports (advance validator only after all chunks are durable); replace fixed waits in restart tests with explicit barriers and better timeout diagnostics.
- Docs: add a root README.md (what it is, how to run self-hosted, env vars, tests, known limits); update docs/MVP.md and docs/BUILD-1.md for the Build 1 decisions (Chess.com only, no Lichess/Telegram; grove resolution works).

## Fixer B (nemesis / engines)
- P1-5 Nemesis crash between grove commit and `applied` insert: put a durable receipt in the same grove commit (e.g. a receipts file or commit trailer keyed by gameId/profileVersion/pgnHash) or use grove's write transaction hook, so recovery doesn't depend on the last 16 commits; dedupe key must include the PGN revision (pgnHash) and define what a revised contribution does. Do NOT rewrite src/actors/nemesis/update.ts logic (HAND-WRITTEN CORE) beyond what the receipt needs; add the reviewer's aggregation guidance as a comment block at its top.
- P1-8 Engine provenance: pin binary path + verify engine id and NNUE network, hash effective options into the profile fingerprint, persist/validate fingerprint on resume (expose what Fixer A needs via src/engines/index.ts), reject a search that ends with bestmove but no exact score (no silent 0.00).
- P1-9 (nemesis side) protect mutation and token-rotation actions (owner only / internal only), stream or bound git request/response sizes and concurrent pack work; export a mountable git handler for the production server.
- P2 Lifecycle like grove: `Repository.migrate()` in onMigrate, `init()` in onCreate; test reopening a populated repo after a schema upgrade.
- Investigate the one-off `incompatible_engine` (engine v2 vs RivetKit v3) failure in test/nemesis setup: find the cause (e.g. a stale engine binary/process or parallel test engines) and make tests deterministic.

## Re-check (Sol, 2026-12-01) follow-ups
- DONE: P1 production restart postponed the next poll (unchanged `configure` reset `nextPollAt`). Fixed in
  `store.updateConfig` (unchanged config is a no-op; only a real interval change moves the deadline) with a test.
- OPEN (P2): slice-budget tests call `runSlice` directly, so the bank action's deadline/cancellation forwarding has no
  actor-level test; the grove migration test calls helpers directly instead of reopening a populated actor through
  the registry lifecycle. Add an actor-level slow-engine test and a lifecycle reopen test.

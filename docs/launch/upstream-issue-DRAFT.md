# Draft issue · Show the engine bind port setting on a health probe collision

Agent-written draft, unfiled.

With RivetKit and rivetkit-napi 3.1.2-rc.9 on macOS 26.6.1 (arm64), Node 24.22.0, an unrelated HTTP server can answer the embedded engine’s startup probe. The packaged runtime rejects the collision and correctly directs the operator to stop the other process. Include the bind-port configuration knob in the diagnostic so the operator can also keep both local services running.

From the project root, run `node scripts/repro-engine-probe/repro.mjs`. The script uses temporary storage and an ephemeral loopback port. It runs one collision and two controls in order.

The unrelated listener logged `GET /health` and returned HTTP 200 with `{"ok":true}`. Registry startup exited 1. The structured error was:

```text
group: engine
code: port_occupied
metadata: {"endpoint":"http://127.0.0.1:60115","runtime":"unknown"}
Cannot start engine: endpoint 'http://127.0.0.1:60115' is already serving runtime 'unknown'. Stop that process and retry.
```

With the same port free, the installed bundle started an engine that reported `{"architecture":"v3","runtime":"engine","status":"ok","version":"3.1.2-rc.9"}`. A second registry successfully reused that engine. Both controls exited 0.

The installed NAPI loader selects a platform-specific native binding. The tagged Rust source puts the probe in the shared `engine-process` crate. In `probe_existing_engine`, a successful JSON response with no `runtime` field produces `PortOccupied` with runtime `unknown`. The compatibility check is reached when the response advertises `runtime: "engine"`. [Tagged probe source](https://github.com/rivet-dev/rivet/blob/v3.1.2-rc.9/rivetkit-rust/packages/engine-process/src/lib.rs#L1044-L1094)

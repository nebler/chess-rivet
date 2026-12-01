# Rematch MVP: play your nemesis (started 2026-12-01)

## Goal
The owner plays a full game in the browser against **their nemesis**: a bot that plays like a human slightly above
them and prefers moves that recreate the owner's weak patterns (from the nemesis profile in grove: `style.json`,
`weaknesses.json`). After the game, it is reviewed like any other game and the nemesis learns from it.

Not in this MVP: evolving forks, public/shared matches, clocks beyond a simple per-side timer, Lichess, notifications,
multiplayer spectators.

## Three workers, three slices (file ownership)
| Worker | Owns | Builds |
|---|---|---|
| **1 Bot** | `src/bot/**`, `src/engines/maia*.ts` (new), `test/bot/**` | The move chooser: `chooseMove(input) → BotMove` |
| **2 Match** | `src/actors/match/**`, match routes appended to `src/server/http.ts`, `test/match/**` | The `match[matchId]` actor and HTTP/realtime API |
| **3 UI** | `src/web/rematch/**` (+ minimal additive wiring in `src/web/main.ts`), `test/web/**` | Play screen in the existing Effect UI app |

Shared, append-only, re-read before editing: `src/domain/types.ts`, `src/registry.ts`, `package.json`, `README.md`.
Do NOT edit the author's hand-written files: `src/domain/game-identity.ts`, `src/domain/classify.ts`,
`src/actors/nemesis/update.ts` (read their exports only).

## Interfaces (agree on these; put the types in `src/domain/types.ts` under a `// Rematch` section)
```ts
// Worker 1 → used by Worker 2
interface BotInput {
  fen: string;                 // position to move from (bot to move)
  history: string[];           // UCI moves from the start position (for repetition/50-move)
  targetElo: number;           // owner's rating + ~100-150
  style: NemesisStyle;         // parsed from the nemesis repo's style.json (+ weaknesses summary)
  seed: string;                // deterministic choice per (matchId, ply) so retries return the same move
  deadlineMs: number;
}
interface BotMove { uci: string; san: string; source: "maia" | "stockfish-limited"; reason?: string; candidates: Array<{ uci: string; prior: number; safetyCp: number; exploit: number }>; }
function chooseMove(input: BotInput): Effect<BotMove, BotError>

// Worker 2 actor actions (used by the server and Worker 3)
start({ playerId, ownerColor: "white" | "black" | "random", initialFen? }) → MatchState
move({ matchId, ply, uci, clientMoveId }) → MatchState      // idempotent per clientMoveId; rejects stale ply
resign({ matchId }) → MatchState
get({ matchId }) → MatchState
events: "movePlayed" (MatchState), "finished" (MatchState)
interface MatchState { matchId; playerId; ownerColor; fen; history: { uci; san; by: "owner" | "bot"; at }[]; status: "ongoing" | "checkmate" | "stalemate" | "draw" | "resigned"; result?: "1-0" | "0-1" | "1/2-1/2"; botThinking: boolean; }
```

## Behaviour rules
- The bot's reply is computed by the match actor after the owner's move is committed; the reply is persisted with the
  seed so a crash/retry yields the same move (exactly-once per ply). Fences prevent two replies for one ply.
- Opponent strength: **Maia via lc0** (`brew install lc0`, Maia weights e.g. maia-1500 from the Maia project; verify
  license and download URL) picking among likely human moves; **Stockfish safety net**: drop candidates that lose more
  than a threshold vs the best move; **exploit score** from the nemesis style (e.g. prefer moves that create a threat of
  the kind the owner misses, or steer into endgame types the owner throws). Fallback if Maia/lc0 isn't ready:
  Stockfish with a small node budget + MultiPV and the same exploit ranking (`source: "stockfish-limited"`).
- When a match finishes, it is stored as a game in the owner's mistake bank (provider `"rematch"`, stable ID
  `rematch:<matchId>`) so the existing review + nemesis update run on it.
- Owner token protects all routes; matches are private.

## Done when
- `pnpm check` + `pnpm test` green; tests for: deterministic bot move per seed; safety net rejects a hanging-piece
  move; exploit ranking prefers the targeted motif on a fixture; match move idempotency + stale ply rejection +
  crash between owner move and bot reply → exactly one bot reply; finished match appears in the bank and gets
  reviewed; UI smoke test plays a short game to a result.
- The owner can play a full game against their nemesis in the browser.

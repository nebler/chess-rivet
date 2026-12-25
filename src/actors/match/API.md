# Rematch HTTP API

All routes require `Authorization: Bearer <owner token>`. Paths are relative to
`/api/players/:id/matches`. JSON responses use the shared `MatchState` interface.

| Method and path | Request | Success |
| --- | --- | --- |
| `POST /` | `{ "ownerColor": "white" \| "black" \| "random", "initialFen"?: string, "opening"?: string[] }` | 201 with a new match |
| `GET /:matchId` | | 200 with the current state |
| `POST /:matchId/moves` | `{ "ply": 0, "uci": "e2e4", "clientMoveId": "<unique ID>" }` | 200 with committed state |
| `POST /:matchId/resign` | | 200 with final state |
| `GET /:matchId/events` | | 200 with a server-sent event stream |

`opening` holds up to 40 UCI moves from the start. They stand first in `history`, and `opening.name` is the
last name the opening book has on the way. A line that ends in mate starts where the player can still give it,
or avoid it, so `opening.moves` can be shorter than what was sent. `limit` is present when Nemesis can’t get any
stronger (`strongest`) or weaker (`easiest`).

The default starting position is standard chess. The color defaults to
`random`. The expected `ply` is the current `history.length`. A retry with the
same move ID, ply, and UCI returns current state. Illegal moves return 400.
A missing match or a match for another player returns 404. Stale plies and
reuse of a move ID for another submission return 409.

The stream sends `state` snapshots and the actor's `movePlayed` and `finished`
events. Each data field is a complete JSON `MatchState`. Use a streaming
`fetch` so you can attach the bearer header. Reconnect for a fresh snapshot after
a disconnect. The GET route also returns the current state and can be polled
while `botThinking` is true. When combining POST responses and stream messages,
keep the state with more moves. At equal move counts, prefer a finished state.

If a bot turn fails, a `state` snapshot includes `botRetry` with the consecutive
`failures` and `retryAt` (epoch milliseconds). The bot remains on move. The actor
retries after 2 seconds, doubling the delay up to 60 seconds. Reads respect that
deadline. At equal ply for an ongoing game, prefer the higher failure count.
A committed move or resignation clears `botRetry`.

The final position is available immediately. Import and review run asynchronously
under game ID `rematch:<matchId>`. Finished matches include `importStatus`.
Its `state` starts as `pending`. A temporary failure changes it to `retrying`,
with `failures` and `retryAt` following the same timing rules as bot turns.
The actor retries without a connected client. Keep listening for `state`
snapshots until `imported` (bank accepted the game, review may still be running)
or `failed` (the bank rejected the game as invalid).

`nemesisCommit` is the grove commit used for the bot profile throughout the
match. The bank includes the same hash on the finished game. A match with no
recorded commit returns `null`.

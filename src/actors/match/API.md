# Rematch HTTP API

Use `Authorization: Bearer <owner token>` for all routes. Paths below are relative to
`/api/players/:id/matches`. JSON responses use the shared `MatchState` interface.

| Method and path | Request | Success |
| --- | --- | --- |
| `POST /` | `{ "ownerColor": "white" \| "black" \| "random", "initialFen"?: string }` | 201 with a new match |
| `GET /:matchId` | | 200 with the current state |
| `POST /:matchId/moves` | `{ "ply": 0, "uci": "e2e4", "clientMoveId": "<unique ID>" }` | 200 with committed state |
| `POST /:matchId/resign` | | 200 with final state |
| `GET /:matchId/events` | | 200 with a server-sent event stream |

Omit `initialFen` for standard chess. The color defaults to `random`. Set `ply`
to the current `history.length`. Reuse the same move ID, ply, and UCI when
retrying a submission. A matching retry returns current state. Illegal moves
return 400. Stale plies and reuse of a move ID for another submission return 409.

The stream sends `state` snapshots and the actor's `movePlayed` and `finished`
events. Each data field is a complete JSON `MatchState`. Use a streaming
`fetch` so you can attach the bearer header. Reconnect for a fresh snapshot after
a disconnect. The GET route also returns the current state and can be polled
while `botThinking` is true. When combining POST responses and stream messages,
keep the state with more moves. At equal move counts, prefer a finished state.

The final position is available immediately. Import and review run asynchronously
under game ID `rematch:<matchId>`.

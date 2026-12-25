# Player progress HTTP API

`GET /api/players/:id/progress?games=30&weeks=12` requires
`Authorization: Bearer <owner token>`.

| Query parameter | Default | Range |
| --- | --- | --- |
| `games` | 30 | 1–500 |
| `weeks` | 12 | 1–104 |

The response is a [`PlayerProgress`](./query.ts) object.

| Field | Contents |
| --- | --- |
| `playerId`, `profileId` | Canonical player ID and configured review profile ID |
| `totals` | Counts across all reviewed games |
| `lastGames` | Counts across the most recent reviewed games, with the requested `limit` |
| `weekly` | Counts per active week in chronological order, each with a UTC Monday `weekStart` in `YYYY-MM-DD` format |
| `practiceByTheme` | All-time practice rows with `theme`, `attempts`, and `clean` |

Each set of counts has `gamesReviewed`, `moments`, `byKind`, and `byMotif`.
The last-games window sorts games by when they ended, then by game ID.
The weekly window includes the current UTC week. Weeks with no reviewed
games have no row.

The response counts reviews with committed moments, including reviews waiting
for nemesis publication and reviews that found zero moments. It uses the
active PGN revision and configured profile. A moment can count under several
motifs. Older moments without tags still count toward the kind totals.

Practice counts finalized attempts from both catalog puzzles and own mistakes.
A theme's clean rate is `clean / attempts`. An attempt can appear under several
themes. Older drill attempts without motif tags appear under `untagged`.

With no reviews, `gamesReviewed` and `moments` are zero, `byMotif` is empty,
and `weekly` is empty. The `byKind` map includes zeroes for `missed-threat`,
`thrown-win`, and `blunder`. With no finalized practice, `practiceByTheme`
is empty. An empty player returns HTTP 200.

Invalid IDs or out-of-range query parameters return HTTP 400. Missing or
incorrect owner credentials return HTTP 401.

## Chess.com import discovery

`POST /api/players/:id/import` returns HTTP 202 and schedules the first import.
`GET /api/players/:id/import-progress` returns HTTP 200. Both require the owner
token and return an import progress snapshot.

| Field | Contents |
| --- | --- |
| `discoveryStatus` | `not_started`, `discovering`, `index_error`, `empty`, or `complete` |
| `indexFailure` | `null` or `{ message, retryAt }`. The retry time is a Unix timestamp in milliseconds or `null`. |
| `archivesFound` | Archive count from the last successful index lookup, or `null` before the first success |
| `backfillPending` | Whether archive months still need to be fetched |
| `gamesFound`, `gamesReviewed`, `gamesFailed` | Counts for imported Chess.com games in the bank |
| `etaSeconds` | Estimated review time remaining, or `null` during discovery or when unavailable |
| `playerId` | Canonical player ID |

`not_started` means discovery has yet to start. `discovering` covers the queued
or running lookup and any remaining archive backfill. `index_error` reports a
failed index lookup while it waits for a successful retry. Clients can keep
polling in `discovering` and `index_error`.

`empty` is the state for “No games found.” It requires a successful index
lookup and a finished backfill. `complete` means discovery finished with games
in the bank. Reviews can continue after discovery completes.

## Openings

`GET /api/players/:id/openings?selection=blitz|rapid|bullet|daily` returns an [`OpeningsReply`](../domain/opening.ts):
the openings of the last 600 rated games of that kind, worst first. While new reviews are read it returns
`{ pending, checked, total }`; ask again. [`openings.ts`](./openings.ts) says how an opening is told from another
and when it is called weak.

The named openings themselves, the same for everybody ([types](../domain/opening.ts), [`opening-book.ts`](../domain/opening-book.ts),
[`server/openings.ts`](../server/openings.ts)). All win chances are White's, 0 to 100, from our own engine:

- `GET /api/openings`: every opening with where it begins, who chooses it and what it is worth.
- `GET /api/openings/:family`: all its named lines.
- `GET /api/openings/at?moves=e2e4.c7c5`: any position. What is good there, and what a human-like model expects
  players of 1100, 1500 and 1900 to play. That is a guess of a model, not a statistic. Positions of the book are prepared
  in `opening-moves.json` (`scripts/openings/prepare.ts`), others are worked out when asked and kept.

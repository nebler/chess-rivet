# Before strangers can use it

Written on 25 December 2026. Chess Sense works for **one person who owns the server**. It is not ready for strangers.
The first two points under "Must be done" decide everything else.

Sizes: **small** is one or two files, **medium** about five, **large** ten or more with new tests.

## Done

| What | Why |
| --- | --- |
| The data engine has a secret key | It accepted a key that is the same for everybody who uses Rivet, and it answers any website. A site open in your browser could have read and changed every player. |
| Rivet's data engine no longer reports its errors to its maker | It did so by default, through the American service Sentry. The message texts could have held anything. |
| Automatic sign-in is refused when a proxy or tunnel says it passes on a visitor | Otherwise the server could hand its key to the whole internet. Some proxies don't say so: behind any of them set `CHESS_REQUIRE_LOGIN=1`. |
| An open server refuses to start with a short key or without `CHESS_PLAYER` | Short keys can be guessed. Without a name it would collect somebody else's games. |
| Nemesis downloads check the key first | Strangers could wake up players' data and take up the four download places. |
| Impossible positions are refused | Stockfish stops when it gets one, so anybody with a key could keep stopping it. |
| A player's first three games are checked before everybody else's | One line serves all. With five others importing, a newcomer saw nothing for nine minutes; now the first result came after 24 seconds and the third after a minute (one measurement on a busy M4 Mac). |
| Answers are never kept or read by other sites; errors are logged without names | Failures used to leave no trace at all. |
| `/credits`, a page for wrong addresses, a page for "being updated" | The licences ask for the first. The other two showed program text. |
| No secrets in the public repository or its history | Every text file up to 3 MB in the history was searched for keys, and for the owner key itself. |

## Must be done before strangers come, in this order

1. **Ask Chess.com for permission.** Size: one letter to legal@chess.com, then waiting. Your decision.
   Their [data page](https://www.chess.com/news/view/published-data-api) invites people to build things and gives this address for doubts.
   Their [user agreement](https://www.chess.com/legal/user-agreement) (March 2026) allows only personal, noncommercial use, and forbids using their content for educational tools or products that compete with them.
   For a public trainer these two don't fit together. Get the answer in writing, above all if it will ever cost money. Until then: friends at most, no payment, no Chess.com logo or colours.
2. **Accounts.** Size: large. Today there is one key. Whoever has it can open, change and import *any* player by typing the name. Design below.
3. **Delete, export and a privacy page.** Size: medium. Today one person cannot be deleted without deleting everybody, and only the Nemesis profile can be downloaded. Details below.
4. **A server with HTTPS and a daily backup.** Size: small once you have chosen. The key must never travel without HTTPS. There is no backup today.
   The `Dockerfile` is written but **has never been built**: building it needs more free disk than was allowed here. Only its syntax, the Stockfish download and the public Grove version were checked. Expect corrections. Without the Maia files, Nemesis plays a limited Stockfish.
   My advice: one ordinary Linux server with 4 cores, 8 GB memory and 80 GB disk. The app is one program with its data beside it, so services that start and stop programs by themselves do not fit.
5. **A limit per person.** Size: small, after accounts. At most four engine questions at once and one import. Today a single person can fill the queue for quick answers (64 places), or keep Stockfish busy with opening positions nobody has prepared.
6. **Set `CHESSCOM_CONTACT` to an address where Chess.com can reach you.** Size: small. They ask for it, so that they can write before they block you.
   Done already on a server that is open to others: a wrong name is asked about once, and players who stay away every six hours, after a month not at all.
7. **Leave out one Rivet package.** Size: small. `@rivet-dev/services` is marked "UNLICENSED", which gives nobody the right to pass it on. The app does not start it, but the Docker image would contain it. Ask Rivet or exclude it.

## Can wait

- **A licence for this repository** (your decision, small). Without one, others may read it but not use it. The app does not force one on you.
- **More than one machine** (large). Not before several hundred players.
- **Notes in "Take my turn"** wait in one line for all players (small). Nobody notices with ten.

## Accounts: the smallest honest design

A Chess.com name is public, so typing it proves nothing. It does not have to. The games are public too; only the practice is private.

- You send an invitation link. Opening it makes an account with a random number and signs that browser in with a cookie that scripts cannot read. No password, no email address. Lost the browser: you send a new link.
- **Data belongs to the random number, not to the name.** Two people may both type the same name. Each gets their own copy and never sees the other's practice. Your own data stays where it is.
- One check decides everything: in `src/server/http.ts`, the player in the address must be the one in the cookie. The same check goes before `/status` and the Nemesis download. Matches, studies and Today are already stored per player.

New: `src/server/accounts.ts`, one small table (number, Chess.com name, fingerprint of the key, last visit).
Changed: `src/server/http.ts` (check, invitations, and refusing requests that come from other sites, which cookies make necessary), `src/server/main.ts`, `src/actors/bank/actor.ts` (set the name; the separate field exists), `src/web/index.html`, `src/web/main.ts`, `src/web/games/api.ts`, `src/web/games/Overview.ts` (sign-in, "wrong name"), and wherever the page prints the player's name.
Roughly 600 lines with tests.

## What is stored about people

- **The player:** Chess.com name, all games with ratings and clock times, reviews, every practice answer, games against Nemesis, notes. No email address, password or internet address. The only thing we found going to another company is the name, to Chess.com. This comes from reading the code and settings, not from recording the server's traffic.
- **Their opponents:** name and rating inside each game. They never agreed to anything. These names are public on Chess.com, but still personal data: show them only to the player of that game, never make them searchable, delete them with the account.
- **Delete everything today:** stop the server and delete its data folders (`RIVETKIT_STORAGE_PATH`, `CHESS_STUDY_DIR`, the analysis cache). In the browser: "Change account" removes the key.
- **To build:** "Delete my data" (games, Nemesis, matches, studies, Today file) and "Download my data", plus a page that says who runs this, what is stored, why and for how long. Matches need a list per player first: unfinished ones can't be found today. In Europe the law requires this. I am not a lawyer.

## What it costs

**Measured** on a busy M4 Mac with other work running, so treat it as rough:

| | |
| --- | --- |
| Checking one new game | 14 seconds of one core (10 games) |
| One day of one player | about 1 minute of one core: 12 mistakes 11 s, 20 positions tried 5 s, one short Nemesis game 11 s, 3 new games 42 s. Calculated: the 20 positions (10 measured) and the new games (3 × 14) |
| Memory | 0.4 GB for the app, 0.1 GB for the data engine, up to 0.35 GB per Stockfish; 2.7 GB at the highest |
| Somebody with 3,000 games and somebody with 32, one core | in the 3 minutes after the second one joined, 2 of the small and 1 of the big were done. The big import does not block the small one. A small sample on a very busy computer; the queue is first come, first served, and nobody may have more than two searches in it. |

From [earlier measurements](SCALE.md): an older game (after the newest 50) needs at most 8 seconds of one core, and a checked game about 60 KB of disk.

**Calculated** from these numbers, for players who bring 1,000 games each, on a server that gives 3 cores to checking. Rented cores are often half as fast; then double the times.

| Players | Newest 50 games of everybody | All 1,000 games of everybody | Every day | Disk |
| --- | --- | --- | --- | --- |
| 10 | 40 minutes | 8 hours | 12 core-minutes | 0.6 GB |
| 100 | 6.5 hours | 3 days | 2 core-hours | 6 GB |
| 1,000 | 2.7 days | 32 days | 20 core-hours | 60 GB |

What breaks first (calculated):

1. **About 8 people importing at the same moment.** The queue has 16 places and each takes two. The rest is tried again later, nothing is lost, but it crawls.
2. **About 200 players in total.** Chess.com wants one request at a time. Asking about everybody every five minutes no longer fits into five minutes. That is why an open server asks less often about players who stay away; the limit is now about 200 players in the same hour.
3. **Several hundred.** The first import is the expensive part, not daily use. Checking only the newest 200 games of a newcomer cuts it to a quarter. I recommend that before buying a bigger server.

Rivet needs 4 GB of free disk to start.

## Whose work it stands on

| What | Licence | What we must do |
| --- | --- | --- |
| [Stockfish](https://github.com/official-stockfish/Stockfish), [lc0](https://github.com/LeelaChessZero/lc0) | GPL-3.0 (lc0: or later) | Running them on a server asks for nothing. Giving them away, also inside a Docker image, means giving licence and source along. So don't publish the image. |
| [Maia](https://github.com/CSSLab/maia-chess) files | The makers say GPL-3.0; whether that covers the files stayed [unanswered](https://github.com/CSSLab/maia-chess/issues/76) | Fetch them from the original place, never pass them on. |
| [Lichess puzzles](https://database.lichess.org/), [opening names](https://github.com/lichess-org/chess-openings) | CC0 | Nothing. Thanked on `/credits`. |
| Chess pieces by Colin M.L. Burnett | [BSD, GPL or GFDL](https://commons.wikimedia.org/wiki/File:Chess_klt45.svg), we chose BSD | Name and licence: on `/credits`. |
| Figtree font | SIL Open Font License | Licence stays with the font: done. |
| Sounds | our own, made by code | Nothing. |
| 285 npm packages, Grove | nearly all MIT, Apache-2.0, BSD, ISC; two MPL-2.0 used only for building | `vbare` states none, the two `@rivet-dev/services` packages are "UNLICENSED" (point 7). |

Keep other piece sets out of the repository: several popular ones forbid commercial use.

# Puzzle data and Maia weights

## Lichess puzzle export

On 2026-12-02, Lichess listed 6,217,718 puzzles under CC0. The download reported 311,006,374 bytes (311 MB, 297 MiB). Lichess publishes a Zstandard-compressed CSV with UCI moves, ratings, popularity, themes, and opening tags. Apply the first UCI move to the supplied FEN to get the position the player sees. The second move starts the solution. A different move that gives immediate checkmate also solves a mate-in-one puzzle. [Lichess open database](https://database.lichess.org/#puzzles) · [Compressed CSV](https://database.lichess.org/lichess_db_puzzle.csv.zst)

## Maia v1.0 weights

Rematch can load the official `maia-<rating>.pb.gz` files through lc0. The maintainers describe v1.0 as a GPL-3.0 release and direct users to follow the upstream licences. Their discussion leaves the specific redistribution terms for the weight assets unresolved. Chess Rivet uses a local copy fetched directly from the official release. [Maia v1.0 release](https://github.com/CSSLab/maia-chess/releases/tag/v1.0) · [Maintainer discussion about the weights](https://github.com/CSSLab/maia-chess/issues/76)

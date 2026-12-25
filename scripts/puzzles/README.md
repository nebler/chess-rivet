# Load the Lichess puzzle catalog

Install Python 3 and `zstd`. Run this command from the repository root.

```sh
python3 scripts/puzzles/import.py
```

Open **Puzzles** at `/drills` with your owner credentials. The app reads `catalog.json` from `~/.local/share/chess-rivet/puzzles`. To use another directory, set `CHESS_PUZZLES_DIR` in both the import command and the server environment.

The importer keeps a sample of puzzles rated 400 to 2600 with popularity of at least 70 and themes relevant to mistake review. Every opening tag gets its own share of it, for each 200 rating points and each side to move. An opening with fewer than 40 such puzzles also takes less popular ones, of any theme and rating, so `/drills?opening=` has something for nearly every opening. It reports the number of rows scanned, eligible, and retained, plus the catalog size. Use `--refresh` to replace the cached export, or `--source /path/to/lichess_db_puzzle.csv.zst` to import an existing file. A plain CSV also works with `--source`.

To renew the catalog after a change to the importer, without downloading the export again:

```sh
python3 scripts/puzzles/import.py
```

It takes one to two minutes, writes a new `catalog.json` of about 25 MB and replaces the old one in one step. A running server notices the new file by itself. Puzzles that were already solved keep their results.

[Puzzle export and Maia licence notes](../../docs/launch/licences.md)

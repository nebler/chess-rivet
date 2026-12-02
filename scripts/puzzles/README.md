# Load the Lichess puzzle catalog

Install Python 3 and `zstd`. Run this command from the repository root.

```sh
python3 scripts/puzzles/import.py
```

Open **Puzzles** at `/drills` with your owner credentials. The app reads `catalog.json` from `~/.local/share/chess-rivet/puzzles`. To use another directory, set `CHESS_PUZZLES_DIR` in both the import command and the server environment.

The importer keeps a sample of puzzles rated 400 to 2000 with popularity of at least 70 and themes relevant to mistake review. It reports the number of rows scanned, eligible, and retained, plus the catalog size. Use `--refresh` to replace the cached export, or `--source /path/to/lichess_db_puzzle.csv.zst` to import an existing file. A plain CSV also works with `--source`.

[Puzzle export and Maia licence notes](../../docs/launch/licences.md)

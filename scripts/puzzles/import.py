#!/usr/bin/env python3
"""Build a compact catalog from the Lichess CSV export."""
import argparse
import csv
import hashlib
import heapq
import json
import os
from pathlib import Path
import subprocess
import tempfile
import urllib.request

URL = "https://database.lichess.org/lichess_db_puzzle.csv.zst"
THEMES = set("""
advantage crushing defensiveMove hangingPiece fork pin skewer discoveredAttack doubleCheck
backRankMate mateIn1 mateIn2 trappedPiece promotion rookEndgame pawnEndgame queenEndgame
queenRookEndgame bishopEndgame knightEndgame endgame attraction deflection interference overload
intermezzo clearance capturingDefender sacrifice xRayAttack exposedKing quietMove
""".split())
FIELDS = {"PuzzleId", "FEN", "Moves", "Rating", "Popularity", "Themes", "OpeningTags"}
QUOTA = 100


def download(target, refresh):
    if target.exists() and not refresh:
        return
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            with urllib.request.urlopen(URL, timeout=60) as response:
                expected_size = int(response.headers.get("Content-Length", 0))
                while chunk := response.read(1024 * 1024):
                    stream.write(chunk)
                if expected_size and stream.tell() != expected_size:
                    raise ValueError(f"Expected {expected_size} download bytes, got {stream.tell()}")
            stream.close()
            temporary.replace(target)
        finally:
            temporary.unlink(missing_ok=True)


def select(stream, min_popularity):
    reader = csv.DictReader(stream)
    if not FIELDS.issubset(reader.fieldnames or []):
        raise ValueError("Missing columns in Lichess puzzle CSV")
    samples = {}
    scanned = 0
    eligible = 0
    for row in reader:
        scanned += 1
        rating, popularity = int(row["Rating"]), int(row["Popularity"])
        if not (400 <= rating <= 2000 and popularity >= min_popularity):
            continue
        themes = row["Themes"].split()
        relevant = THEMES.intersection(themes)
        moves = row["Moves"].split()
        if not relevant or len(moves) < 2:
            continue
        eligible += 1
        puzzle_id = row["PuzzleId"]
        openings = row["OpeningTags"].split()
        puzzle = {"id": puzzle_id, "fen": row["FEN"], "moves": moves, "rating": rating,
                  "popularity": popularity, "themes": themes, "openings": openings}
        rank = int.from_bytes(hashlib.blake2s(puzzle_id.encode(), digest_size=8).digest(), "big")
        # Give each theme and 100-point band its own sample. Keep opening-tagged puzzles
        # in a second sample so common middlegame positions don't crowd them out.
        for theme in relevant:
            for tagged in (False, True) if openings else (False,):
                heap = samples.setdefault((theme, rating // 100, tagged), [])
                if len(heap) < QUOTA:
                    heapq.heappush(heap, (-rank, puzzle_id, puzzle))
                elif -rank > heap[0][0]:
                    heapq.heapreplace(heap, (-rank, puzzle_id, puzzle))
    puzzles = {puzzle_id: puzzle for heap in samples.values() for _, puzzle_id, puzzle in heap}
    return scanned, eligible, sorted(puzzles.values(), key=lambda p: p["id"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, help="Local CSV or .csv.zst")
    parser.add_argument("--refresh", action="store_true", help="Download a fresh Lichess export")
    parser.add_argument("--min-popularity", type=int, default=70, choices=range(-100, 101),
                        metavar="[-100..100]")
    args = parser.parse_args()
    directory = Path(os.environ.get("CHESS_PUZZLES_DIR") or Path.home() / ".local/share/chess-rivet/puzzles")
    directory.mkdir(parents=True, exist_ok=True)
    source = args.source or directory / "lichess_db_puzzle.csv.zst"
    if not args.source:
        download(source, args.refresh)

    if source.suffix == ".zst":
        with subprocess.Popen(["zstd", "-dc", "--", str(source)], stdout=subprocess.PIPE,
                              text=True, encoding="utf-8") as process:
            scanned, eligible, puzzles = select(process.stdout, args.min_popularity)
            if process.wait():
                raise RuntimeError("zstd could not decompress the export")
    else:
        with source.open(newline="", encoding="utf-8") as stream:
            scanned, eligible, puzzles = select(stream, args.min_popularity)
    if not puzzles:
        raise ValueError("The export contains no puzzles matching the filters")

    target = directory / "catalog.json"
    with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False, encoding="utf-8") as stream:
        temporary = Path(stream.name)
        try:
            json.dump(puzzles, stream, separators=(",", ":"))
            stream.close()
            temporary.replace(target)
        finally:
            temporary.unlink(missing_ok=True)
    print(f"{scanned:,} scanned, {eligible:,} eligible, {len(puzzles):,} retained")
    print(f"{target} ({target.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()

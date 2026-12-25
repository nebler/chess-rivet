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
LEAST, MOST = 400, 2600
QUOTA = 100
# Few players need these, and they make the file big.
HARD, HARD_QUOTA = 2000, 40
# Every opening tag gets its own sample, so that the rare openings are not left to chance:
# this many for each 200 rating points and each side to move, and fewer for one line of it.
OPENING_QUOTA, LINE_QUOTA = 4, 1
# An opening with fewer good puzzles than this also takes less popular ones, of any theme and rating.
OPENING_LEAST = 40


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


def keep(heap, quota, order, puzzle):
    """Hold on to the `quota` puzzles with the highest order."""
    entry = (order, puzzle["id"], puzzle)
    if len(heap) < quota:
        heapq.heappush(heap, entry)
    elif entry[:2] > heap[0][:2]:
        heapq.heapreplace(heap, entry)


def select(stream, min_popularity):
    reader = csv.DictReader(stream)
    if not FIELDS.issubset(reader.fieldnames or []):
        raise ValueError("Missing columns in Lichess puzzle CSV")
    samples = {}
    # By opening tag: how many good puzzles there are, and the others that can fill up a rare one.
    supply, spare = {}, {}
    scanned = 0
    eligible = 0
    for row in reader:
        scanned += 1
        rating, popularity = int(row["Rating"]), int(row["Popularity"])
        openings = row["OpeningTags"].split()
        good = LEAST <= rating <= MOST and popularity >= min_popularity
        if not good and not openings:
            continue
        themes = row["Themes"].split()
        relevant = THEMES.intersection(themes)
        moves = row["Moves"].split()
        if len(moves) < 2:
            continue
        good = good and bool(relevant)
        # "Other variations" only repeats the opening.
        tags = {tag for tag in openings if not tag.endswith("_Other_variations")}
        if not good and (popularity < 0 or all(supply.get(tag, 0) >= OPENING_LEAST for tag in tags)):
            continue
        puzzle_id = row["PuzzleId"]
        puzzle = {"id": puzzle_id, "fen": row["FEN"], "moves": moves, "rating": rating,
                  "popularity": popularity, "themes": themes, "openings": openings}
        rank = -int.from_bytes(hashlib.blake2s(puzzle_id.encode(), digest_size=8).digest(), "big")
        if not good:
            for tag in tags:
                keep(spare.setdefault(tag, []), OPENING_LEAST, (popularity, rank), puzzle)
            continue
        eligible += 1
        # Give each theme and 100-point band its own sample. Keep opening-tagged puzzles
        # in a second sample so common middlegame positions don't crowd them out.
        for theme in relevant:
            for tagged in (False, True) if openings else (False,):
                keep(samples.setdefault((theme, rating // 100, tagged), []), HARD_QUOTA if rating > HARD else QUOTA, rank, puzzle)
        side = row["FEN"].split()[1]
        for tag in tags:
            supply[tag] = supply.get(tag, 0) + 1
            keep(samples.setdefault((tag, rating // 200, side), []),
                 OPENING_QUOTA if tag == openings[0] else LINE_QUOTA, rank, puzzle)
            # What a small opening has beside those quotas.
            if supply[tag] <= OPENING_LEAST:
                samples.setdefault((tag, "first"), []).append((rank, puzzle_id, puzzle))
            else:
                samples.pop((tag, "first"), None)
                spare.pop(tag, None)
    for tag, heap in spare.items():
        missing = OPENING_LEAST - supply.get(tag, 0)
        if missing > 0:
            samples[(tag, "spare")] = heapq.nlargest(missing, heap)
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

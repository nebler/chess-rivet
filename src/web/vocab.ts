import type { GameSummary } from "../domain/game-sheet.ts";
import type { MomentKind, MomentMotif } from "../domain/types.ts";
import type { MoveGrade } from "../server/analysis/review-types.ts";

// These are display words only. URLs, stored names and the rules that grade moves stay unchanged.
export const vocab = {
  today: "Today",
  games: "Games", // Your list of finished games.
  wall: "Every game", // All your games on one wall, moved by one slider.
  mistakes: "Mistakes", // The page showing what went wrong in one game.
  mistake: "Mistake", // Counts include Mistake, Blunder and Missed win.
  turningPoint: "Turning point", // One of your mistakes that decided the game.
  review: "Review", // The page with every move, its grade and the graph for the game.
  winChance: "Win chance", // The engine’s estimate of how likely you are to win, as a percentage.
  replay: "Replay", // Watch the moves again on the board.
  lessons: "Lessons", // Learn from your losses, one at a time or side by side.
  lesson: "Lesson", // A step-by-step explanation of a move and what you could play instead.
  practice: "Practice", // Try to find a better move yourself.
  practiceThis: "Practice this", // Try this exact position again.
  waiting: "to solve", // Not yet solved without help.
  learning: "coming back", // Solved without help at least once, still due for review.
  fixed: "fixed", // Solved without help, and again after 3 and 7 days.
  openings: "Openings", // What to play, how it goes in your games, and every opening of the book.
  coach: "Guides", // Guides and exercises for your goals.
  guide: "Guide", // A Coach unit teaching a plan or tactic.
  memoryCheck: "Memory check", // Try an idea again after at least a day to see what you remember.
  solved: "Solved without help", // You found the answer on your own.
  progress: "Progress", // How often each mistake happens and how practice is going.
  nemesis: "Nemesis", // A practice opponent that learns from your games.
  nemesisPlan: "Nemesis plan", // What Nemesis will try against you.
} as const;

export const gradeName: Record<MoveGrade, string> = {
  book: "Opening move", // A move from a known opening.
  forced: "Only move", // The only legal move or the only one that keeps you in the game.
  best: "Best move", // The engine’s first choice.
  good: "Good move", // A move that works nearly as well.
  inaccuracy: "Inaccuracy", // A move that costs a little win chance.
  mistake: vocab.mistake, // A move that costs more than an inaccuracy.
  blunder: "Blunder", // A move that costs a lot of win chance.
  "missed-win": "Missed win", // You had a way to win and let it slip.
};

export const cause = {
  threat: "Missed threat", // Their attack was already there before you moved.
  piece: "Hanging piece", // A piece could be taken for little or nothing in return.
  tactic: "Missed tactic", // You had a move that could win a piece or give checkmate.
  mate: "Allowed checkmate", // They could force checkmate after your move.
  missedMate: "Missed checkmate", // You could have forced checkmate.
  slip: "Lost a winning position",
  time: "Time trouble", // You ran short of time or ran out.
  opening: "Opening trouble", // You got into trouble in the first few moves.
  unclear: "No clear cause", // No single mistake explains the loss.
} as const;

export const mistakeName: Record<MomentKind, string> = {
  blunder: gradeName.blunder, mistake: gradeName.mistake, other: vocab.mistake,
  "missed-threat": cause.threat, "missed-tactic": cause.tactic, "thrown-win": cause.slip,
  "hung-material": cause.piece, "allowed-mate": cause.mate, "missed-mate": cause.missedMate,
};

// A theme can occur on either side of the board. Avoid claiming who lost the piece.
export const themeName = {
  hangingPiece: cause.piece, defensiveMove: "Stopping a threat", fork: "Fork", pin: "Pin",
  skewer: "Skewer", discoveredAttack: "Discovered attack", doubleCheck: "Double check",
  trappedPiece: "Trapped piece", deflection: "Deflection", capturingDefender: "Capturing the defender",
  recapture: "Recapture", promotion: "Pawn promotion", backRankMate: "Back-rank mate",
  mateIn1: "Mate in one", mateIn2: "Mate in two", mateIn3: "Mate in three",
  endgame: "Endgame", rookEndgame: "Rook endgame", pawnEndgame: "Pawn endgame",
  queenEndgame: "Queen endgame", queenRookEndgame: "Queen and rook endgame",
  bishopEndgame: "Bishop endgame", knightEndgame: "Knight endgame",
} satisfies Record<MomentMotif, string>;

export function themeLabel(key: string) {
  return Object.hasOwn(themeName, key) ? themeName[key as MomentMotif]
    : key.replace(/([a-z])([A-Z\d])/g, "$1 $2").toLowerCase().replace(/^./, c => c.toUpperCase());
}

// A defensive puzzle asks you to stop a threat. A game pattern describes the missed defense.
export const mistakeTheme = (key: string) => key === "defensiveMove" ? "Didn’t stop a threat" : themeLabel(key);

// The pentagon is our missed-win badge, separate from chess notation. Always name the grade too.
export const gradeMarks = { blunder: "??", mistake: "?", "missed-win": "⬟", inaccuracy: "?!" } as const;

export function savedGrade(kind: MomentKind, ply: number, summary?: GameSummary | null) {
  const grade = summary?.moves.find(move => move.ply === ply)?.grade
    ?? summary?.lessonMoves?.find(move => move.ply === ply)?.grade;
  if (grade) return grade === "ok" ? "good" : grade;
  return kind === "mistake" || kind === "blunder" ? kind : undefined;
}

/** A grade describes the cost. The cause explains what the player missed. */
export function mistakeLabel(kind: MomentKind, ply: number, summary?: GameSummary | null) {
  return gradedMistakeLabel(kind, savedGrade(kind, ply, summary));
}

export function gradedMistakeLabel(kind: MomentKind, grade: ReturnType<typeof savedGrade>) {
  if (!grade) return mistakeName[kind] ?? vocab.mistake;
  if (grade === "good") return gradeName.good;
  const why = mistakeName[kind];
  return !why || why === gradeName[grade] || kind === "blunder" || kind === "mistake" || kind === "other"
    ? gradeName[grade] : gradeName[grade] + " · " + why.toLowerCase();
}

export function gameMistakes(summary: GameSummary) {
  const count = mistakeCount(summary.mistakes);
  const n = summary.turningPoints.length;
  return summary.mistakes && n ? `${count}, ${n} ${vocab.turningPoint.toLowerCase()}${n === 1 ? "" : "s"}` : count;
}

export function reviewMistakes(mistakes: number, blunders: number) {
  const count = mistakeCount(mistakes);
  if (!blunders) return count;
  if (blunders === 1) return `${count}, ${mistakes === 1 ? "a" : "1 of them a"} blunder`;
  return `${count}, ${blunders} of them blunders`;
}

export function mistakeCounter(moves: GameSummary["moves"], current: number) {
  if (!moves.length) return mistakeCount(0);
  const rank = moves.findIndex(move => move.ply === current);
  if (rank >= 0) return `${vocab.mistake} ${rank + 1} of ${moves.length}`;
  // Next mistake wraps to the first stop after the last one.
  const next = moves.findIndex(move => move.ply > current);
  if (next < 0) return "No more mistakes. Next returns to the first.";
  return `Next mistake ${next + 1} of ${moves.length} · Move ${moves[next]!.moveNumber}`;
}

export const lessonLink = (move: number) => `${vocab.lesson} · Move ${move}`;
export const mistakeCount = (n: number) => n ? `${n} ${(n === 1 ? vocab.mistake : vocab.mistakes).toLowerCase()}` : "No mistakes";

// A game without a turning point still opens on a move: the counted mistake that lost the most
// win chance. Say that plainly. It is a mistake, so never write that none was found or confirmed.
export const noTurningPoint = `No ${vocab.turningPoint.toLowerCase()} in this game.`;
export const costliestMove = "This is your costliest move.";
export const costliestNote = `${noTurningPoint} ${costliestMove}`;
export const noMistakesFound = "No mistakes found in this game.";
export const noTurningPoints = `No ${vocab.turningPoint.toLowerCase()}s in these games.`;

/** A move that is not counted as a mistake. Give its two numbers and never call it a lost win. */
export function smallCost(san: string, before: number, after: number) {
  const chance = vocab.winChance.toLowerCase();
  return after < before ? `${san} cost a little ${chance}: ${before}% before, ${after}% after.`
    : `${san} did not cost any ${chance}: ${before}% before, ${after}% after.`;
}

// Shared domain types between the bank (builder A) and nemesis/engines (builder B). Append-only.

export type Provider = "chesscom" | "rematch";
export type Color = "white" | "black";
export type GameOutcome = "win" | "loss" | "draw";
export type TimeClass = "rapid" | "blitz" | "bullet" | "daily";

export interface ImportedGame {
  readonly gameId: string;
  readonly provider: Provider;
  readonly externalId: string;
  readonly pgnHash: string;
  readonly pgn: string;
  /** Unix epoch seconds when the game ended. */
  readonly playedAt: number;
  readonly color: Color;
  readonly result: GameOutcome;
  readonly termination: string;
  readonly rated: boolean;
  readonly timeControl: string;
  readonly timeClass: TimeClass | null;
  readonly myRating: number;
  readonly opponentRating: number;
  readonly opponent: string;
  readonly opening: string;
  readonly url: string;
}

export interface GameRecord extends ImportedGame {
  /** Unix epoch milliseconds when first imported. */
  readonly importedAt: number;
  readonly reviewPhase: ReviewPhase | null;
  /** That review's profile, fingerprint and fence ("profile:fingerprint:fence"). Changes whenever the game is checked again. */
  readonly reviewRevision?: string | null;
  readonly momentCount: number;
}

export interface ImportCursorRecord {
  readonly provider: Provider;
  readonly account: string;
  readonly month: string;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly nextPollAt: number;
  readonly lastPollAt: number | null;
  readonly failures: number;
  readonly lastError: string | null;
}

export interface AnalysisProfile {
  readonly profileId: string;
  readonly profileVersion: string;
  readonly depth?: number;
  readonly nodes?: number;
  readonly profileFingerprint?: string;
}

export const DEFAULT_ANALYSIS_PROFILE: AnalysisProfile = {
  profileId: "sf-depth12-v1",
  profileVersion: "v1",
  depth: 12,
};

export type ReviewPhase =
  | "queued"
  | "scanning"
  | "nemesis_pending"
  | "completed"
  | "failed"
  | "superseded";

export interface ReviewRecord {
  readonly gameId: string;
  readonly pgnHash: string;
  readonly profileId: string;
  readonly profileFingerprint?: string | null;
  readonly phase: ReviewPhase;
  readonly cursor: number;
  readonly totalSteps: number;
  readonly leaseUntil: number;
  readonly fence: number;
  readonly retryAt: number;
  readonly attempts: number;
  readonly error: string | null;
  readonly completedAt: number | null;
  readonly nemesisCommitHash: string | null;
}

export interface PositionEvaluation {
  /** Centipawns from the side to move; mates mapped to +-10000 -/+ distance. */
  readonly cp: number;
  readonly mate: boolean;
  /** Signed mate distance from side-to-move POV (+N mates in N, -N mated in N, 0 checkmated). */
  readonly mateIn?: number | null;
  readonly pv: ReadonlyArray<string>;
  readonly nodes?: number;
  /** Ranked lines, only when the request set `multiPv` above 1. */
  readonly variations?: ReadonlyArray<{ readonly cp: number; readonly pv: ReadonlyArray<string> }>;
}

export interface EngineEvalRequest {
  readonly requestKey: string;
  readonly fen: string;
  readonly depth?: number;
  readonly nodes?: number;
  readonly history?: ReadonlyArray<string> | undefined;
  readonly searchMove?: string | undefined;
  readonly multiPv?: number | undefined;
  /** A search budget for this judge probe without changing the pinned profile. */
  readonly searchNodes?: number | undefined;
  readonly lane?: "judge" | "background";
  readonly expectedProfileFingerprint?: string | undefined;
  readonly deadlineMs?: number;
  readonly signal?: AbortSignal;
  /** Goes before everything in its lane that waits without this. */
  readonly first?: boolean | undefined;
}

export interface EngineService {
  readonly defaultProfileFingerprint?: string;
  readonly backgroundConcurrency?: number;
  readonly evaluate: (request: EngineEvalRequest) => Promise<PositionEvaluation>;
  /** The same judge search on a spare worker, ahead of the player's answer. `evaluate` then
   * returns the saved result, or joins the search if it is still running. */
  readonly evaluateAhead?: (request: EngineEvalRequest) => Promise<PositionEvaluation>;
  readonly aheadConcurrency?: number;
  /** False while every processor is taken. Work ahead then waits, so that it never slows a real answer. */
  readonly hasRoom?: () => boolean;
}

export type MomentKind =
  | "blunder"
  | "mistake"
  | "missed-threat"
  | "missed-tactic"
  | "thrown-win"
  | "hung-material"
  | "allowed-mate"
  | "missed-mate"
  | "other";

export interface LineStep {
  readonly san: string;
  readonly uci: string;
  readonly fen: string;
  readonly from: string;
  readonly to: string;
}

export interface MomentEvidence {
  /** Verified pre-move capture and the victim square (which can differ for en passant). */
  readonly threat?: { readonly square: string; readonly uci: string } | import("./threats.ts").ConfirmedThreat;
  readonly explanation?: ReadonlyArray<string>;
  /** The confirmed line demonstrates a tactic that can be used as a drill. */
  readonly tacticalLesson?: boolean;
  readonly conversion?: ConversionEvidence;
  readonly bestLine: ReadonlyArray<LineStep>;
  readonly punishLine: ReadonlyArray<LineStep>;
  readonly cpBefore: number;
  readonly cpAfter: number;
  readonly mateBefore: number | null;
  readonly mateAfter: number | null;
  readonly classifierVersion: string;
}

export interface MomentRecord extends Partial<MomentRuleTags> {
  readonly momentId: string;
  readonly revisionId: string;
  readonly gameId: string;
  readonly pgnHash: string;
  readonly profileId: string;
  readonly ply: number;
  readonly moveNumber: number;
  readonly kind: MomentKind;
  readonly tags: ReadonlyArray<MomentKind>;
  readonly patternKey: string;
  readonly beforeWin: number;
  readonly afterWin: number;
  readonly drop: number;
  readonly fen: string;
  readonly playedUci: string;
  readonly playedSan: string;
  readonly bestUci: string | null;
  readonly bestSan: string | null;
  readonly evidence: MomentEvidence;
}

/** Compact summary sent from mistakeBank to nemesis.applyGame. */
export interface MomentSummary extends Partial<MomentRuleTags> {
  readonly momentId: string;
  readonly gameId: string;
  readonly ply: number;
  readonly moveNumber: number;
  readonly kind: MomentKind;
  readonly tags: ReadonlyArray<MomentKind>;
  readonly patternKey: string;
  readonly beforeWin: number;
  readonly afterWin: number;
  readonly drop: number;
  readonly fen: string;
  readonly playedUci: string;
  readonly playedSan: string;
  readonly bestUci: string | null;
  readonly bestSan: string | null;
  readonly opening: string;
  readonly color: Color;
  readonly result: GameOutcome;
  readonly playedAt: number;
  readonly opponent: string;
}

export interface ApplyGameResult {
  readonly commitHash: string;
  readonly alreadyApplied?: boolean;
  readonly skipped?: boolean;
  readonly skipReason?: string;
}

export type TimelineStep = "poll" | "reviewCommitted" | "nemesisCommit";

export interface TimelineRecord {
  readonly id: number;
  readonly gameId: string | null;
  readonly step: TimelineStep;
  readonly at: number;
  readonly ref: string | null;
  readonly detail: string | null;
}

/** Optional game context for nemesis.applyGame when a game has zero moments. */
export interface ApplyGameMeta {
  readonly opening?: string;
  readonly color?: Color;
  readonly result?: GameOutcome;
  readonly playedAt?: number;
  readonly opponent?: string;
  readonly pgnHash?: string;
  readonly authToken?: string;
  readonly pgn?: string;
  readonly insights?: ReadonlyArray<GameInsight>;
}

export interface NemesisCommitInfo {
  readonly oid: string;
  readonly tree: string;
  readonly parents: ReadonlyArray<string>;
  readonly author: string;
  readonly committer: string;
  readonly message: string;
}

export interface NemesisDiffEntry {
  readonly path: string;
  readonly status: "added" | "deleted" | "modified";
}


// Rematch
export type { NemesisStyle } from "../actors/nemesis/update.ts";

export interface BotInput {
  fen: string;
  history: string[];
  targetElo: number;
  /** The moves this game was started with. */
  opening?: { moves: string[] };
  style: import("../actors/nemesis/update.ts").NemesisStyle;
  seed: string;
  deadlineMs: number;
}

export interface BotMove {
  uci: string;
  san: string;
  source: "maia" | "stockfish-limited";
  reason?: string;
  planId?: import("../bot/strategy.ts").Exploit | "opening";
  candidates: Array<{ uci: string; prior: number; safetyCp: number; exploit: number }>;
}

export interface PlanEvidence {
  patternKey?: string;
  gamesSeen?: number;
  source?: "commit" | "legacy" | "bank" | "practice";
}

export type MatchImportStatus =
  | { state: "pending" | "imported" | "failed" }
  | { state: "retrying"; failures: number; retryAt: number };

export interface MatchState {
  study?: { studyId: string; slot: number };
  /** The opening chosen for this game. Its moves stand first in the history. */
  opening?: { moves: string[]; name?: string };
  /** Nemesis can’t go any further in this direction, so the game may not be an even one. */
  limit?: "strongest" | "easiest";
  repetition?: true;
  matchId: string;
  playerId: string;
  ownerColor: Color;
  fen: string;
  plan?: ({ id: NonNullable<BotMove["planId"]>; behavior: string } & PlanEvidence) | null;
  history: { uci: string; san: string; by: "owner" | "bot"; at: number;
    decision?: { planId: NonNullable<BotMove["planId"]>; reason: string } & PlanEvidence }[];
  status: "ongoing" | "checkmate" | "stalemate" | "draw" | "resigned";
  result?: "1-0" | "0-1" | "1/2-1/2";
  botThinking: boolean;
  /** Present after play ends. The retry deadline is in epoch milliseconds. */
  importStatus?: MatchImportStatus;
  /** Failed attempts on this turn and the next scheduled attempt in epoch milliseconds. */
  botRetry?: { failures: number; retryAt: number };
}

// Build 2 · Rules
export type MomentRuleKind = "missed-threat" | "missed-tactic" | "thrown-win" | "blunder";
export type MomentSide = "defend" | "attack";
export type MomentPhase = "opening" | "middlegame" | "endgame";
export const MOMENT_MOTIFS = [
  "fork",
  "pin",
  "skewer",
  "hangingPiece",
  "discoveredAttack",
  "recapture",
  "doubleCheck",
  "backRankMate",
  "mateIn1",
  "mateIn2",
  "mateIn3",
  "trappedPiece",
  "deflection",
  "capturingDefender",
  "promotion",
  "rookEndgame",
  "pawnEndgame",
  "queenEndgame",
  "queenRookEndgame",
  "bishopEndgame",
  "knightEndgame",
  "defensiveMove",
  "endgame",
] as const;
export type MomentMotif = typeof MOMENT_MOTIFS[number];

export interface MomentRuleTags {
  readonly motif: ReadonlyArray<MomentMotif>;
  readonly side: MomentSide;
  readonly phase: MomentPhase;
}

export type MaterialCounts = readonly [queen: number, rook: number, bishop: number, knight: number, pawn: number];

export interface MaterialSignature {
  readonly player: MaterialCounts;
  readonly opponent: MaterialCounts;
}

export interface ConversionEvidence {
  readonly entryPly: number;
  readonly entry: MaterialSignature;
  readonly position: MaterialSignature;
  readonly source: "engine" | "tablebase";
  readonly result: GameOutcome;
  readonly termination: string;
}

// Build 2 · Progress and backend hardening
export interface MatchState {
  /** The grove commit used for the bot profile, or null if no commit was pinned. */
  nemesisCommit: string | null;
}

export interface ImportedGame {
  /** The Rematch opponent's pinned commit, when available. */
  readonly nemesisCommit?: string;
}


// Build 3 · Rules
export type GameInsightKind =
  /** A costly move played with little time left. */
  | "time-pressure"
  /** A costly move played quickly while time remained. */
  | "too-fast"
  /** A resignation while the position was still playable. */
  | "resign-in-non-lost"
  /** A flag while the position was still playable. */
  | "flag-in-non-lost"
  /** A decisive disadvantage established by move twelve. */
  | "opening-loss"
  /** A winning advantage that slipped in a game the player did not win. */
  | "thrown-win"
  /** A move or immediate threat that creates a stalemate. */
  | "stalemate"
  /** A winning endgame advantage the player converted. */
  | "conversion"
  /** A lesson from the game's selected practice moments. */
  | "moment"
  /** A concrete turning point, successful decision, or result when no other insight applies. */
  | "game-summary";

export interface GameInsight {
  readonly kind: GameInsightKind;
  readonly explanation: string;
  /** Zero-based ply in the game when the lesson is tied to a move. */
  readonly ply?: number;
}

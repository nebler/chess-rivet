import { Chess } from "chess.js";
import { WIN_CHANCE_CP_LIMIT, winChance } from "./threats.ts";

/**
 * Bump when the verdict rules or search budget change, so old verdicts are recomputed.
 * v5: win chances use the shared curve, which tops out at ±1000 centipawns.
 */
export const CHECK_VERSION = 5;
/** Claims per request. The client sends small batches so the engine never sees a backlog. */
export const MAX_CLAIMS = 8;
/** Nodes per search. Shallow, but a forced line or a lost piece shows up at this depth. */
export const CHECK_NODES = 100_000;

/**
 * A generated tactical statement that an engine can test.
 * - gain: "proposed would have won material instead of played" (free piece, forking check)
 * - loss: "played let the opponent win material with reply" (moved into attack, dropped guard, left hanging)
 * - found: "played was a good move" (a free piece taken, a fork, a rook file)
 * Moves are UCI from the claimant's side to move in fen.
 */
export interface TacticClaim {
  readonly kind: "gain" | "loss" | "found";
  readonly fen: string;
  readonly played: string;
  readonly proposed?: string;
  readonly reply?: string;
}

/** Engine score from the claimant's point of view. */
export interface Score {
  readonly cp: number;
  readonly mate: number | null;
}

export type CheckReason =
  | "gain" // proposed was clearly better than played
  | "punished" // played lost, and the claimed capture is what punishes it
  | "sound" // the found move held its value
  | "best" // played was the engine's own choice
  | "close" // the difference was small: a trade, a sound sacrifice, or another good move
  | "same-won" // clearly winning either way
  | "same-lost" // clearly lost either way
  | "unrelated" // played was worse, but not because of the claimed capture
  | "harmful" // a "found" move actually cost a lot
  | "unavailable";

export interface ClaimCheck {
  /** true: the claim holds; false: the engine disagrees; null: not checked. */
  readonly holds: boolean | null;
  readonly reason: CheckReason;
  /** The move compared with the game move (proposed, or the engine's best), UCI. */
  readonly better?: string;
  /** Another move that clearly improved on the game, if the teaching move wasn't unique. */
  readonly other?: string;
  /** First engine reply to the actual game move, not necessarily what was played. */
  readonly engineReply?: string;
  readonly played?: Score;
  readonly alternative?: Score;
  /** Centipawns lost by the game move compared with the alternative, capped, never negative. */
  readonly cost?: number;
}

export const unavailable: ClaimCheck = { holds: null, reason: "unavailable" };

const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

/** Parse an untrusted claim. Every move must be legal in its position. */
export function tacticClaim(input: unknown): TacticClaim | null {
  if (!input || typeof input !== "object") return null;
  const { kind, fen, played, proposed, reply } = input as Record<string, unknown>;
  if (kind !== "gain" && kind !== "loss" && kind !== "found") return null;
  if (typeof fen !== "string" || fen.length > 100 || typeof played !== "string" || !UCI.test(played)) return null;
  if ((kind === "gain") !== (typeof proposed === "string")) return null;
  if ((kind === "loss") !== (typeof reply === "string")) return null;
  try {
    const board = new Chess(fen);
    if (!legal(board, played)) return null;
    if (kind === "gain") {
      if (!UCI.test(proposed as string) || proposed === played || !legal(board, proposed as string)) return null;
      return { kind, fen: board.fen(), played, proposed: proposed as string };
    }
    if (kind === "loss") {
      const after = new Chess(fen);
      after.move(played);
      if (!UCI.test(reply as string) || !legal(after, reply as string)) return null;
      return { kind, fen: board.fen(), played, reply: reply as string };
    }
    return { kind, fen: board.fen(), played };
  } catch {
    return null;
  }
}

function legal(board: Chess, uci: string) {
  return board.moves({ verbose: true }).some((m) => m.lan === uci);
}

export function claimKey(c: TacticClaim) {
  return [CHECK_VERSION, c.kind, c.fen, c.played, c.proposed ?? "", c.reply ?? ""].join("|");
}

/** Win chance 0-100, unrounded, on the shared curve and clamp. */
function chance(cp: number) {
  return winChance(Math.max(-WIN_CHANCE_CP_LIMIT, Math.min(WIN_CHANCE_CP_LIMIT, cp)));
}

// A forced mate is not a material count. Keep mates out of the arithmetic.
type Band = "mating" | "winning" | "open" | "losing" | "mated";
function band(s: Score): Band {
  if (s.mate !== null && s.mate !== 0) return s.mate > 0 ? "mating" : "mated";
  const w = chance(s.cp);
  return w >= 90 ? "winning" : w <= 10 ? "losing" : "open";
}
const won = (b: Band) => b === "mating" || b === "winning";
const lost = (b: Band) => b === "mated" || b === "losing";
/** Comparable value for ordering only. Mates sit beyond any material score. */
function rank(s: Score) {
  if (s.mate !== null && s.mate !== 0) return s.mate > 0 ? 100_000 - s.mate : -100_000 - s.mate;
  return Math.max(-1500, Math.min(1500, s.cp));
}

/** Material margin that a 500-rated player would feel: more than a pawn, and a real shift in winning chances. */
export const MARGIN = 120;
const CHANCE = 8;
/** How close the claimed capture must be to the opponent's best reply to count as the punishment. */
export const REPLY_SLACK = 80;

export type Gap = "clear" | "close" | "same-won" | "same-lost";
/** Is `better` clearly better than `worse`, in a way that changes the game? */
export function gap(better: Score, worse: Score): Gap {
  const a = band(better);
  const b = band(worse);
  if (won(a) && won(b)) return "same-won";
  if (lost(a) && lost(b)) return "same-lost";
  // A mate on one side only is decisive, whatever the material.
  if ((a === "mating" && b !== "mating") || (b === "mated" && a !== "mated")) return "clear";
  if (b === "mating" || a === "mated") return "close";
  const cp = better.cp - worse.cp;
  return cp >= MARGIN && chance(better.cp) - chance(worse.cp) >= CHANCE ? "clear" : "close";
}

function cost(better: Score, worse: Score) {
  if (better.mate || worse.mate) return Math.max(0, Math.min(1500, rank(better) - rank(worse)));
  return Math.max(0, Math.min(1500, better.cp - worse.cp));
}

export interface Line extends Score {
  readonly move: string;
  readonly pv: readonly string[];
}

/** One bounded search. The verifier supplies the engine. */
export type Search = (fen: string, searchMoves?: readonly string[]) => Promise<Line | null>;

/** Two or three bounded searches per claim. Throws when the engine is unavailable. */
export async function checkClaim(claim: TacticClaim, search: Search): Promise<ClaimCheck> {
  const need = (l: Line | null, move?: string) => {
    if (!l || (move && l.move !== move)) throw Error("Engine returned no usable line");
    return l;
  };
  const score = (l: Line): Score => ({ cp: l.cp, mate: l.mate });
  const played = need(await search(claim.fen, [claim.played]), claim.played);
  if (claim.kind === "gain") {
    const alt = need(await search(claim.fen, [claim.proposed!]), claim.proposed);
    const result = verdict(gap(score(alt), score(played)), "gain", claim.proposed!, alt, played);
    if (!result.holds) return result;
    const others = new Chess(claim.fen).moves({ verbose: true })
      .map(m => m.lan).filter(move => move !== claim.proposed && move !== claim.played);
    if (!others.length) return result;
    const other = await search(claim.fen, others);
    return other && others.includes(other.move) && gap(other, played) === "clear"
      ? { ...result, other: other.move } : result;
  }
  const best = need(await search(claim.fen));
  if (best.move === claim.played) {
    return { holds: claim.kind === "found", reason: "best", better: best.move, played: score(played), alternative: score(best), cost: 0 };
  }
  const g = gap(score(best), score(played));
  if (claim.kind === "found") {
    // Only a clear, game-changing cost withdraws the praise.
    const base = verdict(g, "sound", best.move, best, played);
    return g === "clear" ? { ...base, holds: false, reason: "harmful", ...(played.pv[1] ? { engineReply: played.pv[1] } : {}) } : { ...base, holds: true, reason: "sound" };
  }
  const base = verdict(g, "punished", best.move, best, played);
  if (!base.holds) return base;
  // The loss must come from the claimed capture, not from something else the move allowed.
  if (played.pv[1] === claim.reply) return base;
  const after = new Chess(claim.fen);
  after.move(claim.played);
  const reply = need(await search(after.fen(), [claim.reply!]), claim.reply);
  const ours: Score = { cp: -reply.cp, mate: reply.mate === null ? null : -reply.mate };
  const punished = rank(ours) <= rank(played) + REPLY_SLACK && gap(score(best), ours) === "clear";
  if (punished) return base;
  const engineReply = played.pv[1];
  return { ...base, holds: false, reason: "unrelated",
    ...(engineReply && legal(after, engineReply) ? { engineReply } : {}) };
}

function verdict(g: Gap, reason: CheckReason, better: string, alt: Score, played: Score): ClaimCheck {
  const scores = { better, played: { cp: played.cp, mate: played.mate }, alternative: { cp: alt.cp, mate: alt.mate }, cost: cost(alt, played) };
  return g === "clear" ? { holds: true, reason, ...scores } : { holds: false, reason: g, ...scores };
}

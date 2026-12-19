import { Chess, type Color, type PieceSymbol, type Square } from "chess.js";
import type { Line } from "./engine.ts";
import type { Story } from "./story.ts";

/**
 * "What decided it?": one engine pass over a lost game, then the facts that let the page answer
 * the owner's guess honestly — the biggest drop, what punished it, whether the threat was already
 * on the board, whether they had ever been winning, and how much time was left when it turned.
 * Pure apart from the injected `analyse`, so it can be tested with a fake engine.
 */

export type Guess = "tactic" | "blunder" | "threat" | "slip" | "clock" | "outplayed" | "unsure";
/** What the evidence supports. "move" = one move lost a lot, but no piece and no running clock. */
export type Cause = Exclude<Guess, "unsure"> | "move";

export interface DecidedPly {
  readonly ply: number;
  readonly moveNumber: number;
  readonly side: "owner" | "opponent";
  readonly san: string;
  readonly uci: string;
  /** Seconds left on the mover's clock after this move (Chess.com `[%clk]`), or null. */
  readonly clock: number | null;
}

export interface DecidedThreat {
  readonly from: string;
  readonly to: string;
  readonly attacker: string;
  readonly target: string;
  /** Index of the capture in the reply line: 0 = their very next move takes it. */
  readonly at: number;
  /** Their next move takes it, and that capture was already possible before the owner's move. */
  readonly existedBefore: boolean;
  /** Did the owner's move put this piece on the square? */
  readonly movedThere: boolean;
  /** Owner pieces guarding the target square after the owner's move. */
  readonly defenders: number;
  /** Owner pieces (knight or more, or the king) the capturing piece attacks right after taking, e.g. "queen on d8". */
  readonly forks: readonly string[];
}

export interface DecidedMoment {
  readonly ply: number;
  readonly moveNumber: number;
  readonly san: string;
  readonly uci: string;
  readonly fenBefore: string;
  readonly fenAfter: string;
  readonly winBefore: number;
  readonly winAfter: number;
  readonly bestSan: string | null;
  /** The engine's punishment after the owner's move, SAN, opponent first (2–4 plies). */
  readonly reply: readonly string[];
  readonly replyUci: readonly string[];
  /** What the opponent actually played next, SAN. */
  readonly actualReply: string | null;
  readonly threat: DecidedThreat | null;
  /** Material (pawn units) the owner loses along the reply line; 0 when none. */
  readonly materialLost: number;
  /** Mate in N for the opponent after the owner's move, or null. */
  readonly mateIn: number | null;
  /** Seconds on the owner's clock when they faced this move, and seconds spent on it. */
  readonly clockLeft: number | null;
  readonly spent: number | null;
}

export interface DecidedResult {
  readonly gameId: string;
  /** The PGN this result is of. With `summary.revision` it tells the page which version of the game it describes. */
  readonly pgnHash?: string;
  readonly color: "white" | "black";
  readonly plies: readonly DecidedPly[];
  /** Owner's win chance (0–100) in each position, start included (length plies + 1). */
  readonly curve: readonly number[];
  /** One-based plies of the bank's turning points. A preview lists its own biggest drops (≥ 15 points). */
  readonly turning: readonly number[];
  readonly decisive: DecidedMoment | null;
  /**
   * 0-based ply the page opens on when nothing is `decisive`: the game's biggest counted mistake,
   * which the bank did not confirm as a lesson. It is shown as an unconfirmed move, never graded.
   */
  readonly openPly?: number | null;
  /** Owner's best win chance before the decisive move, and when. */
  readonly peak: { readonly ply: number; readonly win: number };
  readonly clock: {
    readonly has: boolean;
    readonly base: number | null;
    readonly increment: number;
    readonly lostOnTime: boolean;
    /** Owner's lowest clock in the game, seconds. */
    readonly lowest: number | null;
    /** Owner's win chance when the game ended. */
    readonly finalWin: number;
  };
  readonly termination: string;
  /** Causes the evidence supports, the headline cause first. */
  readonly causes: readonly Cause[];
  /** The shared story for this game (story.ts); the same one the other views show. */
  readonly story?: Story | null;
  /** The mistakes and turning points every route reports for this game. Null for a preview. */
  readonly summary?: import("../../domain/game-sheet.ts").GameSummary | null;
}

export type Analyse = (fen: string) => Promise<readonly Line[]>;
export type WinChance = (cp: number) => number;

const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
export const PIECE_NAME: Record<PieceSymbol, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

/** Seconds per `[%clk h:mm:ss(.s)]`, in move order. */
export function parseClocks(pgn: string): number[] {
  const out: number[] = [];
  for (const m of pgn.matchAll(/\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]/g)) {
    out.push(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
  }
  return out;
}

function header(pgn: string, name: string): string {
  return new RegExp(`\\[${name}\\s+"([^"]*)"\\]`).exec(pgn)?.[1] ?? "";
}

function material(chess: Chess, color: Color): number {
  let sum = 0;
  for (const rank of chess.board()) for (const p of rank) if (p) sum += (p.color === color ? 1 : -1) * VALUE[p.type];
  return sum;
}

/** Same position with the other side to move (no en passant), or null if that is not a legal FEN. */
function passTurn(fen: string): Chess | null {
  const parts = fen.split(" ");
  parts[1] = parts[1] === "w" ? "b" : "w";
  parts[3] = "-";
  try { return new Chess(parts.join(" ")); } catch { return null; }
}

export interface AnalyseOptions {
  readonly curve?: readonly number[];
  readonly decisivePly?: number | null;
  readonly onProgress?: (done: number, total: number) => void;
}

export async function analyseDecided(
  gameId: string, pgn: string, color: "white" | "black", termination: string,
  analyse: Analyse, winChance: WinChance, options: AnalyseOptions = {},
): Promise<DecidedResult> {
  const game = new Chess();
  game.loadPgn(pgn);
  const history = game.history({ verbose: true });
  const ownerColor: Color = color === "white" ? "w" : "b";
  const clocks = parseClocks(pgn);
  const hasClock = clocks.length === history.length && history.length > 0;
  const plies: DecidedPly[] = history.map((m, i) => ({
    ply: i + 1,
    moveNumber: Number(m.before.split(" ")[5]),
    side: m.color === ownerColor ? "owner" : "opponent",
    san: m.san,
    uci: m.from + m.to + (m.promotion ?? ""),
    clock: hasClock ? clocks[i]! : null,
  }));

  const tcMatch = /^(\d+)(?:\+(\d+))?$/.exec(header(pgn, "TimeControl"));
  const base: number | null = tcMatch ? Number(tcMatch[1]) : null;
  const increment = tcMatch?.[2] ? Number(tcMatch[2]) : 0;

  // Engine pass: every position, both sides.
  const fens = [history[0]?.before ?? game.fen(), ...history.map((m) => m.after)];
  const lines: (readonly Line[])[] = [];
  const curve: number[] = [];
  for (let i = 0; i < fens.length; i++) {
    const chess = new Chess(fens[i]!);
    const toMove = chess.turn();
    let cp: number;
    let found: readonly Line[] = [];
    if (chess.isCheckmate()) cp = -10000;
    else if (chess.isDraw() || chess.isStalemate()) cp = 0;
    else {
      found = await analyse(fens[i]!);
      cp = found[0]?.cp ?? 0;
    }
    lines.push(found);
    const stm = chess.isCheckmate() && options.decisivePly !== undefined ? 0 : winChance(cp);
    curve.push(options.curve?.[i] ?? (toMove === ownerColor ? stm : 100 - stm));
    options.onProgress?.(i + 1, fens.length);
  }

  // Owner moves by drop.
  const drops = plies
    .filter((p) => p.side === "owner")
    .map((p) => ({ ply: p.ply, drop: curve[p.ply - 1]! - curve[p.ply]! }))
    .sort((a, b) => b.drop - a.drop);
  const turning = drops.filter((d) => d.drop >= 15).slice(0, 3).map((d) => d.ply);
  const top = drops[0];
  const decisive = options.decisivePly === undefined
    ? top && top.drop > 0 ? moment(top.ply) : null
    : options.decisivePly === null ? null : moment(options.decisivePly);

  function moment(ply: number): DecidedMoment {
    const move = history[ply - 1]!;
    const before = new Chess(move.before);
    const best = lines[ply - 1]?.[0];
    let bestSan: string | null = null;
    if (best) { try { bestSan = before.move(best.move).san; } catch { bestSan = null; } }

    // The punishment: the engine's line after the owner's move.
    const afterLines = lines[ply]?.[0];
    const pv = afterLines?.pv ?? [];
    const walk = new Chess(move.after);
    const reply: string[] = [];
    const replyUci: string[] = [];
    const startBalance = material(new Chess(move.before), ownerColor);
    let quietBalance = material(walk, ownerColor);
    let threat: DecidedThreat | null = null;
    for (let i = 0; i < Math.min(pv.length, 6); i++) {
      let played;
      try { played = walk.move(pv[i]!); } catch { break; }
      if (i < 4) { reply.push(played.san); replyUci.push(pv[i]!); }
      // Only a capture in their first two replies counts as "the threat"; deeper ones are just the line.
      if (!threat && i <= 2 && played.color !== ownerColor && played.captured) {
        const was = passTurn(move.before);
        const existedBefore = i === 0 && !!was && was.moves({ verbose: true }).some((m) =>
          m.from === played.from && m.to === played.to && m.captured === played.captured);
        const afterBoard = new Chess(move.after);
        const forks: string[] = [];
        for (const rank of walk.board()) for (const p of rank) {
          if (p && p.color === ownerColor && (VALUE[p.type] >= 3 || p.type === "k")
            && walk.attackers(p.square, played.color).includes(played.to)) forks.push(`${PIECE_NAME[p.type]} on ${p.square}`);
        }
        threat = {
          at: i,
          forks,
          from: played.from, to: played.to,
          attacker: PIECE_NAME[played.piece], target: PIECE_NAME[played.captured],
          existedBefore,
          movedThere: move.to === played.to,
          defenders: afterBoard.attackers(played.to as Square, ownerColor).length,
        };
      }
      const next = pv[i + 1];
      let nextCaptures = false;
      if (next) { const probe = new Chess(walk.fen()); try { nextCaptures = !!probe.move(next).captured; } catch { nextCaptures = false; } }
      if (!nextCaptures && !walk.inCheck()) quietBalance = material(walk, ownerColor);
    }
    const mate = afterLines?.mate ?? null;
    const prevOwnerClock = ply > 2 ? plies[ply - 3]!.clock : base;
    const thisClock = plies[ply - 1]!.clock;
    return {
      ply, moveNumber: plies[ply - 1]!.moveNumber, san: move.san, uci: plies[ply - 1]!.uci,
      fenBefore: move.before, fenAfter: move.after,
      winBefore: curve[ply - 1]!, winAfter: curve[ply]!,
      bestSan: bestSan && bestSan !== move.san ? bestSan : null,
      reply, replyUci,
      actualReply: history[ply]?.san ?? null,
      threat,
      materialLost: Math.max(0, startBalance - quietBalance),
      mateIn: mate !== null && mate > 0 ? mate : null,
      clockLeft: hasClock ? prevOwnerClock : null,
      spent: hasClock && prevOwnerClock !== null && thisClock !== null
        ? Math.max(0, Math.round((prevOwnerClock - thisClock + increment) * 10) / 10) : null,
    };
  }

  const ownerClocks = plies.filter((p) => p.side === "owner" && p.clock !== null).map((p) => p.clock!);
  const lostOnTime = /\b(?:timeout|on time|time ?forfeit)\b/i.test(termination);
  const finalWin = curve.at(-1) ?? 50;

  // Peak before the decisive move.
  const peakEnd = decisive ? decisive.ply - 1 : curve.length - 1;
  let peak = { ply: 0, win: curve[0] ?? 50 };
  for (let i = 0; i <= peakEnd; i++) if (curve[i]! > peak.win) peak = { ply: i, win: curve[i]! };

  // Which causes the evidence supports.
  const causes: Cause[] = [];
  const drop = decisive ? decisive.winBefore - decisive.winAfter : 0;
  const lowAtDecision = decisive?.clockLeft != null && base !== null && decisive.clockLeft < base * 0.1;
  if ((lostOnTime && finalWin >= 30) || lowAtDecision) causes.push("clock");
  if (decisive && drop >= 20) {
    const t = decisive.threat;
    const costly = decisive.materialLost >= 2 || decisive.mateIn !== null;
    // Their capture was already on the board before the owner moved: a missed threat. Otherwise the move made it.
    if (costly) causes.push(t && t.existedBefore && !t.movedThere ? "threat" : "blunder");
  }
  if (peak.win >= 70) causes.push("slip");
  if (!decisive || drop < 20) causes.push("outplayed");
  if (!causes.length) causes.push("move");

  return {
    gameId, color, plies, curve, turning, decisive, peak,
    clock: { has: hasClock, base, increment, lostOnTime, lowest: ownerClocks.length ? Math.min(...ownerClocks) : null, finalWin },
    termination,
    causes,
  };
}

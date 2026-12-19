import { Chess, type Color, type Move, type PieceSymbol, type Square } from "chess.js";
import { LINE, materialWords, type MaterialFact } from "../../domain/material-fact.ts";

/**
 * The chess reasoning behind "The moment": what the opponent's last move attacked, what a line of
 * moves won or lost, and the one-sentence finding plus over-the-board rule. Pure (chess.js only).
 */

const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NAME: Record<PieceSymbol, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

export const pieceName = (type: PieceSymbol) => NAME[type];

export interface Attack {
  /** The opponent piece doing the attacking. */
  readonly by: { readonly square: Square; readonly type: PieceSymbol };
  /** The owner's piece under attack. */
  readonly target: { readonly square: Square; readonly type: PieceSymbol };
  /** Owner pieces guarding the target (squares). */
  readonly guards: readonly Square[];
  /** Every opponent piece attacking the target (squares). */
  readonly attackers: readonly Square[];
  /** The cheapest attacker's type. */
  readonly cheapest: PieceSymbol;
  /** Undefended, or attacked by something worth less. */
  readonly loose: boolean;
}

export interface Threat {
  /** The opponent's previous move (null when the owner moved first). */
  readonly move: { readonly san: string; readonly from: Square; readonly to: Square } | null;
  readonly check: boolean;
  /** New attacks on the owner's pieces created by that move, the worst first. */
  readonly attacks: readonly Attack[];
  readonly text: string;
}

const colorOf = (fen: string): Color => (fen.split(" ")[1] === "b" ? "b" : "w");
const other = (c: Color): Color => (c === "w" ? "b" : "w");

function attacksOn(chess: Chess, owner: Color): Map<Square, Square[]> {
  const out = new Map<Square, Square[]>();
  for (const rank of chess.board()) for (const piece of rank) {
    if (!piece || piece.color !== owner || piece.type === "k") continue;
    out.set(piece.square, chess.attackers(piece.square, other(owner)));
  }
  return out;
}

/** What did the opponent's last move (fenPrev → fenBefore) newly attack? */
export function threatOf(fenPrev: string | null, prevUci: string | null, fenBefore: string): Threat {
  const owner = colorOf(fenBefore);
  const now = new Chess(fenBefore);
  if (!fenPrev || !prevUci) {
    return { move: null, check: false, attacks: [], text: "You moved first, so there was no threat yet." };
  }
  const prev = new Chess(fenPrev);
  const played = prev.move(uciMove(prevUci));
  const before = attacksOn(new Chess(fenPrev), owner);
  const after = attacksOn(now, owner);
  const attacks: Attack[] = [];
  for (const [square, attackers] of after) {
    const old = new Set(before.get(square) ?? []);
    const fresh = attackers.filter((s) => !old.has(s) && s !== played.from);
    if (!fresh.length) continue;
    const target = now.get(square)!;
    const guards = now.attackers(square, owner);
    const types = attackers.map((s) => now.get(s)!.type).sort((a, b) => (VALUE[a] || 99) - (VALUE[b] || 99));
    const cheapest = types[0]!;
    const bySquare = fresh.includes(played.to) ? played.to : fresh[0]!;
    attacks.push({
      by: { square: bySquare, type: now.get(bySquare)!.type },
      target: { square, type: target.type },
      guards,
      attackers,
      cheapest,
      loose: guards.length === 0 || (VALUE[cheapest] || 99) < VALUE[target.type] || attackers.length > guards.length,
    });
  }
  attacks.sort((a, b) => Number(b.loose) - Number(a.loose) || VALUE[b.target.type] - VALUE[a.target.type]);
  const check = now.inCheck();
  const move = { san: played.san, from: played.from, to: played.to };
  const theirs = (a: Attack) => `their ${NAME[a.by.type]} on ${a.by.square}`;
  let text: string;
  const top = attacks[0];
  if (check && !top) text = `${played.san} gave check, so you had to answer it.`;
  else if (!top) text = `${played.san} didn't attack any of your pieces.`;
  else {
    const head = `${cap(theirs(top))} attacked your ${NAME[top.target.type]} on ${top.target.square}`;
    if (!top.guards.length) text = `${head}, and nothing guarded it.`;
    else if ((VALUE[top.cheapest] || 99) < VALUE[top.target.type]) text = `${head}. It was guarded, but losing a ${NAME[top.target.type]} for their ${NAME[top.cheapest]} is still a bad trade.`;
    else if (top.loose) text = `${head}. ${cap(count(top.attackers.length))} of their pieces attacked it and only your ${guardNames(now, top.guards)} guarded it.`;
    else text = `${head}. It was guarded by your ${guardNames(now, top.guards)}.`;
    if (check) text = `${played.san} gave check. ${text}`;
  }
  return { move, check, attacks, text };
}

const count = (n: number) => ["no", "one", "two", "three", "four", "five"][n] ?? String(n);

function guardNames(chess: Chess, squares: readonly Square[]) {
  return squares.slice(0, 2).map((s) => `${NAME[chess.get(s)!.type]} on ${s}`).join(" and ");
}

/** A UCI string as a chess.js move object. */
export const uciMove = (uci: string) => (uci.length > 4 ? { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4]! } : { from: uci.slice(0, 2), to: uci.slice(2, 4) });

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export interface LineStep { readonly san: string; readonly uci: string; readonly fen: string; readonly from: Square; readonly to: Square }

/** Play UCI moves from a FEN, stopping at the first illegal one. */
export function playLine(fen: string, ucis: readonly string[]): LineStep[] {
  const chess = new Chess(fen);
  const out: LineStep[] = [];
  for (const uci of ucis) {
    let m: Move;
    try { m = chess.move(uciMove(uci)); } catch { break; }
    out.push({ san: m.san, uci, fen: chess.fen(), from: m.from, to: m.to });
  }
  return out;
}

export interface Capture { readonly ply: number; readonly by: Color; readonly type: PieceSymbol; readonly square: Square; readonly pieceId: number; readonly san: string; readonly capturer: { readonly type: PieceSymbol; readonly from: Square } }

/** Captures along a line, tracking each piece by identity so we know which piece was lost. */
export function capturesAlong(fen: string, ucis: readonly string[]) {
  const chess = new Chess(fen);
  const ids = new Map<Square, number>();
  let next = 1;
  for (const rank of chess.board()) for (const p of rank) if (p) ids.set(p.square, next++);
  const captures: Capture[] = [];
  ucis.forEach((uci, ply) => {
    let m: Move;
    try { m = chess.move(uciMove(uci)); } catch { return; }
    const id = ids.get(m.from)!;
    if (m.captured) {
      const square = m.isEnPassant() ? (`${m.to[0]}${m.from[1]}` as Square) : m.to;
      captures.push({ ply, by: m.color, type: m.captured, square, pieceId: ids.get(square) ?? 0, san: m.san, capturer: { type: m.piece, from: m.from } });
      ids.delete(square);
    }
    ids.delete(m.from);
    ids.set(m.to, id);
    if (m.isKingsideCastle() || m.isQueensideCastle()) {
      const rank = m.color === "w" ? "1" : "8";
      const [rf, rt] = m.isKingsideCastle() ? ["h", "f"] : ["a", "d"];
      const rid = ids.get(`${rf}${rank}` as Square)!;
      ids.delete(`${rf}${rank}` as Square);
      ids.set(`${rt}${rank}` as Square, rid);
    }
  });
  const idAt = (sq: Square) => {
    const c = new Chess(fen);
    let n = 1;
    for (const rank of c.board()) for (const p of rank) { if (p) { if (p.square === sq) return n; n++; } }
    return 0;
  };
  return { captures, idAt };
}

export interface Finding {
  /** The finding, short: "You lost a knight on move 8." */
  readonly headline: string;
  /** Why, in one sentence. */
  readonly because: string;
  readonly kind: "mate" | "ignored-threat" | "moved-into" | "removed-guard" | "material" | "drop" | "held";
  readonly rule: string;
}

export interface FindingInput {
  readonly fenBefore: string;
  readonly moveNumber: number;
  readonly played: { readonly uci: string; readonly san: string };
  /** The opponent's best line after the played move (UCI). */
  readonly punish: readonly string[];
  /** Mate for the opponent after the played move (moves), when found. */
  readonly mateIn: number | null;
  readonly before: number;
  readonly after: number;
  readonly actual?: readonly string[];
  readonly threat: Threat;
  /** The best move here, when known. */
  readonly best?: { readonly uci: string; readonly san: string; readonly win: number } | null;
  /**
   * What the move costs in material (src/domain/material-fact.ts), or null when it costs none.
   * Given, it decides whether the headline names material and which pieces it names, the same
   * ones Review's note names. Left out (a caller without a game), the line is counted here.
   */
  readonly material?: MaterialFact | null;
}

const RULES = {
  mate: "Before every move, look at every check they could give next.",
  ignored: "Before you move, ask: what did their last move attack?",
  movedInto: "Before you let go of a piece, check what can take it on its new square.",
  removedGuard: "Before you move a piece, check what it was guarding.",
  general: "Before you move, check their checks, captures and threats.",
};

/** One true sentence about this move, and the rule to take over the board. */
export function findingFor(input: FindingInput): Finding {
  const { fenBefore, moveNumber, played, punish, threat } = input;
  const owner = colorOf(fenBefore);
  const drop = input.before - input.after;
  const on = `on move ${moveNumber}`;
  if (input.mateIn !== null && input.mateIn > 0 && drop >= 10) {
    return {
      kind: "mate",
      headline: input.mateIn === 1
        ? `On move ${moveNumber}, ${played.san} let them checkmate you at once.`
        : `On move ${moveNumber}, ${played.san} let them force checkmate in ${input.mateIn}.`,
      because: input.best ? `${opening(input.best.san)} would have kept ${input.best.win}%.` : "Every check they had needed an answer.",
      rule: RULES.mate,
    };
  }
  const fact = input.material;
  const shared = fact !== undefined;
  const line = [played.uci, ...punish.slice(0, shared ? LINE : 4)];
  const { captures, idAt } = capturesAlong(fenBefore, line);
  const lost = captures.filter((c) => c.by !== owner);
  const won = captures.filter((c) => c.by === owner);
  const net = lost.reduce((s, c) => s + VALUE[c.type], 0) - won.reduce((s, c) => s + VALUE[c.type], 0);
  const said = fact ? materialWords(fact) : null;
  if ((shared ? Boolean(fact && said && fact.net >= 2) : net >= 2) && drop >= 8 && lost.length) {
    // A queen traded for a queen is not the piece that was lost: blame one the fact names.
    const named = fact ? lost.filter((c) => fact.lost.some((p) => p.type === c.type)) : [];
    const biggest = [...(named.length ? named : lost)].sort((a, b) => VALUE[b.type] - VALUE[a.type])[0]!;
    const names = (list: readonly Capture[]) => {
      const counts = new Map<PieceSymbol, number>();
      for (const c of [...list].sort((x, y) => VALUE[y.type] - VALUE[x.type])) counts.set(c.type, (counts.get(c.type) ?? 0) + 1);
      const words = [...counts].map(([type, n]) => (n === 1 ? `a ${NAME[type]}` : `${count(n)} ${NAME[type]}s`));
      return words.length > 2 ? `${words.slice(0, 2).join(", ")} and more` : words.join(" and ");
    };
    const gave = won.length ? ` for ${names(won)}` : "";
    const lastCapture = Math.max(...captures.map(c => c.ply));
    const hypothetical = input.actual && punish.slice(0, lastCapture).some((uci, i) => input.actual![i] !== uci);
    const what = said ?? names(lost) + gave;
    const head = hypothetical ? `${played.san} risked ${what} ${on}` : `You lost ${what} ${on}`;
    const from = played.uci.slice(0, 2) as Square;
    const to = played.uci.slice(2, 4) as Square;
    const movedId = idAt(from);
    const attack = threat.attacks.find((a) => idAt(a.target.square) === biggest.pieceId);
    if (biggest.pieceId === movedId) {
      return { kind: "moved-into", headline: `${head}.`, because: `You put it on ${to}, where their ${NAME[biggest.capturer.type]} could take it.`, rule: RULES.movedInto };
    }
    const board = new Chess(fenBefore);
    const sq = squareOfId(fenBefore, biggest.pieceId);
    const afterMove = new Chess(fenBefore);
    afterMove.move(uciMove(played.uci));
    if (sq && board.attackers(sq, owner).includes(from) && !afterMove.attackers(sq, owner).includes(to)) {
      const only = board.attackers(sq, owner).length === 1 ? "its only guard" : "one of its guards";
      const lead = attack ? `their ${NAME[attack.by.type]} on ${attack.by.square} attacked it, and ` : "";
      return { kind: "removed-guard", headline: `${head}.`, because: lead ? cap(`${lead}${played.san} moved your ${NAME[board.get(from)!.type]} on ${from}, ${only}.`) : (`${opening(played.san)} moved your ${NAME[board.get(from)!.type]} on ${from}, ${only}.`), rule: RULES.removedGuard };
    }
    if (attack) {
      const guard = attack.guards.length ? "and one guard wasn't enough" : "and nothing guarded it";
      return { kind: "ignored-threat", headline: `${head}.`, because: `Their ${NAME[attack.by.type]} on ${attack.by.square} attacked it ${guard}.`, rule: RULES.ignored };
    }
    const first = lost[0]!;
    const opened = first.pieceId !== biggest.pieceId ? threat.attacks.find((a) => idAt(a.target.square) === first.pieceId) : undefined;
    if (opened) {
      return { kind: "ignored-threat", headline: `${head}.`, because: `Their ${NAME[opened.by.type]} on ${opened.by.square} was already attacking ${opened.target.square}, and ${first.san} could win your ${NAME[biggest.type]}.`, rule: RULES.ignored };
    }
    return { kind: "material", headline: `${head}.`, because: `After ${played.san}, ${biggest.san} could win it.`, rule: RULES.general };
  }
  if (drop >= 8) {
    const reply = playLine(fenBefore, [played.uci, ...punish.slice(0, 1)])[1];
    // Name a concrete follow-up when the reply attacks a more valuable piece.
    if (reply) {
      const position = new Chess(reply.fen);
      const attacker = position.get(reply.to as Square);
      const target = attacker && position.board().flat().filter(p => p && p.color === owner &&
        VALUE[p.type] > VALUE[attacker.type] && position.attackers(p.square, other(owner)).includes(reply.to as Square))
        .sort((a, b) => VALUE[b!.type] - VALUE[a!.type])[0];
      if (target) return {
        kind: "drop", headline: `${played.san} allowed ${reply.san}, attacking your ${NAME[target.type]} on ${target.square}.`,
        because: `Their ${NAME[attacker!.type]} can attack from ${reply.to}.`,
        rule: RULES.general,
      };
    }
    const parts = [
      threat.check && threat.move ? `You had to answer ${threat.move.san}.` : "",
      input.best && input.best.uci !== played.uci ? `${opening(input.best.san)} would have kept ${input.best.win}%.` : "",
      reply ? `After ${played.san}, their best reply was ${reply.san}.` : "",
    ].filter(Boolean);
    return {
      kind: "drop",
      headline: describe(input.before) === describe(input.after)
        ? `On move ${moveNumber}, ${played.san} dropped your win chance from ${input.before}% to ${input.after}%.`
        : `On move ${moveNumber}, ${played.san} turned ${describe(input.before)} into ${describe(input.after)}.`,
      because: parts.join(" "),
      rule: threat.attacks.some((x) => x.loose) ? RULES.ignored : RULES.general,
    };
  }
  return { kind: "held", headline: `On move ${moveNumber}, ${played.san} kept your chances.`, because: `Your win chance was ${input.before}% before and ${input.after}% after.`, rule: RULES.general };
}

/** Plain words for a win chance. */
function describe(win: number) {
  if (win >= 75) return "a winning game";
  if (win >= 60) return "a better game";
  if (win >= 40) return "an even game";
  if (win >= 25) return "a worse game";
  return "a losing game";
}

function squareOfId(fen: string, id: number): Square | null {
  let n = 1;
  for (const rank of new Chess(fen).board()) for (const p of rank) { if (p) { if (n === id) return p.square; n++; } }
  return null;
}

/** A SAN that starts a sentence: "Playing e4" reads better than "e4". */
function opening(san: string) {
  return /^[a-h]/.test(san) ? `Playing ${san}` : san;
}

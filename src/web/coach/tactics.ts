import { Chess, type Color, type Move, type PieceSymbol, type Square } from "chess.js";
import type { DrillStep, Insight } from "./insight.ts";
import { bare, checked, counted, keepText, moveStep, reaches, strongest, threat, type Count } from "./tactic-drills.ts";

// Cheap, engine-free motif detectors. Every claim below is checked against legal moves one or
// two plies deep; nothing here judges a position strategically.

const VALUE: Record<PieceSymbol, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0,
};
const NAME: Record<PieceSymbol, string> = {
  p: "pawn",
  n: "knight",
  b: "bishop",
  r: "rook",
  q: "queen",
  k: "king",
};
const SIDE: Record<Color, string> = { w: "White", b: "Black" };
const PER_CONCEPT = 2;
const OPENING = 7; // move number before rook-file ideas are worth showing

const other = (c: Color): Color => (c === "w" ? "b" : "w");
const play = (b: Chess, m: Pick<Move, "from" | "to" | "promotion">) =>
  b.move(m.promotion ? { from: m.from, to: m.to, promotion: m.promotion } : { from: m.from, to: m.to });
const unique = <T>(xs: T[]) => [...new Set(xs)];

// Captures of a piece worth `min`+ that the other side cannot answer by taking back on that square,
// and that do not allow mate in one or an equal free capture in return.
// Verbose move lists build a FEN per move and cost ~10x the plain SAN list, so the hot paths read
// destinations from SAN and only build Move objects for the few candidates that pass the filters.
const dest = (san: string) => san.match(/[a-h][1-8]/g)?.at(-1);
const takesOn = (san: string, sq: string) => san.includes("x") && dest(san) === sq;

// Even a defended queen can be lost for a bishop. Count the reply's net
// gain after giving up its attacker, valuing a pawn that promotes at its pre-move cost.
function winsBack(b: Chess, san: string, gain: number) {
  if (!san.includes("x")) return false;
  const target = b.get(dest(san) as Square);
  if (!target || (!san.includes("=") && VALUE[target.type] <= gain)) return false;
  const reply = b.move(san);
  b.undo();
  return VALUE[target.type] - VALUE[reply.piece] >= gain;
}

// Once that piece moves, a later capture on its square is a different opportunity.
function collectedLater(moves: Move[], ply: number, capture: Move) {
  for (let k = ply + 1; k < moves.length; k++) {
    const m = moves[k]!;
    if (m.from === capture.to) return false;
    if (m.to === capture.to) return m.color === capture.color && m.captured === capture.captured;
  }
  return false;
}

function freeCaptures(b: Chess, min = 3, deep = true): Move[] {
  const out: Move[] = [];
  const mover = b.turn();
  const victim = other(mover);
  for (const row of b.board())
    for (const p of row) {
      // Cheap filter first: attacked by the mover and not defended at all.
      if (!p || p.color !== victim || VALUE[p.type] < min) continue;
      const from = b.attackers(p.square, mover);
      if (!from.length || b.attackers(p.square, victim).length) continue;
      for (const sq of from)
        for (const san of b.moves({ square: sq })) {
          if (!takesOn(san, p.square)) continue;
          // A square-filtered SAN can omit disambiguation (two rooks can both take d1).
          const promotion = san.match(/=([QRBN])/)?.[1]?.toLowerCase();
          const c = b.move({
            from: sq,
            to: p.square,
            ...(promotion ? { promotion } : {}),
          });
          const replies = b.moves();
          const ok =
            (replies.length > 0 || b.isCheck()) &&
            !replies.some(
              (r) => takesOn(r, c.to) || r.endsWith("#") || (deep && winsBack(b, r, VALUE[c.captured!])),
            ) &&
            (!deep || !freeCaptures(b, VALUE[c.captured!], false).length);
          b.undo();
          if (ok) out.push(c);
        }
    }
  return out.sort((a, z) => VALUE[z.captured!] - VALUE[a.captured!]);
}

function mateInOne(b: Chess) {
  return b.moves().some((s) => s.endsWith("#"));
}

function noPawnsOn(b: Chess, file: string) {
  for (let r = 1; r <= 8; r++) if (b.get(`${file}${r}` as Square)?.type === "p") return false;
  return true;
}

function ownPawnOn(b: Chess, file: string, c: Color) {
  for (let r = 1; r <= 8; r++) {
    const p = b.get(`${file}${r}` as Square);
    if (p?.type === "p" && p.color === c) return true;
  }
  return false;
}

// Another own rook on the same file with nothing in between.
function partner(b: Chess, sq: Square, c: Color): Square | null {
  const f = sq[0]!;
  const r = +sq[1]!;
  for (const dir of [1, -1]) {
    for (let k = r + dir; k >= 1 && k <= 8; k += dir) {
      const s = `${f}${k}` as Square;
      const p = b.get(s);
      if (!p) continue;
      if (p.type === "r" && p.color === c) return s;
      break;
    }
  }
  return null;
}

interface ForkLine {
  check: Move;
  target: Square;
  reply: Move;
  take: Move;
}

// A check after which, whatever the reply, the checking piece can take the same piece that is
// either worth more than the checker or left without a recapture.
function forkingCheck(b: Chess, check: Move): ForkLine | null {
  play(b, check);
  const prey = b
    .board()
    .flat()
    .some(
      (p) =>
        p &&
        p.color !== check.color &&
        VALUE[p.type] >= 3 &&
        b.attackers(p.square, check.color).includes(check.to) &&
        (VALUE[p.type] > VALUE[check.piece] || !b.attackers(p.square, p.color).length),
    );
  if (!prey) {
    b.undo();
    return null;
  }
  let targets: Set<Square> | null = null;
  let first: { reply: Move; take: Move } | null = null;
  const replies = b.moves();
  for (const san of replies) {
    const reply = b.move(san);
    const hits = new Map<Square, Move>();
    for (const t of b.moves({ verbose: true, square: check.to })) {
      if (!t.captured || VALUE[t.captured] < 3) continue;
      if (VALUE[t.captured] > VALUE[check.piece]) {
        hits.set(t.to, t);
        continue;
      }
      play(b, t);
      const safe = !b.moves().some((r) => takesOn(r, t.to));
      b.undo();
      if (safe) hits.set(t.to, t);
    }
    b.undo();
    const keys: Set<Square> = new Set(hits.keys());
    const prev: Set<Square> | null = targets;
    targets = prev ? new Set([...prev].filter((s: Square) => keys.has(s))) : keys;
    if (!targets.size) break;
    first ??= { reply, take: hits.get([...keys][0]!)! };
  }
  b.undo();
  if (!targets?.size || !first || !replies.length) return null;
  const target = [...targets][0]!;
  // Re-derive the worked line for the shared target.
  play(b, check);
  play(b, first.reply);
  const take = b.moves({ verbose: true }).find((t) => t.from === check.to && t.to === target)!;
  b.undo();
  b.undo();
  return { check, target, reply: first.reply, take };
}

function kingSquare(b: Chess, c: Color): Square {
  for (const row of b.board()) for (const p of row) if (p?.type === "k" && p.color === c) return p.square;
  throw Error("No king");
}

// The captures on `c.to` in the uninterrupted run of plies just before `ply`, plus `c` itself.
// Taking back the piece that just took yours completes a trade; it is only a gain when the
// whole run comes out ahead.
function exchange(moves: Move[], ply: number, c: Move) {
  const gained: PieceSymbol[] = [c.captured!];
  const lost: PieceSymbol[] = [];
  // A forcing move may postpone a recapture. Keep the preceding trade only
  // if the capturing piece stayed put through the check and its reply.
  const check = moves[ply - 2],
    reply = moves[ply - 1],
    prior = moves[ply - 3];
  const postponed =
    prior?.captured &&
    prior.to === c.to &&
    check?.san.endsWith("+") &&
    reply &&
    reply.from !== c.to &&
    reply.to !== c.to &&
    check.to !== c.to;
  for (let k = ply - (postponed ? 3 : 1); k >= 0; k--) {
    const x = moves[k]!;
    if (!x.captured || x.to !== c.to) break;
    (x.color === c.color ? gained : lost).push(x.captured);
  }
  const total = (xs: PieceSymbol[]) => xs.reduce((n, p) => n + VALUE[p], 0);
  return { gained, lost, net: total(gained) - total(lost) };
}
// The smallest net (knight for pawn, rook for minor piece) worth teaching as won material.
const GAIN = 2;

const WORD = ["", "a", "two", "three", "four"];
function some(xs: PieceSymbol[]) {
  const names = unique(xs).map((p) => {
    const n = xs.filter((x) => x === p).length;
    return `${WORD[n] ?? n} ${NAME[p]}${n > 1 ? "s" : ""}`;
  });
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]!;
}

// Missed before found, then the material at stake, then game order.
function rank(xs: { item: Insight; stake: number }[]) {
  return xs
    .sort(
      (a, b) =>
        Number(b.item.outcome === "missed") - Number(a.item.outcome === "missed") ||
        b.stake - a.stake ||
        a.item.ply - b.item.ply,
    )
    .map((x) => x.item);
}

// Every qualifying position in the game, ranked, before any per-concept limit.
export function candidates(moves: Move[], color: Color): Insight[] {
  if (!moves.length) return [];
  const out: { item: Insight; stake: number }[] = [];
  let stake = 0;
  const add = (i: Insight) => out.push({ item: i, stake });
  const opp = other(color);
  const Opp = SIDE[opp];
  const board = new Chess(moves[0]!.before);

  for (const [ply, m] of moves.entries()) {
    if (m.color !== color) {
      play(board, m);
      continue;
    }
    const next = moves[ply + 1];
    const decisive = m.san.endsWith("#");
    let taken = false;

    // A check that wins a more valuable piece can justify declining an immediate capture.
    const playedFork = m.san.endsWith("+") && m.piece !== "k" ? forkingCheck(board, m) : null;

    // 1. Free piece: the opponent left something you could take with no recapture.
    // An ordinary recapture is only a trade, so it is never credited as found material. Not
    // taking back is still a real miss, worded as such.
    if (!decisive) {
      const free = freeCaptures(board);
      const best = free[0];
      const found = free.find((c) => c.lan === m.lan);
      const delayed = best && collectedLater(moves, ply, best);
      let pick: { c: Move; outcome: "found" | "missed" } | null = null;
      if (found && VALUE[found.captured!] >= VALUE[best!.captured!]) {
        if (exchange(moves, ply, found).net >= GAIN) pick = { c: found, outcome: "found" };
      } else if (best && !(m.captured && VALUE[m.captured] >= VALUE[best.captured!]) && !delayed)
        pick = { c: best, outcome: "missed" };
      if (
        pick &&
        !(
          pick.outcome === "missed" &&
          playedFork &&
          VALUE[playedFork.take.captured!] >= VALUE[pick.c.captured!]
        )
      ) {
        const { c, outcome } = pick;
        const what = NAME[c.captured!];
        const { gained, lost, net } = exchange(moves, ply, c);
        const tookBack = lost.length > 0;
        const owe =
          outcome === "found"
            ? `In the game you played ${m.san}.`
            : `Possible: ${c.san} was there. In the game you played ${m.san}.`;
        let title: string;
        let why: string;
        let text: string;
        if (!tookBack) {
          title = outcome === "found" ? `You took a free ${what}` : `A free ${what} was there`;
          why =
            `Your ${NAME[c.piece]} on ${c.from} attacks the ${what} on ${c.to}, and no ${Opp} piece can capture on ${c.to} right after. ` +
            (outcome === "found"
              ? `In the game you played ${m.san} and they could not take back immediately.`
              : owe);
          text = `${c.san} takes the ${what}. Nothing ${Opp} has can take back on ${c.to}.`;
        } else if (net >= GAIN) {
          title =
            outcome === "found"
              ? `The trade on ${c.to} won material`
              : `The trade on ${c.to} could have won material`;
          // Pieces traded like for like cancel out of the sentence.
          const won = [...gained];
          const gave = lost.filter((p) => {
            const k = won.indexOf(p);
            return k < 0 || !won.splice(k, 1);
          });
          why =
            `Counting every capture on ${c.to}, ` +
            (gave.length
              ? `taking the ${what} wins ${some(won)} for ${some(gave)}`
              : `the trade leaves you ${some(won)} ahead`) +
            `, and nothing ${Opp} has can take back there. ${owe}`;
          text = `${c.san} takes back the ${what}. Nothing ${Opp} has can take back on ${c.to}, so you come out ahead.`;
        } else {
          title = `You could take back the ${what}`;
          why =
            `${Opp} had just taken your ${NAME[lost[0]!]} on ${c.to}, and nothing ${Opp} has guards the ${what} there. ` +
            (net > 0
              ? "Taking back leaves you a pawn ahead in this exchange. "
              : net === 0
                ? "Taking back makes it an even trade. "
                : "Taking back wins back part of what was lost. ") +
            owe;
          text = `${c.san} takes back the ${what}. Nothing ${Opp} has can take back on ${c.to}.`;
        }
        stake = outcome === "found" ? net : VALUE[c.captured!];
        add({
          concept: "free-piece",
          ply,
          fen: m.before,
          outcome,
          title,
          question: `Which unguarded ${Opp} piece is worth the most and can be taken without an immediate recapture, mate or equal loss?`,
          answers: unique(free.filter((x) => VALUE[x.captured!] === VALUE[c.captured!]).map((x) => x.to)),
          hint: "Go through every enemy piece you attack. For each one, ask what could capture on that square afterwards.",
          why,
          habit: tookBack
            ? "When they take one of your pieces, first ask whether you can take back."
            : "After every enemy move, ask: did that leave anything of theirs unguarded?",
          steps: [{ san: c.san, text, marks: [c.to] }],
        });
        taken = true;
      }
    }

    // 2. Forking check: a check that also wins a piece whatever the reply.
    if (!taken && !decisive) {
      const lines: ForkLine[] = [];
      for (const san of board.moves()) {
        if (!san.endsWith("+") || san.startsWith("K")) continue;
        const c = board.move(san);
        board.undo();
        const l = c.lan === m.lan ? playedFork : forkingCheck(board, c);
        if (l) lines.push(l);
      }
      const found = lines.find((l) => l.check.lan === m.lan);
      const playedBigger = m.captured && VALUE[m.captured] >= 3;
      if (lines.length && (found || !playedBigger)) {
        const l = found ?? lines[0]!;
        stake = VALUE[l.take.captured!];
        const pn = NAME[l.check.piece];
        const tn = NAME[l.take.captured!];
        const king = (() => {
          play(board, l.check);
          const k = kingSquare(board, opp);
          board.undo();
          return k;
        })();
        const inGame = found && next && next.lan === l.reply.lan;
        add({
          concept: "forking-check",
          ply,
          fen: m.before,
          outcome: found ? "found" : "missed",
          title: found ? "Check first, then take" : "A check that wins material",
          question: `Where can you give check and still win material with that piece after every reply?`,
          answers: unique(lines.map((x) => x.check.to)),
          hint: "List your checks. For each one, look at what else the checking piece attacks.",
          why:
            `${l.check.san} attacks the king and the ${tn} on ${l.target}. ${Opp} has to deal with the check first, and every legal answer still leaves the ${tn} to be taken. ` +
            (found
              ? inGame
                ? `In the game you played it and ${Opp} answered ${l.reply.san}.`
                : `In the game you played ${m.san}.`
              : `Possible: ${l.check.san} was there. In the game you played ${m.san}.`),
          habit: "Look at every check, even ones that look harmless. Ask what else that piece hits.",
          steps: [
            {
              san: l.check.san,
              text: `${l.check.san}: one ${pn}, two targets.`,
              marks: [`${l.check.to}${king}`, `${l.check.to}${l.target}`],
            },
            {
              san: l.reply.san,
              text: `${l.reply.san}${inGame ? ", as in the game" : " is one possible answer"}. The check is over, but the ${tn} is still attacked.`,
              marks: [`${l.check.to}${l.target}`],
            },
            {
              san: l.take.san,
              text:
                VALUE[l.take.captured!] > VALUE[l.check.piece]
                  ? `${l.take.san}. Even if the ${pn} is taken back, a ${pn} for a ${tn} is a good trade.`
                  : `${l.take.san}. Nothing can take back on ${l.target}.`,
              marks: [l.target],
            },
          ],
        });
        taken = true;
      }
    }

    const before = new Chess(m.before);
    play(board, m);

    // 3. Pieces the move left to be taken for free.
    if (!decisive && !taken) {
      const loss = freeCaptures(board).filter((c) => {
        if (m.captured && VALUE[m.captured] >= VALUE[c.captured!]) return false; // a trade
        play(board, c);
        const counter = mateInOne(board) || freeCaptures(board, VALUE[c.captured!], false).length > 0;
        board.undo();
        return !counter;
      });
      for (const c of loss) {
        const s = c.to;
        const piece = NAME[c.captured!];
        const took = next && next.from === c.from && next.to === c.to;
        const tookElse = next && next.to === s && next.captured;
        const game =
          took || tookElse
            ? `In the game ${Opp} took it with ${next!.san}.`
            : `Possible: ${Opp} could have played ${c.san}. ${next ? `In the game ${Opp} played ${next.san}.` : "The game ended there."}`;
        const step2 = took ? next! : c;
        const second = {
          san: step2.san,
          text: `${step2.san}. Nothing of yours can take back on ${s}.`,
          marks: [s],
        };
        let concept: string | null = null;
        let insight: Omit<Insight, "concept" | "ply" | "fen" | "outcome" | "steps"> | null = null;
        let firstMarks: string[] = [];
        if (s === m.to) {
          const watchers = unique(
            board
              .moves({ verbose: true })
              .filter((x) => x.to === s && x.captured)
              .map((x) => x.from),
          );
          concept = "moved-into-attack";
          firstMarks = watchers.map((w) => `!${w}${s}`);
          insight = {
            title: `The ${piece} landed where it could be taken`,
            question: `Which ${Opp} piece could take on ${s} if your ${piece} went there?`,
            answers: watchers,
            hint: `Before you move, trace every ${Opp} piece's lines to ${s}.`,
            why: `${m.san} put your ${piece} on ${s}, where the ${NAME[c.piece]} on ${c.from} attacks it and nothing of yours guards it. ${game}`,
            habit: "Before letting go of a piece, check who attacks its new square and who defends it.",
          };
        } else if (s !== m.to && before.attackers(s, color).includes(m.from)) {
          const guarded = before
            .board()
            .flat()
            .filter((p) => p && p.color === color && p.type !== "k" && p.type !== "p")
            .map((p) => p!.square)
            .filter((q) => before.attackers(q, color).includes(m.from));
          concept = "abandoned-guard";
          firstMarks = [`!${c.from}${s}`];
          insight = {
            title: `Moving the ${NAME[m.piece]} dropped the guard on ${s}`,
            question: `Which of your knights, bishops, rooks or queens does the ${NAME[m.piece]} on ${m.from} guard?`,
            answers: guarded.includes(s) ? guarded : [...guarded, s],
            hint: "Before moving a piece, look at what it is guarding right now.",
            why: `The ${NAME[m.piece]} on ${m.from} was guarding your ${piece} on ${s}. After ${m.san}, the ${NAME[c.piece]} on ${c.from} can take it and nothing can take back. ${game}`,
            habit: 'Ask "what does this piece protect?" before you move it.',
          };
        } else if (s !== m.to && !before.attackers(s, color).length && before.attackers(s, opp).length) {
          concept = "left-hanging";
          firstMarks = [`!${c.from}${s}`];
          insight = {
            title: `Your ${piece} was already under attack`,
            question: `Which of your knights, bishops, rooks or queens is attacked and unguarded?`,
            answers: before
              .board()
              .flat()
              .filter(
                (p) =>
                  p &&
                  p.color === color &&
                  VALUE[p.type] >= 3 &&
                  !before.attackers(p.square, color).length &&
                  before.attackers(p.square, opp).length,
              )
              .map((p) => p!.square),
            hint: "After each enemy move, look at what it now attacks.",
            why: `Before ${m.san}, the ${piece} on ${s} was already attacked with nothing guarding it, and the move did not change that. ${game}`,
            habit: "Each turn, first ask what the last enemy move threatens. Then choose your move.",
          };
        }
        if (concept && insight) {
          stake = VALUE[c.captured!];
          add({
            ...insight,
            concept,
            ply,
            fen: m.before,
            outcome: "missed",
            steps: [
              {
                san: m.san,
                text: `${m.san}, as played in the game.`,
                marks: firstMarks,
              },
              second,
            ],
          });
          taken = true;
          break;
        }
      }
    }

    // 4. Rook files: doubling up or taking a file with no pawns.
    if (!taken && m.piece === "r" && !m.captured && +m.before.split(" ")[5]! >= OPENING && !decisive) {
      const file = m.to[0]!;
      const fresh = m.from[0] !== file;
      const unsafe = freeCaptures(board, 5).some((c) => c.to === m.to);
      const backed = partner(board, m.to, color);
      stake = 0;
      if (!unsafe && backed && !ownPawnOn(board, file, color)) {
        const spots = before
          .moves({ verbose: true, square: m.from })
          .filter((x) => !x.captured)
          .filter((x) => {
            play(before, x);
            const ok = !!partner(before, x.to, color) && !ownPawnOn(before, x.to[0]!, color);
            before.undo();
            return ok;
          })
          .map((x) => x.to);
        add({
          concept: "doubled-rooks",
          ply,
          fen: m.before,
          outcome: "found",
          title: "Two rooks on one file",
          question: `Where can the rook on ${m.from} move without capturing to connect both rooks on a file with no friendly pawns?`,
          answers: unique([m.to, ...spots]),
          hint: "Find a file with your other rook and none of your own pawns on it.",
          why: `In the game you played ${m.san}. The rooks on ${m.to} and ${backed} now protect each other, and none of your pawns block the ${file}-file.`,
          habit: "When one rook has a file, think about bringing the second rook behind it.",
          steps: [
            {
              san: m.san,
              text: `${m.san}: the rooks guard each other along the ${file}-file.`,
              marks: [`${m.to}${backed}`, `${backed}${m.to}`],
            },
          ],
        });
      } else if (!unsafe && fresh && noPawnsOn(board, file)) {
        const spots = before
          .moves({ verbose: true, square: m.from })
          .filter((x) => !x.captured && x.to[0] !== m.from[0] && noPawnsOn(before, x.to[0]!))
          .map((x) => x.to);
        add({
          concept: "rook-open-file",
          ply,
          fen: m.before,
          outcome: "found",
          title: "The rook took a file with no pawns",
          question: `Where can the rook on ${m.from} move sideways without capturing to reach a file with no pawns?`,
          answers: unique([m.to, ...spots]),
          hint: "Look for a file where neither side has a pawn.",
          why: `In the game you played ${m.san}. No pawns stand on the ${file}-file, so nothing of either side's pawns blocks the rook along it.`,
          habit: "Rooks need open lines. When a file empties of pawns, ask whether a rook can use it.",
          steps: [
            {
              san: m.san,
              text: `${m.san}: the ${file}-file has no pawns. Other pieces can still block your rook.`,
              marks: [m.from + m.to, m.to],
            },
          ],
        });
      }
    }
  }
  return rank(out);
}

// At most PER_CONCEPT per concept, chosen after ranking so early finds never crowd out later misses.
export function tactics(moves: Move[], color: Color): Insight[] {
  const count = new Map<string, number>();
  return candidates(moves, color)
    .filter((i) => {
      const n = count.get(i.concept) ?? 0;
      count.set(i.concept, n + 1);
      return n < PER_CONCEPT;
    })
    .map((i) => {
      let drill: DrillStep | undefined;
      try {
        const d = drillFor(i, moves, color);
        drill = d && checked(i.fen, d);
      } catch {
        drill = undefined;
      }
      return drill ? { ...i, drill } : i;
    })
    // Don't silently fall back to grading a square when the tactical proof failed.
    .filter((i) => i.drill || i.concept === "rook-open-file" || i.concept === "doubled-rooks");
}


// Playable lessons. The reader finds the move on the board, sees what the opponent does, and then
// has to keep the material. Every answer that passes the same short count is accepted.
const FOLLOW = 4;
const LESS = "Look for a direct material gain. This exercise only checks short exchanges.";
const STILL = "That still leaves something to be won in a short count of captures. Try again.";

function drillFor(i: Insight, moves: Move[], color: Color): DrillStep | undefined {
  if (i.concept === "free-piece" || i.concept === "forking-check") return gainDrill(i, moves, color);
  if (i.concept === "moved-into-attack" || i.concept === "abandoned-guard" || i.concept === "left-hanging")
    return lossDrill(i, moves, color);
  return undefined;
}

/** A capture in words: what it takes, whether anything can take back, and the count. */
function takeText(c: Count, owner: string) {
  const m = c.move;
  if (c.net >= 100) return m.san + " is checkmate.";
  const after = new Chess(m.after);
  const back = after.moves().some((r) => takesOn(r, m.to));
  const reply = c.firsts[0];
  if (reply) {
    const result = c.net === 0 ? "the trade is even" : "you come out " + c.net + (c.net === 1 ? " point" : " points") + " ahead";
    return m.san + " takes the " + NAME[m.captured!] + ". " + owner +
      (reply.to === m.to ? " can take back with " : " can answer with ") + reply.san +
      ". In the short count, " + result + ".";
  }
  return (
    m.san +
    " takes the " +
    NAME[m.captured!] +
    ". " +
    (back
      ? "Taking back on " + m.to + " would cost " + owner + " more than it wins."
      : "Nothing of " + owner + "’s can take back on " + m.to + ".") +
    (c.net !== VALUE[m.captured!]
      ? " Counting every capture that follows, " + (c.net > 0 ? "you come out " + c.net + (c.net === 1 ? " point" : " points") + " ahead." : "it comes out even.")
      : "")
  );
}

function gainDrill(i: Insight, moves: Move[], color: Color): DrillStep | undefined {
  const m = moves[i.ply]!;
  const me = SIDE[color];
  const them = SIDE[other(color)];
  const b = new Chess(i.fen);
  const all = counted(b);
  const forks = new Map<string, ForkLine>();
  for (const c of all) {
    if (!c.move.san.endsWith("+") || c.move.piece === "k") continue;
    const l = forkingCheck(b, c.move);
    if (l) forks.set(bare(c.move.san), l);
  }
  const line = new Chess(i.fen);
  const steps = i.steps.map((s) => line.move(s.san));
  const fork = i.concept === "forking-check";
  const prize = VALUE[(fork ? steps[2] : steps[0])!.captured!];
  const lesson = all.find((c) => c.move.lan === steps[0]!.lan);
  if (!lesson) return undefined;
  // Multiple pieces may hang. A positive exchange satisfies the question even
  // if another capture looks larger before the opponent has had a turn.
  if (!fork && !reaches(lesson, 1)) return undefined;
  const recapture = !fork && exchange(moves, i.ply, lesson.move).lost.length > 0;
  // An equal-looking exchange can leave a second target hanging. Count the
  // opponent's capture minus our best capture anywhere, not just on that square.
  const follow = new Map<Count, string>();
  if (!fork) for (const c of all) {
    if (!c.move.captured || c.net !== 0 || !c.firsts.length) continue;
    const replies = counted(c.after);
    if (replies.some((r) => r.stalemate || r.net >= VALUE[c.move.captured!])) continue;
    const recapture = replies.find((r) => r.move.lan === c.firsts[0]!.lan);
    const again = recapture?.firsts[0];
    if (recapture && again && again.to !== recapture.move.to)
      follow.set(c, c.move.san + " takes the " + NAME[c.move.captured] + ". If " + them +
        " answers " + recapture.move.san + ", " + again.san + " takes the " + NAME[again.captured!] +
        ". Look for a second target before counting the trade.");
  }
  const answers = all.filter((c) =>
    follow.has(c) || reaches(c, fork ? prize : 1) ||
    (!c.stalemate && !c.mate.length && VALUE[forks.get(bare(c.move.san))?.take.captured ?? "k"] >= prize)
  );
  if (!answers.includes(lesson)) return undefined;
  const order = (c: Count) => (c === lesson ? 0 : c.move.lan === m.lan ? 1 : 2);
  answers.sort((a, z) => order(a) - order(z));
  const own = (san: string) => (bare(san) === bare(m.san) ? " You played it in the game." : "");
  const node = moveStep({
    setup: [],
    source: "game",
    title: "Your game · " + me + " to move",
    question: fork ? "Win material by force. Look at your checks first." : recapture ? "Take back what you can after their capture." : "Find a direct material gain in a short exchange.",
    cue: i.hint,
    miss: LESS,
    answers,
    all,
    them,
    played: m.san,
    sound: (c) =>
      c.move.captured
        ? "That takes the " + NAME[c.move.captured] + ". Look for a gain in the short exchange."
        : c.move.san.endsWith("+")
          ? "That gives check. Look for an immediate gain or a fork here."
          : bare(c.move.san) === bare(m.san)
            ? "That keeps your material but wins nothing in a short count of captures."
            : null,
    explain: (c) => {
      const more = follow.get(c);
      if (more) return { text: more + own(c.move.san), marks: [c.move.to] };
      const l = forks.get(bare(c.move.san));
      if (l && c.net < 100) {
        play(b, l.check);
        const king = kingSquare(b, other(color));
        b.undo();
        const tn = NAME[l.take.captured!];
        return {
          text:
            c.move.san + " checks the king on " + king + " and attacks the " + tn + " on " + l.target + ". " +
            them + " must answer the check, and every legal answer leaves the " + tn + " to be taken." + own(c.move.san),
          marks: [l.check.to + king, l.check.to + l.target],
        };
      }
      if (c.move.captured || c.net >= 100) return { text: takeText(c, them) + own(c.move.san), marks: [c.move.to] };
      return { text: c.move.san + " wins material in a short count of captures." + own(c.move.san), marks: [c.move.from + c.move.to] };
    },
  });
  const next: Record<string, DrillStep> = {};
  for (const c of answers.slice(0, FOLLOW)) {
    const l = forks.get(bare(c.move.san));
    const step = l ? forkStep(i, moves, color, l) : c.move.captured ? keepStep(i, moves, color, c) : undefined;
    if (step) next[bare(c.move.san)] = step;
  }
  if (Object.keys(next).length) node.next = next;
  return node;
}

/** After the check and their reply, collect what the check attacked. */
function forkStep(i: Insight, moves: Move[], color: Color, l: ForkLine): DrillStep | undefined {
  const them = SIDE[other(color)];
  const inGame = l.check.lan === moves[i.ply]!.lan && moves[i.ply + 1];
  const pos = new Chess(i.fen);
  play(pos, l.check);
  const reply = play(pos, inGame ? moves[i.ply + 1]! : l.reply);
  const all = counted(pos);
  const take = all.find((c) => c.move.from === l.check.to && c.move.to === l.target);
  if (!take || take.net <= 0) return undefined;
  const answers = all.filter((c) => reaches(c, take.net)).sort((a, z) => Number(z === take) - Number(a === take));
  const later = inGame ? moves[i.ply + 2] : undefined;
  const tn = NAME[l.take.captured!];
  return moveStep({
    setup: [l.check.san, reply.san],
    source: inGame ? "game" : "possible",
    title: inGame ? "Your game · after " + reply.san : "Possible line",
    question: inGame
      ? them + " answered the check with " + reply.san + ". Now win the material."
      : "Suppose " + them + " answers " + reply.san + ". Now win the material.",
    cue: "Your " + NAME[l.check.piece] + " on " + l.check.to + " still attacks the " + tn + " on " + l.target + ".",
    miss: LESS,
    answers,
    all,
    them,
    played: later?.san ?? null,
    explain: (c) => ({
      text:
        (c.move.captured || c.net >= 100
          ? takeText(c, them)
          : c.move.san + " wins material in a short count of captures.") +
        (later && bare(later.san) === bare(c.move.san) ? " You played it in the game." : ""),
      marks: [c.move.to],
    }),
    verifyReply: true,
  });
}

/** After the capture, their most dangerous quiet reply. Keep the extra material. */
function keepStep(i: Insight, moves: Move[], color: Color, cap: Count): DrillStep | undefined {
  const them = SIDE[other(color)];
  const inGame = cap.move.lan === moves[i.ply]!.lan ? moves[i.ply + 1] : undefined;
  const after = new Chess(cap.move.after);
  let pick: { reply: Move; pos: Chess; hit: ReturnType<typeof threat> } | null = null;
  for (const reply of inGame ? [inGame] : after.moves({ verbose: true })) {
    const pos = new Chess(reply.after);
    if (pos.isGameOver()) continue;
    const hit = threat(pos);
    if (!inGame && (!hit || hit.gain < 3)) continue;
    if (!pick || (hit?.gain ?? 0) > (pick.hit?.gain ?? 0)) pick = { reply, pos, hit };
  }
  if (!pick || (!pick.hit && !pick.pos.isCheck())) return undefined;
  const { reply, pos, hit } = pick;
  const all = counted(pos);
  const answers = strongest(all.filter((c) => reaches(c, 0)), hit?.square);
  if (!answers.length || answers.length === all.length) return undefined;
  const later = inGame ? moves[i.ply + 2] : undefined;
  return moveStep({
    setup: [cap.move.san, reply.san],
    source: inGame ? "game" : "possible",
    title: inGame ? "Your game · after " + reply.san : "Possible line",
    question: (inGame ? them + " answered " : "Suppose " + them + " answers ") + reply.san + (exchange(moves, i.ply, cap.move).lost.length ? ". Protect what you have left." : ". Keep the extra material."),
    cue: hit
      ? "Your " + NAME[hit.type] + " on " + hit.square + " can be won now. Move it, guard it, or take something first."
      : "You are in check. Find the answer that leaves nothing to be won.",
    miss: STILL,
    answers,
    all,
    them,
    played: later?.san ?? null,
    explain: (c) => ({
      text:
        keepText(c, pos, hit?.square ?? null, them) +
        (later && bare(later.san) === bare(c.move.san) ? " You played it in the game." : ""),
      marks: [c.move.from + c.move.to],
    }),
    verifyReply: true,
  });
}

function piecesNearPromotion(pos: Chess, side: Color) {
  return pos.board()[side === "w" ? 1 : 6]!.some((p) => p?.color === side && p.type === "p");
}

/** Notice the problem, take the piece as the opponent, then find a move that keeps everything. */
function lossDrill(i: Insight, moves: Move[], color: Color): DrillStep | undefined {
  const m = moves[i.ply]!;
  const reply = moves[i.ply + 1];
  const me = SIDE[color];
  const them = SIDE[other(color)];
  const b = new Chess(i.fen);
  const after = new Chess(m.after);
  const capture = new Chess(m.after).move(i.steps[1]!.san);
  const s = capture.to;
  const piece = NAME[capture.captured!];

  const explain: DrillStep["explain"] = {};
  for (const q of i.answers) {
    if (i.concept === "moved-into-attack") {
      explain[q] = {
        text:
          "The " + NAME[b.get(q)!.type] + " on " + q + " reaches " + s + ". Once your " + piece +
          " lands there, nothing of yours can take back.",
        marks: ["!" + q + s],
      };
    } else if (i.concept === "abandoned-guard") {
      explain[q] = {
        text:
          "The " + NAME[m.piece] + " on " + m.from + " guards your " + NAME[b.get(q)!.type] + " on " + q + "." +
          (q === s ? " After " + m.san + ", nothing else guards it." : ""),
        marks: [m.from + q],
      };
    } else {
      const by = b.attackers(q, other(color));
      explain[q] = {
        text:
          "Your " + NAME[b.get(q)!.type] + " on " + q + " is attacked by the " + NAME[b.get(by[0]!)!.type] +
          " on " + by[0] + ", and nothing of yours guards it.",
        marks: by.map((a) => "!" + a + q),
      };
    }
  }
  if (Object.keys(explain).length !== new Set(i.answers).size) return undefined;

  // Their move: the reader plays the opponent and takes what was left.
  const all = counted(b);
  if (b.isCheck() && !all.some((c) => reaches(c, 0))) return undefined;
  // A sacrifice to stop imminent promotion needs a race analysis.
  if (piecesNearPromotion(b, other(color))) return undefined;
  const allTake = counted(after);
  const ref = allTake.find((c) => c.move.lan === capture.lan);
  if (!ref || ref.net <= 0) return undefined;
  const takes = allTake.filter((c) => reaches(c, ref.net)).sort((a, z) => Number(z === ref) - Number(a === ref));
  // An actual forcing check may be stronger than collecting the loose piece.
  if (reply?.san.endsWith("+") && !takes.some((c) => c.move.lan === reply.lan)) return undefined;
  const punish = moveStep({
    setup: [m.san],
    source: "game",
    title: "Your game · after " + m.san,
    question: "Play as " + them + ". What does " + m.san + " allow?",
    cue: "Look at " + s + ". What guards it now?",
    miss: LESS,
    answers: takes,
    all: allTake,
    them: me,
    played: null,
    explain: (c) => ({
      text:
        (c.move.captured || c.net >= 100 ? takeText(c, me) : c.move.san + " wins material in a short count of captures.") +
        (reply
          ? bare(reply.san) === bare(c.move.san)
            ? " " + them + " played it in the game."
            : " In the game " + them + " played " + reply.san + "."
          : " The game ended there."),
      marks: [c.move.to],
    }),
  });

  // Back to your move: anything that keeps all material counts.
  const safe = strongest(all.filter((c) => reaches(c, 0)), i.concept === "left-hanging" ? s : m.from);
  if (safe.length && safe.length < all.length && !safe.some((c) => c.move.lan === m.lan)) {
    const keep = moveStep({
      setup: [],
      source: "game",
      title: "Your game · " + me + " to move",
      question:
        i.concept === "left-hanging"
          ? "Back to your move. Keep the " + piece + " on " + s + "."
          : "Back to your move. Find a move that leaves nothing to be won.",
      cue:
        i.concept === "left-hanging"
          ? "Move it, guard it, or block the attack."
          : i.concept === "moved-into-attack"
            ? "Your " + NAME[m.piece] + " can still move, just not to " + s + "."
            : "Keep the guard on " + s + ", or move the " + piece + " first.",
      miss: STILL,
      answers: safe,
      all,
      them,
      played: m.san,
      explain: (c) => ({
        text: keepText(c, b, i.concept === "left-hanging" ? s : null, them),
        marks: [c.move.from + c.move.to],
      }),
      verifyReply: true,
    });
    punish.next = Object.fromEntries(takes.map((c) => [bare(c.move.san), keep]));
  }

  return {
    setup: [],
    source: "game",
    title: "Your game · " + me + " to move",
    decision: { kind: "square", question: i.question, cue: i.hint, miss: "Not that square. Try again.", answers: i.answers },
    explain,
    next: Object.fromEntries(i.answers.map((q) => [q, punish])),
  };
}

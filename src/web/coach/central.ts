import { Chess, type Color, type Move, type PieceSymbol, type Square } from "chess.js";
import type { Branch, MoveDecision } from "./decision.ts";
import type { DrillStep, Insight } from "./insight.ts";

// Central counterplay while the player pushes a wing pawn (London-type set-ups).
// Engine-free and conservative: a strike counts only when it is a legal central pawn push that
// creates a new capture threat worth more than a pawn, and the pushed pawn cannot simply be won.
// A reply counts as sound when a short count of captures, one square at a time, finds no material
// loss for the player and no mate in one. This is evidence for "keeps material", never for "best".

const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NAME: Record<PieceSymbol, string> = {
  p: "pawn",
  n: "knight",
  b: "bishop",
  r: "rook",
  q: "queen",
  k: "king",
};
const SIDE: Record<Color, string> = { w: "White", b: "Black" };
const other = (c: Color): Color => (c === "w" ? "b" : "w");
const bare = (san: string) => san.replace(/[+#]+$/, "");
const LAST_PLY = 55;
const SETUP_PLY = 23;
/** Below this net gain a threat is a pawn trade, not a hit on a piece. */
const REAL = 2;

/** Pieces of `c`, with their squares. */
function pieces(b: Chess, c: Color) {
  const out: { square: Square; type: PieceSymbol }[] = [];
  for (const row of b.board())
    for (const p of row) if (p && p.color === c) out.push({ square: p.square, type: p.type });
  return out;
}
function material(b: Chess, c: Color) {
  let sum = 0;
  for (const row of b.board()) for (const p of row) if (p) sum += (p.color === c ? 1 : -1) * VALUE[p.type];
  return sum;
}

/** Legal captures on `sq` for the side to move, cheapest attacker first. */
function capturesOn(b: Chess, sq: Square): Move[] {
  const out: Move[] = [];
  const target = b.get(sq);
  if (!target || target.color === b.turn()) return out;
  for (const from of b.attackers(sq, b.turn())) {
    try {
      const m = b.move({ from, to: sq, promotion: "q" });
      b.undo();
      out.push(m);
    } catch {
      /* Pinned or the king would be in check. */
    }
  }
  return out.sort((a, z) => VALUE[a.piece] - VALUE[z.piece]);
}

/**
 * Net material the side to move wins by starting captures on `sq` and stopping when it suits,
 * with the opponent free to recapture or stop. Legal moves only, so pins and x-rays count.
 */
export function exchange(b: Chess, sq: Square, depth = 0): number {
  if (depth > 12) return 0;
  const target = b.get(sq);
  if (!target || target.color === b.turn()) return 0;
  let best = 0;
  for (const move of capturesOn(b, sq)) {
    best = Math.max(best, captureGain(b, move, depth));
    if (best === VALUE[target.type] && !move.promotion) break;
  }
  return best;
}

function captureGain(b: Chess, move: Move, depth = 0) {
  b.move(move);
  const promoted = move.promotion ? VALUE[move.promotion] - VALUE.p : 0;
  const gain = VALUE[move.captured!] + promoted - exchange(b, move.to, depth + 1);
  b.undo();
  return gain;
}

/** The same position with the other side to move. Null when that side is in check. */
function passed(b: Chess) {
  if (b.isCheck()) return null;
  const parts = b.fen().split(" ");
  parts[1] = parts[1] === "w" ? "b" : "w";
  parts[3] = "-";
  try {
    const flipped = new Chess(parts.join(" "));
    return flipped.isCheck() ? null : flipped;
  } catch {
    return null;
  }
}

/** For the side to move: each enemy square whose capture wins at least `min` points net. */
function threats(b: Chess, min: number) {
  const out = new Map<Square, number>();
  for (const p of pieces(b, other(b.turn()))) {
    if (p.type === "k") continue;
    const gain = exchange(b, p.square);
    if (gain >= min) out.set(p.square, gain);
  }
  return out;
}

/** The best net gain of a capture for the side to move, and the first moves that achieve it. */
function bestCapture(b: Chess) {
  let best = 0;
  let firsts: Move[] = [];
  for (const p of pieces(b, other(b.turn()))) {
    if (p.type === "k") continue;
    for (const opening of capturesOn(b, p.square)) {
      const gain = captureGain(b, opening);
      if (gain <= 0) continue;
      if (gain > best) [best, firsts] = [gain, [opening]];
      else if (gain === best) firsts.push(opening);
    }
  }
  return { gain: best, firsts };
}

const mateInOne = (b: Chess) => b.moves().filter((s) => s.endsWith("#"));

export interface Strike {
  move: Move;
  /** Pieces the strike newly threatens, by square, with the net gain of taking each. */
  targets: { square: Square; type: PieceSymbol; gain: number }[];
}

/** Central pawn pushes (c, d, e files) for the side to move that create a real new threat. */
export function strikes(b: Chess): Strike[] {
  const mover = b.turn();
  const victim = other(mover);
  // Material already loose before the strike would blur "keep your material". Skip those positions.
  if (bestCapture(b).gain > 0) return [];
  const before = threats(b, REAL);
  const out: Strike[] = [];
  for (const m of b.moves({ verbose: true })) {
    if (m.piece !== "p" || m.captured || m.promotion || !/^[cde]/.test(m.from)) continue;
    const after = new Chess(m.after);
    if (after.isCheck() || mateInOne(after).length) continue;
    // A pushed pawn the opponent simply wins is a loss, not counterplay.
    if (exchange(after, m.to as Square) > 0) continue;
    const pass = passed(after);
    if (!pass) continue;
    const now = threats(pass, REAL);
    const targets = [...now]
      .filter(
        ([sq, gain]) =>
          gain > (before.get(sq) ?? 0) &&
          capturesOn(pass, sq).some((c) => c.from === m.to && captureGain(pass, c) >= REAL),
      )
      .map(([square, gain]) => ({ square, type: after.get(square)!.type, gain }))
      .filter((t) => t.type !== "p")
      .sort((a, z) => z.gain - a.gain);
    if (targets.length && targets.every((t) => after.get(t.square)?.color === victim))
      out.push({ move: m, targets });
  }
  return out.sort((a, z) => z.targets[0]!.gain - a.targets[0]!.gain);
}

export interface Reply {
  move: Move;
  sound: boolean;
  /** For an unsound reply: what the opponent can do next. */
  punish?: { gain: number; firsts: Move[]; mate: string[] };
}

const counted = new Map<string, Reply[]>();
/** Every legal reply, checked by a short count of captures and mate in one. */
export function replies(b: Chess): Reply[] {
  const key = b.fen();
  const hit = counted.get(key);
  if (hit) return hit;
  if (counted.size > 64) counted.clear();
  const out = count(b);
  counted.set(key, out);
  return out;
}
function count(b: Chess): Reply[] {
  const me = b.turn();
  const base = material(b, me);
  return b.moves({ verbose: true }).map((move) => {
    const after = new Chess(move.after);
    const mate = mateInOne(after);
    const best = bestCapture(after);
    const net = material(after, me) - best.gain - base;
    const sound = !mate.length && net >= 0;
    return sound ? { move, sound } : { move, sound, punish: { gain: -net, firsts: best.firsts, mate } };
  });
}

/** Squares of `c`'s pieces that guard `sq`, for guard links on the board. */
function guards(b: Chess, sq: Square, c: Color) {
  return b.attackers(sq, c);
}

const SOUND = (mover: string) => " In a short count of captures, " + mover + " wins no material next. ";
function points(n: number) {
  return n + (n === 1 ? " point" : " points");
}
const describe = (t: { square: Square; type: PieceSymbol }) => NAME[t.type] + " on " + t.square;
function list(xs: string[]) {
  return xs.length < 2 ? (xs[0] ?? "") : xs.slice(0, -1).join(", ") + " and " + xs.at(-1);
}

/** What a sound reply does about the strike, in plain words. Only facts read off the board. */
function replyText(r: Reply, s: Strike, b: Chess) {
  const m = r.move;
  const hit = s.targets.find((t) => t.square === m.from);
  if (m.to === s.move.to && m.captured === "p") return m.san + " takes the pawn that made the threat.";
  if (hit && m.captured)
    return (
      m.san +
      " moves the " +
      NAME[hit.type] +
      " out of the pawn’s reach and takes the " +
      NAME[m.captured] +
      " on " +
      m.to +
      "."
    );
  if (hit) return m.san + " moves the " + NAME[hit.type] + " out of the pawn’s reach.";
  if (m.captured) return m.san + " takes material first.";
  if (b.isCheck()) return m.san + " gives check first.";
  return m.san + " keeps every piece safe from the pawn’s capture.";
}

/** Sound replies, the most direct answers to the strike first: take the pawn, then move the target. */
function soundFirst(all: Reply[], s: Strike) {
  const order = (r: Reply) =>
    r.move.to === s.move.to
      ? 0
      : s.targets.some((t) => t.square === r.move.from)
        ? 1
        : r.move.captured
          ? 2
          : 3;
  return all.filter((r) => r.sound).sort((a, z) => order(a) - order(z));
}

/** The Black half of the lesson: find the strike. Each found strike leads to its own White half. */
function drill(
  pos: Chess,
  found: Strike[],
  gameStrike: string | null,
  gameReply: string | null,
  setup: string[],
  previous: Strike[],
  recordedReply: string | undefined,
) {
  const mover = SIDE[pos.turn()];
  const owner = SIDE[other(pos.turn())];
  const explain: DrillStep["explain"] = {};
  const next: Record<string, DrillStep> = {};
  const branchesFor = (after: Chess, key: string): DrillStep => {
    const all = replies(after);
    const sound = soundFirst(all, found.find((x) => bare(x.move.san) === key)!);
    const s = found.find((x) => bare(x.move.san) === key)!;
    const main = s.targets[0]!;
    const replyNotes: Record<string, string> = {};
    const branches: Record<string, Branch> = {};
    for (const r of all) {
      if (r.sound || !r.punish) continue;
      const k = bare(r.move.san);
      const p = r.punish;
      if (p.mate.length) {
        replyNotes[k] = r.move.san + " allows mate in one. Look again at what " + mover + " can do.";
        branches[k] = {
          label: "Play " + mover + "’s reply",
          setup: r.move.san,
          ask: "Play as " + mover + ". Finish the game.",
          answers: p.mate,
          explain: "That is checkmate. Check every forcing reply before you answer a threat.",
        };
        continue;
      }
      const first = p.firsts[0]!;
      const victim = { square: first.to as Square, type: first.captured! };
      replyNotes[k] =
        (p.firsts.some((m) => bare(m.san) === k) ? "That move" : r.move.san) +
        (victim.square === main.square && first.piece === "p"
          ? " leaves the " + describe(victim) + " where the pawn can still take it."
          : " leaves the " + describe(victim) + " to be won.");
      branches[k] = {
        label: "Play " + mover + "’s reply",
        setup: r.move.san,
        ask: "Play as " + mover + ". What can you win now?",
        answers: p.firsts.map((m) => m.san),
        explain: mover + " gains " + points(p.gain) + " in this exchange. This counts captures only.",
        marks: "",
      };
    }
    const answers = sound.map((r) => r.move.san);
    const replyExplain: DrillStep["explain"] = {};
    const followups: Record<string, DrillStep> = {};
    for (const r of sound) {
      const shown = new Chess(after.fen());
      shown.move(r.move.san);
      const recaptures = r.move.to === s.move.to ? capturesOn(shown, r.move.to) : [];
      const defenders = guards(shown, r.move.to, other(pos.turn()));
      // A replacement pawn can revive the same threat even after a capture.
      const repeats = recaptures.filter((c) => {
        if (c.piece !== "p") return false;
        const again = passed(new Chess(c.after));
        return again && capturesOn(again, main.square).some((x) => x.from === c.to);
      });
      if (repeats.length) {
        const recorded = gameStrike === key && gameReply === r.move.san;
        followups[bare(r.move.san)] = {
          setup: [...setup, s.move.san, r.move.san],
          source: recorded ? "game" : "possible",
          title: "One more turn",
          decision: {
            kind: "move",
            question: "Play as " + mover + ". Which recapture attacks the " + NAME[main.type] + " again?",
            cue: "Imagine a new pawn on " + r.move.to + ". Look one diagonal step ahead.",
            answers: repeats.map((c) => c.san),
            replies: Object.fromEntries(
              recaptures
                .filter((c) => !repeats.includes(c))
                .map((c) => [
                  bare(c.san),
                  c.san + " takes back, but look for a pawn that renews the attack.",
                ]),
            ),
          },
          explain: Object.fromEntries(
            repeats.map((c) => [
              bare(c.san),
              {
                text:
                  c.san +
                  " puts another pawn on " +
                  c.to +
                  ". It attacks " +
                  owner +
                  "’s " +
                  describe(main) +
                  " again. Before trading, picture the piece that will replace the one you take.",
                marks: ["!" + c.to + main.square],
              },
            ]),
          ),
        };
      }
      const links = recaptures.length
        ? " " +
          mover +
          " can take back from " +
          list(recaptures.map((c) => c.from)) +
          "." +
          (defenders.length
            ? " " + list(defenders) + (defenders.length === 1 ? " guards " : " guard ") + r.move.to + "."
            : "")
        : "";
      replyExplain[bare(r.move.san)] = {
        text:
          replyText(r, s, shown) +
          (links || SOUND(mover).trimEnd()) +
          (gameReply && gameStrike === key
            ? bare(gameReply) === bare(r.move.san)
              ? " You played it in the game."
              : " In the game you played " + gameReply + "."
            : ""),
        marks: [...recaptures.map((c) => "!" + c.from + c.to), ...defenders.map((g) => g + r.move.to)],
      };
    }
    const decision: MoveDecision = {
      kind: "move",
      question: "Play as " + owner + ". Stop an immediate loss after " + s.move.san + ".",
      cue:
        "The pawn on " +
        s.move.to +
        " hits your " +
        describe(main) +
        ". Move it, take the pawn if the trade is safe, or take something bigger first.",
      miss: "Check what the new pawn attacks before you move.",
      answers,
      replies: replyNotes,
      branches,
    };
    return {
      verifyReply: true,
      setup: [...setup, s.move.san],
      source: gameStrike === key ? "game" : "possible",
      title:
        (gameStrike === key ? "In your game " + mover + " played " : "If " + mover + " plays ") + s.move.san,
      decision,
      explain: replyExplain,
      next: followups,
    };
  };
  for (const s of found) {
    const key = bare(s.move.san);
    const after = new Chess(pos.fen());
    after.move(s.move.san);
    const hits = s.targets.map((t) => {
      const g = guards(after, t.square, other(pos.turn()));
      return owner + "’s " + describe(t) + (g.length ? " (guarded, but worth more than a pawn)" : "");
    });
    const existed = previous.some(
      (prior) =>
        prior.move.lan === s.move.lan &&
        prior.targets.some((t) => s.targets.some((hit) => t.square === hit.square)),
    );
    explain[key] = {
      text:
        s.move.san +
        " hits " +
        list(hits) +
        ". " +
        (existed ? "That idea was already there before " + setup[0] + ". " : "") +
        (gameStrike === key
          ? mover + " played it in your game."
          : recordedReply
            ? mover + " actually played " + recordedReply + "."
            : "The game ended before a reply."),
      marks: [
        ...s.targets.map((t) => "!" + s.move.to + t.square),
        ...s.targets.flatMap((t) => guards(after, t.square, other(pos.turn())).map((g) => g + t.square)),
      ],
    };
    if (replies(after).some((r) => r.sound)) next[key] = branchesFor(after, key);
  }
  const pushes: Record<string, string> = {};
  for (const m of pos.moves({ verbose: true })) {
    const k = bare(m.san);
    if (m.piece !== "p" || explain[k] || !/^[cde]/.test(m.from)) continue;
    const after = new Chess(m.after);
    pushes[k] =
      m.san +
      (m.captured
        ? " is a capture. Look for a push that attacks a piece."
        : exchange(after, m.to as Square) > 0
          ? " can simply be taken. Find a push the pawn survives."
          : " doesn’t give the pawn a winning capture here.");
  }
  const step: DrillStep = {
    setup,
    verifyReply: true,
    source: "game",
    title: "Your game · " + mover + " to move",
    decision: {
      kind: "move",
      question: "Play as " + mover + ". Push a centre pawn that hits a " + owner + " piece.",
      cue: "Look at the pawns on the c, d and e files. Which one can step forward and attack a piece?",
      miss: "Try a pawn on the c, d or e file.",
      answers: found.map((s) => s.move.san),
      replies: pushes,
    },
    explain,
    next,
  };
  return step;
}

/** One lesson per wing push, at most two per game. */
export function centralBreaks(moves: Move[], color: Color): Insight[] {
  const out: Insight[] = [];
  const home = color === "w" ? { bishop: "f4", pawn: "d4" } : { bishop: "f5", pawn: "d5" };
  let london = false;
  for (const [ply, m] of moves.entries()) {
    if (ply > LAST_PLY || out.length >= 2) break;
    if (m.color !== color) continue;
    const before = new Chess(m.before);
    if (
      ply < SETUP_PLY &&
      before.get(home.bishop as Square)?.type === "b" &&
      before.get(home.bishop as Square)?.color === color &&
      before.get(home.pawn as Square)?.type === "p" &&
      before.get(home.pawn as Square)?.color === color
    )
      london = true;
    if (!london || m.piece !== "p" || m.captured || !/^[gh]/.test(m.from)) continue;
    if (color === "w" ? +m.to[1]! < 4 : +m.to[1]! > 5) continue;
    const pos = new Chess(m.after);
    const found = strikes(pos);
    if (!found.length) continue;
    const reply = moves[ply + 1];
    const gameStrike = reply && found.some((s) => s.move.san === reply.san) ? bare(reply.san) : null;
    const main = (gameStrike && found.find((s) => bare(s.move.san) === gameStrike)) || found[0]!;
    const response = gameStrike ? (moves[ply + 2]?.san ?? null) : null;
    const prior = passed(before);
    const step = drill(pos, found, gameStrike, response, [m.san], prior ? strikes(prior) : [], reply?.san);
    const after = new Chess(pos.fen());
    after.move(main.move.san);
    const sound = soundFirst(replies(after), main);
    if (!sound.length) continue;
    // The shown reply is the game move when it passes the count, otherwise the first that does.
    const shown = sound.find((r) => response && bare(r.move.san) === bare(response)) ?? sound[0]!;
    const mover = SIDE[other(color)];
    const target = main.targets[0]!;
    const replyStep = step.next![bare(main.move.san)]!;
    out.push({
      concept: "central-break",
      ply,
      fen: m.before,
      title: "Watch the centre",
      question: "After " + m.san + ", which centre pawn can hit one of your pieces?",
      answers: found.map((s) => s.move.to as Square),
      hint: step.decision.cue,
      why:
        step.explain[bare(main.move.san)]!.text +
        " This exercise tests what the pawn attacks, not whether " +
        m.san +
        " was a mistake.",
      habit:
        "Before pushing, can a pawn chase a piece? Can you take it, or move somewhere safe? If your king is on the other wing, check that side too.",
      steps: [
        { san: m.san, text: "In your game you pushed " + m.san + ".", marks: [m.from + m.to] },
        {
          san: main.move.san,
          text:
            (gameStrike ? "In your game " + mover + " answered " : "Possible: " + mover + " could answer ") +
            main.move.san +
            ", hitting your " +
            describe(target) +
            ".",
          marks: step.explain[bare(main.move.san)]!.marks,
        },
        {
          san: shown.move.san,
          text:
            (response && bare(response) === bare(shown.move.san) && gameStrike
              ? "In your game you answered " + shown.move.san + ". "
              : "Possible reply: " + shown.move.san + ". ") +
            replyText(shown, main, new Chess(shown.move.after)) +
            SOUND(mover).trimEnd(),
          marks: [shown.move.from + shown.move.to, ...replyStep.explain[bare(shown.move.san)]!.marks],
        },
      ],
      outcome: "example",
      drill: step,
    });
  }
  return out;
}

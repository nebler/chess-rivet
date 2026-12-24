import { Chess, type Move, type Square } from "chess.js";
import { Stage, wait } from "../analysis/shared/stage.ts";
import { button, el } from "../games/dom.ts";
import { actions, lessonHead, revealBoard, setMeta } from "./GuideView.ts";
import { askOnBoard, showPosition } from "./DecisionView.ts";
import { headline, unaided, type Attempt, type MoveDecision } from "./decision.ts";
import {
  box,
  coachMove,
  defend,
  grade,
  judgeAim,
  kqk,
  kqkTable,
  mateIn,
  playable,
  starts,
  stops,
  traps,
  type Graded,
  type Stop,
} from "./conversion.ts";
import "./conversion.css";

// Win with king and queen: the box method, one idea per stop, then a full game against the most
// stubborn defence. Practice only. A stalemate or a lost queen is taken
// back with the reason, so the reader can try again in the same position.

const STALEMATE = "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1";
const MATE = "7k/6Q1/6K1/8/8/8/8/8 b - - 0 1";
/** Exercise length, measured in learner moves from the start of practice. */
const LIMIT = 50;

const bare = (san: string) => san.replace(/[+#]+$/, "");
const side = (fen: string) => (new Chess(fen).turn() === "w" ? "White" : "Black");
const word = (n: number, one: string, many = one + "s") => n + " " + (n === 1 ? one : many);
function box_(cls: string, ...children: (Node | string)[]) {
  const d = el("div", ...children);
  d.className = cls;
  return d;
}
function primary(label: string, action: () => void) {
  const b = button(label, action);
  b.className = "button-primary";
  return b;
}
function quiet(label: string, action: () => void) {
  const b = button(label, action);
  b.classList.add("quiet");
  return b;
}

export interface ConversionOptions {
  /** Leaves the lesson. */
  back: () => void;
  /** The back button's text, e.g. "Coach". */
  backLabel?: string;
  onMate?: (start: string, moves: number, clean: boolean) => void;
  practiceStart?: string;
  /**
   * A King and queen against king position from the player's own game. When the side with the
   * queen is to move and has a forced mate, practice starts there first.
   */
  start?: string;
  /** Open at a stop: 0 conditions, 1 to 4 the method, 5 the practice game. */
  at?: number;
}

/** Can this position be played out in the practice game? Exactly king and queen against king. */
export const canPlayOut = (fen: string) => playable(fen);

/**
 * The king and queen teaching path. Returns the nodes to show in place of the Coach home: a
 * header and the board with its panel. The path keeps its own first tries and reports completed practice games.
 */
export function conversionLesson(o: ConversionOptions): Node[] {
  kqkTable();
  const own = o.start && playable(o.start) ? o.start : null;
  let bottom: "white" | "black" = "white";
  let board = new Stage(bottom, { coords: true });
  const meta = el("div");
  const head = lessonHead(button("‹ " + (o.backLabel ?? "Guides"), o.back), el("h2", "Win with king and queen"), meta, "cs-guide-head");
  const legend = box_("cs-key cs-kq-key");
  const position = box_("cs-position", board.el, legend);
  const panel = box_("cs-panel");
  panel.setAttribute("aria-live", "polite");
  const path = el("ol");
  path.className = "cs-kq-path";
  path.setAttribute("aria-label", "Steps");
  const area = box_("cs-play cs-guide cs-kq", position, box_("cs-kq-side", path, panel));
  const names = ["Mate or stalemate", ...stops.map((s) => s.title), "Play it out"];
  const shorts = ["Start", ...stops.map((s) => s.short), "Play"];
  /** First try at each method stop, by round: true only for a correct first move with no hint. */
  const firsts = new Map<string, boolean[]>();
  const completed = new Set<number>();
  let current = 0;
  // Bumped on every new screen, so a reply still animating never lands on a later board.
  let epoch = 0;
  const live = (e: number) => e === epoch && board.el.isConnected;

  function nav(i: number) {
    current = i;
    path.replaceChildren(
      ...names.map((n, k) => {
        const result = k >= 1 && k <= stops.length ? firsts.get(stops[k - 1]!.id) : undefined;
        const b = button("", () => go(k));
        b.append(el("b", completed.has(k) ? "✓" : String(k + 1)), el("span", shorts[k]!));
        b.title = n;
        b.setAttribute("aria-label", "Step " + (k + 1) + ": " + n + (completed.has(k) ? ", complete" : "") + (result ? ", first tries " + result.filter(Boolean).length + " of " + result.length : ""));
        if (k === i) {
          b.setAttribute("aria-current", "step");
          b.disabled = true;
        }
        if (completed.has(k)) b.dataset.done = result?.includes(false) ? "tried" : "clean";
        return el("li", b);
      }),
    );
  }
  function go(i: number) {
    epoch++;
    nav(i);
    if (i === 0) return conditions(false);
    if (i <= stops.length) return stop(stops[i - 1]!, 0, stops[i - 1]!.fen);
    return practice(own ?? o.practiceStart ?? starts[0]!, !!own);
  }
  function frame(fen: string, label: string, shade = true, last?: Move) {
    const orientation = kqk(fen)?.strong === "b" ? "black" : "white";
    if (bottom !== orientation) {
      bottom = orientation;
      const next = new Stage(bottom, { coords: true });
      board.el.replaceWith(next.el);
      board = next;
    }
    const cells = shade ? box(fen) : [];
    legend.replaceChildren(...(shade ? [el("span", "King’s box · " + word(cells.length, "square"))] : []));
    showPosition(board, new Chess(fen), last);
    for (const q of cells) board.shade(q);
    setMeta(meta, label);
    board.el.setAttribute("aria-label", label + " · " + (bottom === "white" ? "White" : "Black") + " at bottom");
    revealBoard(board.el);
  }
  /** The first hint explains a relationship. Only the next one draws the actual move. */
  function idea(fen: string, g: Graded, spare = false) {
    const b = new Chess(fen);
    const enemy = b.findPiece({ type: "k", color: b.turn() === "w" ? "b" : "w" })[0]!;
    const king = b.findPiece({ type: "k", color: b.turn() })[0]!;
    const { from, to, piece } = g.move;
    board.ring(from, "good");
    if (spare) {
      const flight = defend(g.move.after)!;
      board.arrow(enemy, flight.to, "played");
      board.ring(flight.to, "played");
      return "Leave " + flight.to + " open for their king. Keep your queen still.";
    }
    if (g.grade === "mate") {
      const guarded = neighbours(king).includes(to);
      board.arrow(guarded ? king : to, guarded ? to : enemy, "good");
      return guarded ? "Your king guards " + to + ". Put the queen there to give check."
        : "Check along the edge. The arrow shows the line of attack.";
    }
    if (piece === "k") {
      board.arrow(king, enemy, "good", { thin: true, stopShort: true });
      return "Move one square toward their king. Keep the queen in place.";
    }
    const jump = Math.abs(to.charCodeAt(0) - enemy.charCodeAt(0)) * Math.abs(+to[1]! - +enemy[1]!) === 2;
    if (jump) {
      board.knightArrow(enemy, to, "played");
      return "Aim a knight’s move from their king. Count two squares one way and one across.";
    }
    // Show one real line the queen would control, stopping at the first blocker.
    const after = new Chess(g.move.after);
    const target = neighbours(enemy).find(sq => after.attackers(sq, b.turn()).includes(to));
    if (target) board.arrow(to, target, "good");
    else board.arrow(from, to, "good");
    return target ? "Aim for " + to + ". From there your queen covers " + target + "."
      : "Keep the queen safe on " + to + ".";
  }

  /** Rings on the squares around the lone king: red where covered, the king itself checked or not. */
  function squares(fen: string) {
    legend.replaceChildren(el("span", "Red outlines · blocked exits"));
    const b = new Chess(fen);
    const king = b.board().flat().find((p) => p?.type === "k" && p.color === b.turn())!.square;
    const flights = new Set(b.moves({ verbose: true }).map((m) => m.to));
    for (const s of neighbours(king)) if (!flights.has(s)) board.ring(s, "threat");
    if (b.isCheck()) board.check(king);
    return king;
  }

  // 1. The two endings, side by side in time: same squares covered, only the check differs.
  function conditions(mate: boolean) {
    const fen = mate ? MATE : STALEMATE;
    frame(fen, mate ? "Checkmate · White wins" : "Stalemate · Draw", false);
    squares(fen);
    if (mate) {
      completed.add(0);
      nav(0);
      board.arrow("g7", "h8", "good");
    }
    panel.replaceChildren(
      box_("cs-tag", "Step 1 of 6 · Compare the endings"),
      el("h3", mate ? "Checkmate: no square, and in check" : "Stalemate: no square, no check"),
      el("p", mate
        ? "Now the queen attacks h8. White’s king protects her on g7, so Black can’t capture or escape. White wins."
        : "Black can’t move, but the queen misses h8. That’s a draw. See what changes when she steps one square to the right."),
      actions(
        ...(mate ? [button("Back to stalemate", () => conditions(false))] : []),
        mate ? primary("Start: shrink the box", () => go(1)) : primary("Compare with mate", () => conditions(true)),
      ),
    );
    focus();
  }

  /** Keep the attempted position visible until the player takes it back. */
  function mistake(g: Graded, why: string, retry: () => void) {
    const { move } = g;
    const stale = g.grade === "stalemate";
    const reply = stale ? null : defend(move.after);
    frame(move.after, move.san + (stale ? " · Draw" : " · " + side(move.after) + " can reply"), false, move);
    board.arrow(move.from, move.to, "played");
    if (stale) squares(move.after);
    if (reply) {
      board.arrow(reply.from, reply.to, "threat");
      board.ring(reply.to, "threat");
      legend.append(el("span", "Red arrow · " + side(move.after) + " can play " + reply.san));
    }
    const back = primary("Try again", retry);
    panel.replaceChildren(
      box_("cs-tag", "Your try · " + move.san),
      el("h3", stale ? "Stalemate · Draw" : g.grade === "hangs" ? "The king can take your queen" : "Try a different move"),
      el("p", why),
      actions(...(reply ? [button("See " + reply.san, () => {
        frame(reply.after, "Possible reply · " + reply.san, false, reply);
        board.arrow(reply.from, reply.to, "threat");
        panel.replaceChildren(el("h3", reply.san + (reply.captured ? " · Draw" : "")),
          el("p", reply.captured ? "Only the kings remain. Neither can give mate." : why), actions(back));
        back.focus({ preventScroll: true });
      })] : []), back),
    );
    back.focus({ preventScroll: true });
  }

  // 2–5. One stop of the method. Every move is graded by the aim; the defence replies after.
  function stop(s: Stop, round: number, fen: string, last?: Move) {
    const all = grade(fen);
    const right = all.filter((g) => judgeAim(fen, s.aim, g, all).ok);
    const n = stops.indexOf(s) + 2;
    if (!right.length) return finished(s, fen);
    const replies: Record<string, string> = {};
    for (const g of all) {
      const v = judgeAim(fen, s.aim, g, all);
      if (!v.ok) replies[bare(g.move.san)] = v.text;
    }
    right.sort((a, b) => a.slower - b.slower || a.box - b.box);
    const alternatives = new Map<string, string>();
    for (const g of all) {
      if (right.includes(g) || (g.grade !== "best" && g.grade !== "winning") ||
          g.slower > Math.max(...right.map(r => r.slower))) continue;
      const result = g.grade === "best" ? "is one of the fastest wins" : "still wins in " + (g.mateIn! + 1) + " moves";
      alternatives.set(bare(g.move.san), g.move.san + " " + result + ". Not a mistake. " +
        (s.aim === "king" ? "Here, practice getting one king step closer." :
         s.aim === "spare" ? "Here, leave their king a move without making the box larger." :
         "Here, practice cutting off more squares with the queen."));
    }
    const decision: MoveDecision = {
      kind: "move",
      question: s.question,
      cue: s.cue,
      answers: right.map((g) => g.move.san),
      replies,
    };
    const label = side(fen) + " to move" + (last ? " · " + side(last.before) + " played " + last.san : " · New position");
    frame(fen, label);
    const tag = box_("cs-tag", "Step " + n + " of 6 · " + s.title + (s.rounds > 1 ? " · " + (round + 1) + "/" + s.rounds : ""));
    const intro = s.aim === "shrink"
      ? "Tap or drag the queen. Leave their king " + Math.max(...right.map(g => g.box)) + " green squares or fewer."
      : s.aim === "spare" ? "Avoid stalemate. Count the exits before you move."
      : s.aim === "king" ? "Leave your queen in place. Your king needs to guard the mating square."
      : "Check the king and cover every escape. Keep your queen safe.";
    function marks() {
      if (last) board.wash(last.from, last.to);
    }
    marks();
    const asked = askOnBoard({
      board,
      fen,
      decision,
      intro,
      revealLabel: "Play for me",
      idea: () => idea(fen, right[0]!, s.aim === "spare"),
      previewMiss: (v, retry) => {
        const g = all.find(x => bare(x.move.san) === v.key)!;
        mistake(g, replies[v.key]!, () => {
          frame(fen, label);
          retry();
          question();
        });
      },
      restoreMarks: () => {
        marks();
        for (const q of box(fen)) board.shade(q);
      },
      alternative: v => alternatives.get(v.key),
      onMiss: (a) => {
        if (a.responses.length === 1) tag.textContent += " · retry";
      },
      onSolve: (a, v) => answered(s, round, fen, a, all.find((g) => bare(g.move.san) === v.key)!, true, last),
      onReveal: (a) => answered(s, round, fen, a, right[0]!, false, last),
    });
    function question() {
      panel.replaceChildren(tag, el("h3", s.question), asked.message, actions(asked.hint, asked.reveal));
      focus();
    }
    question();
  }
  function answered(s: Stop, round: number, fen: string, a: Attempt, g: Graded, found: boolean, lastMove?: Move) {
    const record = firsts.get(s.id) ?? [];
    if (record.length === round) record.push(found && unaided(a));
    firsts.set(s.id, record);
    const last = round + 1 >= s.rounds || g.grade === "mate";
    if (last) completed.add(current);
    nav(current);
    const after = g.move.after;
    frame(after, s.title + " · " + g.move.san + (g.grade === "mate" ? " · Checkmate" : ""), g.grade !== "mate", g.move);
    board.arrow(g.move.from, g.move.to, "good");
    if (g.grade === "mate") squares(after);
    const trapped = s.aim === "spare" ? traps(fen).filter(t => t !== g.move.to) : [];
    if (trapped.length) legend.append(el("span", "Red · stalemate trap"));
    for (const t of trapped) board.ring(t, "threat");
    const index = stops.indexOf(s);
    const children: Node[] = [
      box_("cs-tag", "Step " + (index + 2) + " of 6 · " + (last ? "Complete" : s.title)),
      el("h3", (found ? (unaided(a) ? "Correct" : headline(a)) : "One answer") + " · " + g.move.san),
      el("p", judgeAim(fen, s.aim, g).text),
    ];
    if (trapped.length) children.push(el("p", "A queen on " + trapped.join(" or ") + " would have taken every square. Stalemate."));
    else if (last && s.aim !== "king") children.push(el("p", s.idea));
    const retry = button("Try again", () => stop(s, round, fen, lastMove));
    const reply = defend(after);
    const next = !last && reply
      ? primary("See " + side(after) + "’s reply", () => void replyThen(reply, () => stop(s, round + 1, reply.after, reply)))
      : index + 1 < stops.length
        ? primary("Next: " + stops[index + 1]!.title.toLowerCase(), () => go(index + 2))
        : primary("Play a whole ending", () => go(stops.length + 1));
    children.push(actions(retry, next));
    panel.replaceChildren(...children);
    next.focus({ preventScroll: true });
  }
  async function replyThen(m: Move, then: () => void) {
    const e = epoch;
    board.clear();
    setMeta(meta, side(m.before) + " plays " + m.san);
    panel.querySelectorAll("button").forEach((x) => ((x as HTMLButtonElement).disabled = true));
    await board.play(m);
    await wait(250);
    if (!live(e)) return;
    then();
  }
  function finished(s: Stop, fen: string) {
    frame(fen, s.title + " · " + side(fen) + " to move");
    panel.replaceChildren(el("h3", s.title), el("p", s.idea), actions(primary("Next", () => go(stops.indexOf(s) + 2))));
  }

  // 6. Practice: a whole ending against the most stubborn king. Slips are taken back, not played.
  function practice(start: string, fromGame: boolean) {
    const e = ++epoch;
    const best = mateIn(start)!;
    const strong = kqk(start)!.strong;
    let fen = start;
    let moves = 0,
      stalemates = 0,
      hung = 0,
      hints = 0;
    let shaded = true;
    const startIndex = starts.indexOf(start);
    const tag = box_("cs-tag", "Step 6 of 6 · " + (fromGame ? "from your game" : "Play it out"));
    const heading = el("h3");
    const note = el("p");
    const tally = el("small", "");
    tally.className = "cs-kq-count";
    let level = 0;
    let last: Move | undefined;
    let options = grade(fen);
    const hint = button("Hint", () => {
      if (!level) hints++;
      level = (level + 1) % 3;
      draw();
    });
    const boxToggle = button("Hide box", () => {
      shaded = !shaded;
      boxToggle.textContent = shaded ? "Hide box" : "Show box";
      draw();
    });
    const restart = button("Restart", () => practice(start, fromGame));
    function update() {
      tally.textContent = "Your moves " + moves +
        (stalemates ? " · stalemates stopped " + stalemates : "") +
        (hung ? " · queen saved " + hung : "") +
        (hints ? " · hints " + hints : "");
    }
    function draw() {
      frame(fen, side(fen) + " to move · move " + (moves + 1), shaded);
      if (last) board.wash(last.from, last.to);
      const g = coachMove(fen, options);
      const before = box(fen).length;
      const goal = g.grade === "mate" ? "Give checkmate now."
        : g.move.piece === "k" ? "Bring your king into position."
        : g.box < before ? "Shrink the box with your queen." : "Reposition your queen safely.";
      heading.textContent = moves ? goal : "Mate the king";
      note.textContent = (last ? side(last.before) + " played " + last.san + ". " : goal + " ") +
        "Mate in " + mateIn(fen) + " with best play.";
      hint.textContent = level === 1 ? "Show move" : level === 2 ? "Hide hint" : "Hint";
      if (level === 1) note.textContent = idea(fen, g);
      if (level === 2) {
        const { from, to, san } = g.move;
        board.arrow(from, to, "good");
        board.ring(to, "good");
        note.textContent = "Play " + san + " · " + from + " → " + to + ".";
      }
      update();
      bind();
      if (level) board.rove(g.move.from);
    }
    function turn() {
      level = 0;
      panel.replaceChildren(tag, heading, note, tally, actions(hint, boxToggle, restart));
      draw();
      focus();
    }
    function bind() {
      board.playable({
        color: strong,
        onMove: (m) => {
          const g = options.find(x => x.move.from === m.from && x.move.to === m.to);
          if (!g) return;
          if (g.grade === "stalemate" || g.grade === "hangs") {
            if (g.grade === "stalemate") stalemates++;
            else hung++;
            mistake(g, judgeAim(fen, "spare", g, options).text, turn);
            return;
          }
          moves++;
          void respond(g);
        },
      });
    }
    async function respond(g: Graded) {
      hint.disabled = boxToggle.disabled = true;
      board.playable(null);
      board.clear();
      await board.play(g.move);
      if (!live(e)) return;
      fen = g.move.after;
      if (g.grade === "mate") return done(g);
      setMeta(meta, side(fen) + " to move");
      heading.textContent = g.move.san + " · " + (g.slower ? "Still winning" : "Fastest win");
      note.textContent = side(fen) + " replies…";
      update();
      if (moves >= LIMIT) return over();
      const reply = defend(fen)!;
      await wait(350);
      if (!live(e)) return;
      await board.play(reply);
      if (!live(e)) return;
      fen = reply.after;
      hint.disabled = boxToggle.disabled = false;
      last = reply;
      options = grade(fen);
      turn();
    }
    function done(g: Graded) {
      frame(fen, "Checkmate · " + g.move.san, false);
      board.wash(g.move.from, g.move.to);
      const king = squares(fen);
      board.arrow(g.move.to, king, "good");
      completed.add(current);
      nav(current);
      const clean = !stalemates && !hung && !hints;
      o.onMate?.(start, moves, clean);
      const summary = [
        "Checkmate in " + word(moves, "move") + ". With best play it takes " + best + ".",
        clean ? "You won without hints or takebacks." : [
          stalemates && word(stalemates, "stalemate") + " avoided",
          hung && "Queen saved " + word(hung, "time"),
          hints && "Hints: " + hints,
        ].filter(Boolean).join(" · "),
      ].filter(Boolean);
      const again = primary(
        fromGame || startIndex < 0 ? "Play a set position" : "Play another position",
        () => practice(starts[(startIndex + 1) % starts.length]!, false),
      );
      panel.replaceChildren(
        box_("cs-tag", "Step 6 complete · " + side(start) + " wins"),
        el("h3", "Checkmate · " + g.move.san),
        el("p", summary.join(" ")),
        el("p", "Your queen gives check and every escape is covered."),
        actions(button("Play again", () => practice(start, fromGame)), again),
        quiet("‹ " + (o.backLabel ?? "Guides"), o.back),
      );
      again.focus({ preventScroll: true });
    }
    function over() {
      board.playable(null);
      panel.replaceChildren(
        el("h3", "Practice limit reached"),
        el("p", "This exercise stops after 50 of your moves. Try shrinking the box with your queen, then bring your king closer."),
        actions(primary("Try again", () => practice(start, fromGame))),
      );
    }
    turn();
  }

  function focus() {
    board.el.querySelector<HTMLElement>('.an-key[tabindex="0"]')?.focus({ preventScroll: true });
  }
  go(o.at ?? 0);
  return [head, area];
}

function neighbours(s: Square): Square[] {
  const f = "abcdefgh".indexOf(s[0]!),
    r = +s[1]!;
  const out: Square[] = [];
  for (let df = -1; df <= 1; df++)
    for (let dr = -1; dr <= 1; dr++) {
      if (!df && !dr) continue;
      const nf = f + df,
        nr = r + dr;
      if (nf >= 0 && nf < 8 && nr >= 1 && nr <= 8) out.push(("abcdefgh"[nf]! + nr) as Square);
    }
  return out;
}

import { Chess, type Square } from "chess.js";
import { Stage, wait } from "../analysis/shared/stage.ts";
import { button, el } from "../games/dom.ts";
import { actions, lessonHead, revealBoard, setMeta } from "./GuideView.ts";
import { askOnBoard } from "./DecisionView.ts";
import { headline, unaided, type Attempt, type MoveDecision } from "./decision.ts";
import {
  box,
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
  const bottom = own && kqk(own)!.strong === "b" ? "black" : "white";
  const board = new Stage(bottom, { coords: true });
  const meta = el("div");
  const head = lessonHead(button("‹ " + (o.backLabel ?? "Coach"), o.back), el("h2", "Win with king and queen"), meta, "cs-guide-head");
  const legend = box_("cs-key cs-kq-key");
  const position = box_("cs-position", board.el, legend);
  const panel = box_("cs-panel");
  panel.setAttribute("aria-live", "polite");
  const path = el("ol");
  path.className = "cs-kq-path";
  path.setAttribute("aria-label", "Steps");
  const area = box_("cs-play cs-guide cs-kq", position, box_("cs-kq-side", path, panel));
  const names = ["Mate or stalemate", ...stops.map((s) => s.title), "Play it out"];
  const shorts = ["Ends", ...stops.map((s) => s.short), "Play"];
  /** First try at each method stop, by round: true only for a correct first move with no hint. */
  const firsts = new Map<string, boolean[]>();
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
        b.append(el("b", String(k + 1)), el("span", shorts[k]!));
        b.title = n;
        b.setAttribute("aria-label", "Step " + (k + 1) + ": " + n + (result ? ", first tries " + result.filter(Boolean).length + " of " + result.length : ""));
        if (k === i) b.setAttribute("aria-current", "step");
        if (result) b.dataset.done = result.every(Boolean) ? "clean" : "tried";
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
  function frame(fen: string, label: string, shade = true) {
    board.playable(null);
    legend.replaceChildren(...(shade ? [el("span", "▢ King’s box")] : []));
    board.set(fen);
    if (shade && kqk(fen)) for (const s of box(fen)) board.shade(s);
    setMeta(meta, label);
    board.el.setAttribute("aria-label", label + " · " + (bottom === "white" ? "White" : "Black") + " at bottom");
    revealBoard(board.el);
  }
  /** Rings on the squares around the lone king: red where covered, the king itself checked or not. */
  function squares(fen: string) {
    legend.replaceChildren(el("span", "◯ Red rings mark covered escape squares"));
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
    frame(fen, (mate ? "Checkmate" : "Stalemate") + " · Black to move", false);
    const king = squares(fen);
    if (mate) board.arrow("g7", "h8", "good");
    const text = mate
      ? "The queen on g7 attacks the king on " + king + ", and g8, h7 and g7 are covered: the king guards the queen. Attacked with no square: checkmate, you win."
      : "Black has no legal move: g8, g7 and h7 are all covered. But nothing attacks the king on " + king + ". No move and no check is stalemate: a draw, even a queen up.";
    panel.replaceChildren(
      box_("cs-tag", "Step 1 · the two endings"),
      el("h3", mate ? "Checkmate: no square, and in check" : "Stalemate: no square, no check"),
      el("p", text),
      box_("cs-rule", el("strong", "Before every move"), el("p", "Count the king’s squares after your move. Zero squares and no check is stalemate.")),
      actions(
        ...(mate ? [button("Back to stalemate", () => conditions(false))] : []),
        mate ? primary("Start: shrink the box", () => go(1)) : primary("Compare with mate", () => conditions(true)),
      ),
    );
    focus();
  }

  // 2–5. One stop of the method. Every move is graded by the aim; the defence replies after.
  function stop(s: Stop, round: number, fen: string) {
    const all = grade(fen);
    const right = all.filter((g) => judgeAim(fen, s.aim, g, all).ok);
    const n = stops.indexOf(s) + 2;
    if (!right.length) return finished(s, fen);
    const replies: Record<string, string> = {};
    for (const g of all) {
      const v = judgeAim(fen, s.aim, g, all);
      if (!v.ok) replies[bare(g.move.san)] = v.text;
    }
    // The fastest right answer is shown first on request.
    right.sort((a, b) => a.slower - b.slower);
    const alternatives = new Map<string, string>();
    for (const g of all) {
      if (right.includes(g) || (g.grade !== "best" && g.grade !== "winning") ||
          g.slower > Math.max(...right.map(r => r.slower))) continue;
      const result = g.grade === "best" ? "is one of the fastest wins" : "still wins in " + (g.mateIn! + 1) + " moves";
      alternatives.set(bare(g.move.san), g.move.san + " " + result + ". No miss recorded. " +
        (s.aim === "king" ? "Practise getting one king step closer." :
         s.aim === "spare" ? "Leave a legal reply without making the box larger." :
         "Practise cutting off more squares with the queen."));
    }
    const decision: MoveDecision = {
      kind: "move",
      question: s.question,
      cue: s.cue,
      answers: right.map((g) => g.move.san),
      replies,
    };
    const label = (round ? "Round " + (round + 1) + " of " + s.rounds + " · " : "") + side(fen) + " to move";
    frame(fen, s.title + " · " + label);
    const tag = box_("cs-tag", "Step " + n + " · " + s.title + (s.rounds > 1 ? " · move " + (round + 1) + " of " + s.rounds : ""));
    const count = el("small", "Box: " + word(box(fen).length, "square") + " · mate in " + mateIn(fen) + " with best play");
    count.className = "cs-kq-count";
    const asked = askOnBoard({
      board,
      fen,
      decision,
      restoreMarks: () => {
        for (const q of box(fen)) board.shade(q);
      },
      alternative: v => alternatives.get(v.key),
      onMiss: (a) => {
        if (a.responses.length === 1) tag.textContent = tag.textContent + " · first try missed";
      },
      onSolve: (a, v) => answered(s, round, fen, a, all.find((g) => bare(g.move.san) === v.key)!, right, true),
      onReveal: (a) => answered(s, round, fen, a, right[0]!, right, false),
    });
    // The note on a wrong try comes before the count: on a short phone the count is what scrolls under the actions.
    panel.replaceChildren(tag, el("h3", s.question), asked.message, count, actions(asked.hint, asked.reveal));
    focus();
  }
  function answered(s: Stop, round: number, fen: string, a: Attempt, g: Graded, right: Graded[], found: boolean) {
    const record = firsts.get(s.id) ?? [];
    if (record.length === round) record.push(found && unaided(a));
    firsts.set(s.id, record);
    nav(current);
    const after = g.move.after;
    frame(after, s.title + " · " + g.move.san + (g.grade === "mate" ? " · Checkmate" : " · " + side(after) + " to move"), g.grade !== "mate");
    board.wash(g.move.from, g.move.to);
    board.arrow(g.move.from, g.move.to, "good");
    // The traps of the position before the move: where the queen would have stalemated.
    const trapped = traps(fen).filter((t) => t !== g.move.to);
    if (trapped.length) legend.append(el("span", "◯ Stalemate trap"));
    for (const t of trapped) board.ring(t, "threat");
    const others = right.filter((r) => r !== g);
    const fastest = right.filter((r) => r.slower === 0);
    const facts = [
      judgeAim(fen, s.aim, g).text,
      g.grade === "mate"
        ? ""
        : g.slower === 0
          ? "With best defence it is mate in " + g.mateIn + ": that is the fastest."
          : "Still winning: mate in " + g.mateIn + " with best defence, " + word(g.slower, "move") + " slower than the fastest" +
            (fastest[0] && fastest[0] !== g ? ", " + fastest[0].move.san : "") + ".",
    ].filter(Boolean);
    const rest = others.length
      ? "Also right: " + others.slice(0, 5).map((r) => r.move.san).join(", ") + (others.length > 5 ? " and " + (others.length - 5) + " more" : "") + "."
      : "";
    const children: Node[] = [
      el("h3", (found ? (unaided(a) ? "Correct" : headline(a)) : "One answer") + " · " + g.move.san),
      el("p", facts.join(" ")),
    ];
    if (trapped.length)
      children.push(el("p", "Red ring" + (trapped.length === 1 ? "" : "s") + ": the queen on " + trapped.join(" or ") + " would have taken every square without check. Stalemate."));
    if (rest) children.push(el("small", rest));
    const last = round + 1 >= s.rounds || g.grade === "mate";
    const index = stops.indexOf(s);
    if (last) children.push(box_("cs-rule", el("strong", "The idea"), el("p", s.idea)));
    const retry = button("Try again", () => stop(s, round, fen));
    const reply = defend(after);
    const next = !last && reply
      ? primary("See " + side(after) + "’s reply", () => void replyThen(after, reply.san, (pos) => stop(s, round + 1, pos)))
      : index + 1 < stops.length
        ? primary("Next: " + stops[index + 1]!.title.toLowerCase(), () => go(index + 2))
        : primary("Play a whole ending", () => go(stops.length + 1));
    children.push(actions(retry, next));
    panel.replaceChildren(...children);
    next.focus({ preventScroll: true });
  }
  async function replyThen(fen: string, san: string, then: (fen: string) => void) {
    const e = epoch;
    board.clear();
    const b = new Chess(fen);
    const m = b.move(san);
    panel.querySelectorAll("button").forEach((x) => ((x as HTMLButtonElement).disabled = true));
    await board.play(m);
    await wait(250);
    if (!live(e)) return;
    then(b.fen());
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
    const tag = box_("cs-tag", "Step " + names.length + " · " + (fromGame ? "from your game" : "practice") + " · unscored");
    const heading = el("h3", "Mate the king. With best play it takes " + word(best, "move") + ".");
    const note = el("p", "Box it with the queen, leave it a move, bring your king, then mate on the edge.");
    const tally = el("small", "");
    tally.className = "cs-kq-count";
    const hint = button("Hint", () => {
      hints++;
      const g = grade(fen).filter((x) => x.grade === "best" || x.grade === "mate").sort((a, b) => a.box - b.box)[0];
      if (!g) return;
      draw();
      board.arrow(g.move.from, g.move.to, "good", { thin: true });
      note.textContent = "One of the fastest moves is shown. Hints are counted.";
      update();
    });
    const boxToggle = button("Hide box", () => {
      shaded = !shaded;
      boxToggle.textContent = shaded ? "Hide box" : "Show box";
      boxToggle.setAttribute("aria-pressed", String(!shaded));
      draw();
    });
    const restart = button("Restart", () => practice(start, fromGame));
    function update() {
      tally.textContent =
        "Your moves " + moves + " · best play from the start " + best +
        (stalemates ? " · stalemates stopped " + stalemates : "") +
        (hung ? " · queen saved " + hung : "") +
        (hints ? " · hints " + hints : "");
    }
    function draw() {
      frame(fen, (fromGame ? "Your game · " : "Practice · ") + side(fen) + " to move · move " + (moves + 1), shaded);
      bind();
    }
    function bind() {
      board.playable({
        color: strong,
        onMove: (m) => {
          let made;
          try {
            made = new Chess(fen).move({ from: m.from, to: m.to, promotion: m.promotion ?? "q" });
          } catch {
            return;
          }
          const g = grade(fen).find((x) => x.move.san === made.san)!;
          if (g.grade === "stalemate" || g.grade === "hangs") {
            // Safe practice: the slip is shown, then taken back.
            if (g.grade === "stalemate") stalemates++;
            else hung++;
            draw();
            board.arrow(made.from, made.to, "threat");
            board.ring(made.to, "threat");
            heading.textContent = g.grade === "stalemate" ? "Stalemate. Taken back." : "The queen would be lost. Taken back.";
            note.textContent = judgeAim(fen, "spare", g).text + " Try another move.";
            update();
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
      heading.textContent =
        g.slower === 0 ? g.move.san + " · fastest" : g.move.san + " · still winning, " + word(g.slower, "move") + " slower";
      note.textContent = "Mate in " + g.mateIn + " with best defence. " + side(fen) + " replies…";
      update();
      if (moves >= LIMIT) return over();
      const reply = defend(fen)!;
      await wait(350);
      if (!live(e)) return;
      await board.play(reply);
      if (!live(e)) return;
      fen = reply.after;
      hint.disabled = boxToggle.disabled = false;
      draw();
      board.wash(reply.from, reply.to);
      note.textContent = side(reply.before) + " played " + reply.san + ". Box: " + word(box(fen).length, "square") + ".";
    }
    function done(g: Graded) {
      frame(fen, "Checkmate · " + g.move.san, false);
      board.wash(g.move.from, g.move.to);
      squares(fen);
      setMeta(meta, "Checkmate · " + g.move.san);
      const clean = !stalemates && !hung && !hints;
      o.onMate?.(start, moves, clean);
      const summary = [
        "Checkmate in " + word(moves, "move") + ". With best play it takes " + best + ".",
        clean ? "No stalemate tries, no lost queen and no hints." : "Taken back: " + word(stalemates, "stalemate") + ", " + word(hung, "queen left unguarded", "queens left unguarded") + ". Hints: " + hints + ".",
        moves <= best + 4 && clean ? "That is a clean, quick win." : moves > best + 10 ? "Next time aim for a smaller box every queen move." : "",
      ].filter(Boolean);
      const again = primary(
        fromGame || startIndex < 0 ? "Play a set position" : "Play another position",
        () => practice(starts[(startIndex + 1) % starts.length]!, false),
      );
      panel.replaceChildren(
        box_("cs-tag", "Practice · unscored"),
        el("h3", "Checkmate · " + g.move.san),
        el("p", summary.join(" ")),
        box_("cs-rule", el("strong", "Before every move"), el("p", "Count the king’s squares after your move. Zero squares and no check is stalemate.")),
        actions(button("Play again", () => practice(start, fromGame)), again),
        quiet("‹ " + (o.backLabel ?? "Coach"), o.back),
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
    panel.replaceChildren(tag, heading, note, tally, actions(hint, restart), boxToggle);
    boxToggle.classList.add("quiet");
    update();
    draw();
    focus();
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

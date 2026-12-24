import { Chess, type Square } from "chess.js";
import { playSound } from "../boardTools.ts";
import { Stage } from "../analysis/shared/stage.ts";
import { button, el } from "../games/dom.ts";
import type { Exercise } from "./types.ts";

// Twins start from the same position. Only the defender's pawn push changes.
// Each group supplies one pair per set, alternating on the next deal.
export const pairs = [
  [
    ["6k1/1p3ppp/8/8/8/8/8/R5K1 b", "b6", "h6"],
    ["1k6/ppp3p1/8/8/8/8/4R3/2K5 b", "g5", "b5"],
  ],
  [
    ["2k4r/8/8/8/8/8/PPP2P2/1K6 w", "f3", "a3"],
    ["6k1/2r5/8/8/8/8/1P3PPP/6K1 w", "b4", "f4"],
  ],
  // A pawn or knight can cover a newly vacated square.
  [
    ["6k1/5ppp/4P3/8/8/1R6/8/5K2 b", "f6", "g6"],
    ["2k5/1ppp4/8/2N5/7R/8/8/4K3 b", "b6", "c6"],
  ],
  [
    ["2k5/8/5r2/8/8/3p4/PPP5/1K6 w", "c3", "b3"],
    ["5k2/8/8/r7/5n2/8/4PPP1/5K2 w", "g3", "f3"],
  ],
] as const;

export function position(start: string, push: string) {
  const chess = new Chess(start + " - - 0 30");
  const [king] = chess.findPiece({ color: chess.turn(), type: "k" });
  const pawn = chess.move(push);
  const color = chess.turn();
  const [from] = chess.findPiece({ color, type: "r" });
  if (!from || !king || pawn.piece !== "p") throw new Error("Invalid back-rank setup");
  const check = chess.move({ from, to: from[0] + (color === "w" ? "8" : "1") });
  const replies = chess.moves({ verbose: true });
  const [exit] = replies;
  if (!chess.inCheck() || replies.length > 1 || (exit && (exit.piece !== "k" || exit.captured))) {
    throw new Error("Expected mate or a single king escape");
  }
  const [guard] = chess.attackers(pawn.from, color);
  const why = exit
    ? `The pawn move left ${exit.to} open. It’s the king’s only safe square.`
    : guard
      ? `The ${chess.get(guard)?.type === "n" ? "knight" : "pawn"} on ${guard} guards ${pawn.from}. The other exits are blocked.`
      : "The rook covers the back rank. The king’s own pawns block all three exits.";
  return { pawn, check, king, guard, exit, why, answer: exit?.to ?? check.to };
}

type Position = ReturnType<typeof position>;
type Attempt = { item: Position; choice: Square | null };

export function recap(attempts: Attempt[]) {
  const misses = attempts.filter(({ item, choice }) => choice !== item.answer);
  const mates = attempts.filter(({ item }) => !item.exit);
  const exits = attempts.filter(({ item }) => item.exit);
  const score = (list: Attempt[]) => list.filter(({ item, choice }) => choice === item.answer).length;
  return {
    correct: score(attempts),
    missed: misses.map(({ item }) => item),
    timeouts: misses.filter(({ choice }) => !choice).length,
    falseMates: misses.filter(({ item, choice }) => choice === item.check.to).length,
    breakdown: [
      mates.length && `Mates spotted ${score(mates)}/${mates.length}`,
      exits.length && `Exits found ${score(exits)}/${exits.length}`,
    ].filter(Boolean).join(" · "),
  };
}

function shuffle<T>(list: T[]) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j]!, list[i]!];
  }
  return list;
}

export function open({ board, panel, meta }: Exercise) {
  const groups = pairs.map(group => shuffle([...group]));
  let set = 0;

  function actions(primary: HTMLButtonElement, secondary?: HTMLButtonElement) {
    const row = el("div", primary);
    row.className = "lab-actions";
    primary.classList.add("button-primary");
    if (secondary) row.append(secondary);
    panel.append(row);
    if (set > 0) primary.focus({ preventScroll: true });
  }

  function show(item: Position) {
    const stage = new Stage(item.check.color === "w" ? "white" : "black", { coords: true });
    stage.set(item.pawn.before);
    stage.trace(item.check.from, item.check.to);
    board.replaceChildren(stage.el);
    return stage;
  }

  function start() {
    const items = shuffle(groups.flatMap(group => {
      const [fen, mate, exit] = group[set % group.length]!;
      return [position(fen, mate), position(fen, exit)];
    }));
    const preview = show(items[0]!);
    meta.textContent = `${items.length} positions`;
    panel.replaceChildren(
      el("h2", "Will the rook give mate?"),
      el("p", "Watch the pawn move. Tap the end of the dotted line for mate, or tap the square where the king can escape."),
    );
    function begin(timed: boolean) {
      set++;
      run(items, timed, preview);
    }
    actions(button("Start 5-second practice", () => begin(true)), button("Learn untimed", () => begin(false)));
  }

  function run(items: Position[], timed: boolean, first?: Stage) {
    const attempts: Attempt[] = [];
    const mode = first ? (timed ? "Timed" : "Untimed") : "Practice";

    function finish() {
      const summary = recap(attempts);
      meta.textContent = `${mode} recap`;
      const details = el("p", [
        summary.falseMates && `False mate calls ${summary.falseMates}`,
        summary.timeouts && `Timed out ${summary.timeouts}`,
      ].filter(Boolean).join(" · "));
      details.className = "lab-note";
      panel.replaceChildren(el("h2", `${summary.correct} of ${items.length} correct`), el("p", summary.breakdown));
      if (details.textContent) panel.append(details);
      const again = button("New set", start);
      if (summary.missed.length) {
        actions(button("Practice misses", () => run(shuffle(summary.missed), false)), again);
      } else actions(again);
    }

    async function next() {
      const item = items[attempts.length]!;
      const { pawn, check, king, exit, guard } = item;
      const stage = attempts.length === 0 && first ? first : show(item);
      const prompt = `Does R${check.to} give mate?`;
      const cue = `Tap ${check.to} for mate or tap the king’s escape square.`;
      const clock = el("strong", timed ? "5.0 s" : mode);
      clock.className = "mate-clock";
      if (timed) clock.setAttribute("role", "timer");
      meta.textContent = `${attempts.length + 1} of ${items.length}`;
      panel.replaceChildren(el("h2", prompt), el("p", cue), clock);

      // Paint the starting position so the pawn slide is visible on a new board.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      playSound("move");
      await stage.play(pawn);
      stage.pickSquare(`${pawn.color === "w" ? "White" : "Black"} played ${pawn.san}. ${prompt} ${cue} Use arrow keys and Enter.`, answer);
      stage.el.querySelector<HTMLButtonElement>(`[data-square="${king}"]`)?.focus({ preventScroll: true });
      const deadline = timed ? performance.now() + 5000 : Infinity;
      let done = false;
      let frame = 0;

      function tick() {
        const remaining = deadline - performance.now();
        if (remaining <= 0) return void answer();
        const text = (Math.ceil(remaining / 100) / 10).toFixed(1) + " s";
        if (clock.textContent !== text) clock.textContent = text;
        frame = requestAnimationFrame(tick);
      }
      if (timed) tick();

      async function answer(square?: Square) {
        if (done) return;
        done = true;
        cancelAnimationFrame(frame);
        const choice = performance.now() >= deadline ? null : square ?? null;
        attempts.push({ item, choice });
        const verdict = !choice ? "Time’s up" : choice === item.answer ? "Correct" : `You chose ${choice}`;
        stage.playable(null);
        stage.clear();
        clock.textContent = verdict;
        playSound(!choice ? "timeout" : choice === item.answer ? "correct" : "miss");
        await stage.play(check);
        stage.check(king);
        stage.ring(item.answer, "good");
        if (exit) stage.arrow(king, exit.to, "good");
        else if (guard) stage.arrow(guard, pawn.from, "played", { thin: true });
        stage.el.setAttribute("aria-label", `${check.san}. ${item.why}`);
        const title = el("h2", verdict);
        title.setAttribute("role", "status");
        const result = exit ? `${check.san} allows ${exit.san}.` : `${check.san} is checkmate.`;
        panel.replaceChildren(title, el("p", el("strong", result), " ", item.why));
        actions(attempts.length === items.length ? button("See recap", finish) : button("Next position", next));
      }
    }
    void next();
  }

  start();
}

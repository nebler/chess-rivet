import { Chess, SQUARES } from "chess.js";
import { Stage, type MoveRef } from "../analysis/shared/stage.ts";
import { ownerJson } from "../games/api.ts";
import { button, el, message } from "../games/dom.ts";
import { pos } from "../marks.ts";
import type { KingHistory, KingPosition } from "../../domain/king-practice.ts";
import type { Exercise } from "./types.ts";
import "./king.css";

type Lesson = Pick<KingPosition, "fen" | "color" | "mate">;
type Game = Lesson & Pick<KingPosition, "played" | "opponent">;

const demo = {
  lesson: { fen: "6k1/pp3ppp/2p5/8/8/2P5/PP3PPP/4R1K1 w - - 0 30", color: "white", mate: "e1e8" },
  game: { fen: "3r2k1/pp3ppp/2p5/8/7n/1P2P3/P1R2PPP/6K1 b - - 0 29", color: "black", mate: "d8d1", played: "h4f3", opponent: "" },
} as const;

export function practice(history: KingHistory | null): { lesson: Lesson; games: readonly Game[]; reason: string } {
  if (history?.lesson && history.later.length) {
    return { lesson: history.lesson, games: history.later, reason: "" };
  }
  const reason = !history ? "Game history is unavailable."
    : !history.lesson ? "Practice a mate from your own games to unlock personal comparisons." : "No mate in one found in the later rated Blitz games sampled.";
  return { lesson: demo.lesson, games: [demo.game], reason };
}

// Recompute the position from the prediction, independently of both saved moves.
export function finish(fen: string, move: MoveRef | string) {
  const chess = new Chess(fen);
  const made = chess.move(move);
  const side = chess.turn();
  const king = chess.findPiece({ type: "k", color: side })[0]!;
  const replies = chess.moves({ verbose: true });
  const exits = replies.filter(m => m.from === king && !m.isKingsideCastle() && !m.isQueensideCastle()).map(m => m.to);
  const neighbours = SQUARES.filter(s => s !== king && Math.abs(s.charCodeAt(0) - king.charCodeAt(0)) <= 1
    && Math.abs(Number(s[1]) - Number(king[1])) <= 1);
  const blocked = neighbours.filter(s => chess.get(s)?.color === side);
  const covered = neighbours.filter(s => !blocked.includes(s) && !exits.includes(s));
  const check = chess.inCheck();
  const mate = chess.isCheckmate();
  const detail = mate ? "Checkmate. No escape."
    : chess.isStalemate() ? "Stalemate. The king isn’t in check."
    : exits.length ? `The king can move to ${exits.join(", ")}.`
    : `No king move, but ${replies[0]!.san} is legal.`;
  return { made, king, check, mate, exits, blocked, covered, detail };
}

type Finish = ReturnType<typeof finish>;

export function countText({ chances, converted }: KingHistory["before"]) {
  return chances ? `${converted} of ${chances}` : "No opportunities";
}

function counts(history: KingHistory) {
  const note = el("p", "First mate chances converted in your rated Blitz games", el("br"),
    el("strong", "Before practice"), " · ", countText(history.before), el("br"),
    el("strong", "After practice"), " · ", countText(history.after), el("br"),
    `${history.reviewed} rated Blitz ${history.reviewed === 1 ? "game" : "games"} reviewed per period.`);
  note.className = "lab-note";
  return note;
}

function diagram(stage: Stage, result: Finish) {
  const { made, king, exits, blocked, covered, check } = result;
  stage.set(made.after);
  stage.wash(made.from, made.to);
  if (check) stage.check(king);
  for (const square of blocked) stage.ring(square, "played");
  for (const square of covered) stage.ring(square, "threat");
  for (const square of exits) {
    stage.ring(square, "good");
    stage.tag(square, "Exit", "good");
  }
  stage.el.setAttribute("aria-label", [`${made.san}. King on ${king}. ${result.detail}`,
    blocked.length && `Blocked by its own pieces on ${blocked.join(", ")}.`,
    covered.length && `Guarded squares include ${covered.join(", ")}.`].filter(Boolean).join(" "));
}

// Keep the pressed button mounted above the board while the two perspectives swap.
function holdKing(target: HTMLButtonElement, show: (lesson: boolean) => void) {
  let active: string | number | undefined;
  function release() {
    if (active === undefined) return;
    active = undefined;
    window.removeEventListener("blur", release);
    show(false);
  }
  function press(id: string | number) {
    active = id;
    window.addEventListener("blur", release);
    show(true);
  }
  target.onpointerdown = e => {
    if (active !== undefined || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    target.setPointerCapture(e.pointerId);
    press(e.pointerId);
  };
  target.onpointerup = target.onpointercancel = target.onlostpointercapture = e => {
    if (active === e.pointerId) release();
  };
  target.onkeydown = e => {
    if (e.key !== " " && e.key !== "Enter") return;
    e.preventDefault();
    if (active === undefined && !e.repeat) press(e.key);
  };
  target.onkeyup = e => { if (active === e.key) release(); };
  target.onblur = release;
  target.oncontextmenu = e => e.preventDefault();
}

export async function open({ owner, board, panel, meta }: Exercise) {
  panel.replaceChildren(message("Looking for a later rated Blitz game…"));
  const history = await ownerJson<KingHistory>(owner, "king-practice").catch(() => null);
  const { lesson, games, reason } = practice(history);
  const personal = !reason;
  board.classList.add("king-board");

  function start(index: number, focus = false) {
    const game = games[index]!;
    const stage = new Stage(game.color, { coords: true });
    const side = game.color === "black" ? "Black" : "White";
    const title = el("h2", `${side} to mate in one`);
    const cue = message("Play the finish before you see the game move.");
    const position = new Chess(game.fen);
    const note = el("p", personal ? `Rated Blitz against ${game.opponent} · Move ${position.moveNumber()}` : reason);
    note.className = "lab-note";
    const actions = el("div");
    actions.className = "lab-actions";
    meta.textContent = personal ? `${index + 1} of ${games.length}` : "Demo";
    panel.replaceChildren(title, cue, note);
    stage.set(game.fen);
    board.replaceChildren(stage.el);
    stage.playable({ color: position.turn(), onMove: predict });
    if (focus) stage.el.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true });

    function predict(move: MoveRef) {
      stage.playable(null);
      const result = finish(game.fen, move);
      if (result.mate) return compare(result);
      diagram(stage, result);
      title.textContent = `${result.made.san} isn’t mate`;
      cue.textContent = result.detail;
      const retry = button("Try again", () => start(index, true));
      retry.classList.add("button-primary");
      actions.append(retry, button("Show mate", () => compare(finish(game.fen, game.mate))));
      panel.replaceChildren(title, cue, actions);
      retry.focus({ preventScroll: true });
    }

    function compare(solution: Finish) {
      diagram(stage, solution);
      title.textContent = `${solution.made.san} Checkmate`;
      cue.textContent = `Hold the king on ${solution.king} or hold Space to revisit the lesson. Release to see the game move.`;
      const original = finish(lesson.fen, lesson.mate);
      const prior = new Stage(lesson.color, { coords: true });
      diagram(prior, original);
      const actual = finish(game.fen, game.played);
      const target = el("button");
      target.type = "button";
      target.className = "king-hold";
      target.dataset.square = solution.king;
      target.setAttribute("aria-label", `Hold king on ${solution.king} with Space or Enter for the original lesson. Release for the game move.`);
      const { x, y } = pos(solution.king, game.color === "black");
      target.style.left = `${x * 12.5}%`;
      target.style.top = `${y * 12.5}%`;
      board.append(target);

      let showingLesson = false;
      const toggle = button("Show lesson", () => show(!showingLesson));
      const replay = button("Replay", () => start(index, true));
      const next = index + 1 < games.length ? button("Next game", () => start(index + 1, true)) : replay;
      next.classList.add("button-primary");
      const key = el("p", "Solid squares show the king’s own pieces. Dashed squares are guarded.");
      key.className = "lab-note";
      actions.replaceChildren(toggle);
      panel.replaceChildren(title, cue, actions, key);
      holdKing(target, show);
      target.onclick = e => { if (e.detail === 0) show(!showingLesson); };
      target.focus({ preventScroll: true });

      function show(held: boolean) {
        showingLesson = held;
        toggle.textContent = held ? "Show game" : "Show lesson";
        if (held) {
          stage.el.replaceWith(prior.el);
          title.textContent = `Original lesson · ${original.made.san}`;
          cue.textContent = "The king has no escape. Release the king or choose Show game to compare.";
          target.classList.add("is-held");
          return;
        }
        prior.el.replaceWith(stage.el);
        target.classList.remove("is-held");
        diagram(stage, actual);
        title.textContent = `${personal ? "You played" : "Demo game"} ${actual.made.san}`;
        cue.textContent = `${actual.detail} ${actual.made.lan === solution.made.lan ? "The moves match." : actual.mate ? "Both moves give mate." : `${solution.made.san} would have ended the game.`}`;
        if (!replay.isConnected) {
          actions.append(replay);
          if (next !== replay) actions.append(next);
          if (personal && history?.reviewed) panel.append(counts(history));
        }
      }
    }
  }
  start(0);
}

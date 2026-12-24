import { Chess } from "chess.js";
import { Stage } from "./analysis/shared/stage.ts";

// A recorded position with two checks, each with exactly one legal reply.
// No account or analysis request is needed to play the example.
const position = "r1bq1rk1/ppp3p1/5P2/3p3Q/8/4P1P1/PPp2PP1/2KR3R w - - 0 20";
export function mountExample(root: HTMLElement) {
  const board = new Stage("white", { coords: true });
  const canvas = root.querySelector(".welcome-position")!;
  canvas.replaceChildren(board.el);
  const title = root.querySelector(".demo-title")!;
  const caption = root.querySelector(".demo-note")!;
  const controls = root.querySelector(".demo-options")!;
  const reset = root.querySelector<HTMLButtonElement>(".demo-reset")!;
  let version = 0;
  let restoreFocus = false;
  function button(text: string, click: () => void) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.onclick = click;
    return b;
  }
  function show(heading: string, note: string, ...actions: HTMLButtonElement[]) {
    const focus = (restoreFocus && document.activeElement === document.body)
      || controls.contains(document.activeElement) || document.activeElement === reset;
    restoreFocus = focus && !actions.length;
    title.textContent = heading;
    caption.textContent = note;
    board.el.setAttribute("aria-label", heading + ". " + note);
    controls.replaceChildren(...actions);
    if (focus) actions[0]?.focus({ preventScroll: true });
  }
  function begin() {
    version++;
    board.set(position);
    board.ring("h5", "good");
    board.ring("f6", "good");
    restoreFocus = document.activeElement === reset;
    reset.disabled = true;
    show("Which check traps the king?", "You’re White. Move the queen or the pawn to give check.",
      button("Queen to h7", () => void play(false)), button("Pawn to f7", () => void play(true)));
    listen();
  }
  /** The board plays too, not only the buttons. */
  function listen() {
    board.playable({ color: "w", onMove({ from, to }) {
      if (from === "h5" && to === "h7" || from === "f6" && to === "f7") { void play(from === "f6"); return; }
      caption.textContent = "That isn’t the check we’re after. Try the queen to h7 or the pawn to f7.";
      board.set(position);
      board.ring("h5", "good");
      board.ring("f6", "good");
      listen();
    } });
  }
  async function play(pawn: boolean) {
    const run = ++version;
    const game = new Chess(position);
    board.playable(null);
    board.set(position);
    reset.disabled = false;
    const first = game.move(pawn ? "f7+" : "Qh7+");
    show("Check", pawn ? "The queen guards f7. The king can’t take the pawn." : "The pawn on g7 blocks your queen’s view of f7.");
    await board.play(first);
    if (version !== run) return;
    if (pawn) board.arrow("h5", "f7", "good");
    else board.ring("g7", "threat");
    const reply = game.moves({verbose:true})[0]!;
    const answer = button("See the only reply →", async () => {
      if (run !== version) return;
      restoreFocus = document.activeElement === answer;
      answer.disabled = true;
      board.clear();
      await board.play(reply);
      if (run !== version) return;
      board.ring("f7", pawn ? "good" : "threat");
      if (!pawn) {
        show("The king escapes to f7.", "Your queen left the diagonal that guarded f7. Try keeping her on h5.",
          button("Try the pawn check →", () => void play(true)));
        return;
      }
      show("Black’s own rook blocks f7.", "The escape is closed. Your rook on h1 guards the other end of the file.",
        button("Play queen to h8 →", async () => {
          if (run !== version) return;
          game.move(reply);
          board.clear();
          const turn = ++version;
          await board.play(game.move("Qh8#"));
          if (turn !== version) return;
          board.arrow("h1", "h8", "good");
          board.ring("g8", "threat");
          show("Checkmate.", "Your rook protects the queen. Black’s rook blocks the escape. The king has nowhere to go.",
            button("Try again", begin));
        }));
    });
    show("Check", caption.textContent!, answer);
  }
  reset.onclick = begin;
  begin();
}

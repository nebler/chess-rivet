import { Chess, type Move } from "chess.js";
import { Stage, wait } from "./analysis/shared/stage.ts";

// The first screen does with one position what the app does with your games: here is the mistake, this is
// why, now find the better move. No account or analysis request is needed. White can mate in two from here
// (f7+ Rxf7, Qh8#), and each of the two checks has exactly one legal reply.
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
  function show(heading: string, note: string, ...actions: HTMLElement[]) {
    const focus = (restoreFocus && document.activeElement === document.body)
      || controls.contains(document.activeElement) || document.activeElement === reset;
    restoreFocus = focus && !actions.length;
    title.textContent = heading;
    caption.textContent = note;
    controls.replaceChildren(...actions);
    if (focus) actions[0]?.focus({ preventScroll: true });
  }
  function begin() {
    version++;
    board.playable(null);
    board.set(position);
    board.arrow("h5", "h7", "threat");
    restoreFocus = document.activeElement === reset;
    reset.disabled = true;
    show("Say you played queen to h7.", "It’s check, but there was a better one.", button("Show why", () => void why()));
  }
  /** The mistake and what it allows, as every review in the app shows it. */
  async function why() {
    const run = ++version;
    board.playable(null);
    board.set(position);
    reset.disabled = false;
    const game = new Chess(position);
    show("Queen to h7, check.", "Where does the king go?");
    await board.play(game.move("Qh7+"));
    await wait(700);
    if (version !== run) return;
    await board.play(game.move("Kf7"));
    if (version !== run) return;
    board.ring("f7", "threat");
    show("The king gets away.", "On h5 your queen guarded this square.", button("Find the better move", solve));
  }
  function solve() {
    version++;
    board.set(position);
    reset.disabled = false;
    show("Now you. Trap the king.", "You’re White. Move a piece on the board.", button("Show the move", () => void check()));
    listen(move => {
      if (move.san === "f7+") { void check(); return; }
      if (move.san === "Qh7+") { void why(); return; }
      solve();
      caption.textContent = "That isn’t it. Give check, and keep your queen where she is.";
    });
  }
  /** The board plays too, not only the buttons. */
  function listen(answer: (move: Move) => void) {
    board.playable({ color: "w", onMove: ({ from, to }) => answer(new Chess(board.fen).move({ from, to, promotion: "q" })) });
  }
  async function check() {
    const run = ++version;
    const game = new Chess(position);
    board.playable(null);
    board.set(position);
    show("Pawn to f7, check.", "Your queen guards the pawn, so the king can’t take it.");
    await board.play(game.move("f7+"));
    if (version !== run) return;
    board.arrow("h5", "f7", "good");
    await wait(1200);
    if (version !== run) return;
    board.clear();
    await board.play(game.move("Rxf7"));
    if (version !== run) return;
    finish(game.fen());
  }
  function finish(fen: string) {
    board.ring("f7", "good");
    show("Their own rook blocks the way out.", "Now give checkmate.", button("Show the move", () => void mate(fen, "Qh8#")));
    listen(move => {
      if (move.san.endsWith("#")) { void mate(fen, move.san); return; }
      board.set(fen);
      finish(fen);
      caption.textContent = "Not checkmate yet. Your rook on h1 can guard your queen.";
    });
  }
  async function mate(fen: string, san: string) {
    const run = ++version;
    board.playable(null);
    board.set(fen);
    await board.play(new Chess(fen).move(san));
    if (version !== run) return;
    board.arrow("h1", "h8", "good");
    board.ring("g8", "threat");
    const own = document.createElement("a");
    own.href = "/games";
    own.textContent = root.querySelector(".welcome-link")!.firstChild!.textContent!.trim() + " →";
    show("Checkmate.", "This is what we do with the mistakes in your own games.", own);
  }
  reset.onclick = begin;
  begin();
}

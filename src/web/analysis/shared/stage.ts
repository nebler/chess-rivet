import { legalTargets, type Destination } from "../../boardTargets.ts";
import { boardGrip, dragging, gripOffsetY, navigateBoard, type BoardGrip } from "../../boardGrip.ts";
import { Chess, type Square } from "chess.js";
import { attachMarks, buildArrow, pos } from "../../marks.ts";
import { playSound } from "../../boardTools.ts";
import "./shared.css";

/**
 * The Analysis board. Pieces are their own elements, so a move slides and a capture fades;
 * arrows draw from tail to head. It moves only transform, opacity and clip-path.
 */

export type Tone = "threat" | "good" | "played";
export interface MoveRef { readonly from: string; readonly to: string; readonly san?: string; readonly promotion?: string }

export interface PlayOptions {
  readonly color: "w" | "b";
  readonly onMove: (move: MoveRef) => void;
}

const FILES = "abcdefgh";
const MOVE_MS = 300;
const TAP_MS = 120;
type Gesture = "key" | "tap" | "drop";
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class Stage {
  readonly el: HTMLElement;
  readonly #black: boolean;
  readonly #under: HTMLElement;
  readonly #pieces: HTMLElement;
  readonly #over: HTMLElement;
  readonly #at = new Map<string, HTMLImageElement>();
  #fen = new Chess().fen();
  #play: PlayOptions | null = null;
  #selected: string | null = null;
  #targets = new Map<string, Destination>();
  #hover: HTMLElement | null = null;
  #gesture: Gesture | null = null;
  #drag: BoardGrip & {
    box: DOMRect; from: string; img: HTMLImageElement; ghost?: HTMLImageElement;
    moved: boolean; pointer: number; wasSelected: boolean; destination: string | null;
  } | null = null;

  constructor(owner: "white" | "black", options: { coords?: boolean } = {}) {
    this.#black = owner === "black";
    this.el = document.createElement("div");
    this.el.className = "an-stage";
    this.el.setAttribute("role", "img");
    this.#under = layer("an-stage-under");
    this.#pieces = layer("an-stage-pieces");
    this.#over = layer("an-stage-over");
    this.el.append(this.#under, this.#pieces, this.#over);
    if (options.coords) this.#coords();
    const marks = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    marks.setAttribute("class", "bd-user-marks");
    marks.setAttribute("viewBox", "0 0 8 8");
    marks.setAttribute("aria-hidden", "true");
    this.el.append(marks);
    attachMarks(marks, this.#black);
    this.el.addEventListener("pointerdown", (e) => this.#down(e));
    this.el.addEventListener("pointermove", (e) => this.#move(e));
    this.el.addEventListener("pointerup", (e) => this.#up(e));
    const cancel = (e: PointerEvent) => {
      if (this.#drag?.pointer !== e.pointerId) return;
      const destination = this.#drag.destination;
      this.#endDrag(true);
      // Scrolling from a target cancels the tap, leaving the piece selected.
      if (!destination) this.#select(null);
    };
    this.el.addEventListener("pointercancel", cancel);
    this.el.addEventListener("lostpointercapture", cancel);
  }

  get fen() { return this.#fen; }

  /** Show a position at once, and clear every mark. */
  set(fen: string) {
    this.#endDrag(true);
    this.el.dispatchEvent(new Event("clear-marks"));
    this.#fen = fen;
    this.#selected = null;
    this.#at.clear();
    const chess = new Chess(fen);
    const nodes: HTMLImageElement[] = [];
    for (const rank of chess.board()) for (const piece of rank) {
      if (!piece) continue;
      const img = pieceImage(piece.color, piece.type);
      this.#place(img, piece.square);
      this.#at.set(piece.square, img);
      nodes.push(img);
    }
    this.#pieces.replaceChildren(...nodes);
    this.clear();
    this.el.setAttribute("aria-label", `Chess position, ${this.#black ? "Black" : "White"} at the bottom`);
  }

  /** Play a legal move from the current position: the piece slides, a captured piece fades. */
  async play(move: MoveRef, animate = true): Promise<void> {
    const chess = new Chess(this.#fen);
    let made;
    try { made = chess.move({ from: move.from, to: move.to, promotion: move.promotion ?? move.san?.match(/=([QRBN])/)?.[1]?.toLowerCase() ?? "q" }); }
    catch { return; }
    this.el.dispatchEvent(new Event("clear-marks"));
    // Film playback needs time to read. A drop has already travelled the full distance.
    const ms = !animate || reduced() || this.#gesture === "key" || this.#gesture === "drop"
      ? 0 : this.#gesture === "tap" ? TAP_MS : MOVE_MS;
    this.#fen = chess.fen();
    this.#selected = null;
    this.#clear(".an-dest");
    const img = this.#at.get(made.from);
    const takenAt = made.isEnPassant() ? `${made.to[0]}${made.from[1]}` : made.to;
    const taken = made.captured ? this.#at.get(takenAt) : undefined;
    if (taken) {
      this.#at.delete(takenAt);
      taken.classList.remove("is-returning");
      if (!ms) taken.remove();
      else {
        taken.classList.add("is-taken");
        if (ms === TAP_MS) taken.classList.add("is-quick");
        setTimeout(() => taken.remove(), ms);
      }
    }
    const shift = (piece: HTMLImageElement, from: string, to: string, promotion?: string) => {
      this.#at.delete(from);
      this.#at.set(to, piece);
      piece.classList.remove("is-returning");
      if (ms) {
        piece.classList.add("is-moving");
        if (ms === TAP_MS) piece.classList.add("is-quick");
      }
      this.#place(piece, to);
      const finish = () => {
        piece.classList.remove("is-moving", "is-quick");
        if (promotion) piece.src = pieceSrc(made.color, promotion);
      };
      if (ms) setTimeout(finish, ms);
      else finish();
    };
    if (img) shift(img, made.from, made.to, made.promotion);
    if (made.isKingsideCastle() || made.isQueensideCastle()) {
      const rank = made.color === "w" ? "1" : "8";
      const [from, to] = made.isKingsideCastle() ? [`h${rank}`, `f${rank}`] : [`a${rank}`, `d${rank}`];
      const rook = this.#at.get(from);
      if (rook) shift(rook, from, to);
    }
    this.wash(made.from, made.to);
    if (ms) await wait(ms);
  }

  /** Tint the two squares of the last move. */
  wash(from: string, to: string) {
    this.#clear(".an-wash");
    for (const square of [from, to]) this.#under.append(this.#cell("an-wash", square));
  }

  ring(square: string, tone: Tone) {
    this.#under.append(this.#cell(`an-ring t-${tone}`, square));
  }

  check(square: string) {
    this.#under.append(this.#cell("bd-check", square));
  }

  shade(square: string) {
    this.#under.prepend(this.#cell("an-mate-shade", square));
  }

  cue(square: string) {
    const cue = this.#cell("an-square-cue", square);
    this.#over.append(cue);
    setTimeout(() => cue.remove(), 1000);
  }

  ghost(square: string, color: string, type: string) {
    const ghost = pieceImage(color, type);
    ghost.classList.add("an-ghost");
    this.#place(ghost, square);
    this.#over.append(ghost);
  }

  /** A dotted move path under the pieces, separate from a tactical arrow. */
  trace(from: string, to: string) {
    const [x, y] = this.#xy(from);
    const [endX, endY] = this.#xy(to);
    const dx = endX! - x!, dy = endY! - y!;
    const path = document.createElement("div");
    path.className = "an-trace";
    path.style.left = `${(x! + .5) * 12.5}%`;
    path.style.top = `${(y! + .5) * 12.5}%`;
    path.style.width = `${(Math.hypot(dx, dy) - .4) * 12.5}%`;
    path.style.rotate = `${Math.atan2(dy, dx)}rad`;
    this.#under.append(path);
  }

  /** The same bent route as the review board for a knight fork. */
  knightArrow(from: string, to: string, tone: Tone) {
    const geometry = buildArrow(pos(from, this.#black), pos(to, this.#black), false, .36);
    if (!geometry) return;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", `an-knight-arrow t-${tone}`);
    svg.setAttribute("viewBox", "0 0 8 8");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", geometry.d);
    svg.append(path);
    this.#over.append(svg);
  }

  /** An arrow from square to square. `thin` is for supporting arrows (guards, other options). */
  arrow(from: string, to: string, tone: Tone, options: { thin?: boolean; delay?: number; stopShort?: boolean } = {}) {
    const [x1, y1] = this.#xy(from).map((v) => v + 0.5) as [number, number];
    const [x2, y2] = this.#xy(to).map((v) => v + 0.5) as [number, number];
    const length = Math.hypot(x2 - x1, y2 - y1);
    if (!length) return;
    const ux = (x2 - x1) / length, uy = (y2 - y1) / length;
    const short = length < 1.5 && !options.stopShort;
    const start = short ? 0 : 0.3, end = options.stopShort ? 0.4 : short ? 0.31 : 0.12;
    const el = document.createElement("div");
    el.className = `an-arrow t-${tone}${options.thin ? " thin" : ""}`;
    el.style.left = `${((x1 + ux * start) / 8) * 100}%`;
    el.style.top = `${((y1 + uy * start) / 8) * 100}%`;
    el.style.width = `${((length - start - end) / 8) * 100}%`;
    el.style.rotate = `${Math.atan2(uy, ux)}rad`;
    if (options.delay) el.style.transitionDelay = `${options.delay}ms`;
    el.append(document.createElement("i"));
    this.#over.append(el);
  }

  /** A small label in a square's corner, e.g. a win chance. */
  tag(square: string, text: string, tone: Tone, low = false) {
    const cell = this.#cell(`an-tag t-${tone}${low ? " low" : ""}`, square);
    const b = document.createElement("b");
    b.textContent = text;
    cell.append(b);
    this.#over.append(cell);
  }

  /** Remove arrows, rings, tags and washes. */
  clear() {
    this.#under.replaceChildren();
    this.#over.replaceChildren();
  }

  /** Move the board's single tab stop to a square, so keyboard focus lands on a piece rather than a corner. */
  rove(square: string) {
    const key = this.el.querySelector<HTMLButtonElement>(`.an-key[data-square="${square}"]`);
    if (!key || key.tabIndex === 0) return;
    this.el.querySelector('.an-key[tabindex="0"]')?.setAttribute("tabindex", "-1");
    key.tabIndex = 0;
  }

  /** Square questions use the same keyboard grid, with no piece movement. */
  pickSquare(prompt: string, pick: (square: Square) => void) {
    this.playable(null);
    this.el.setAttribute("role", "group");
    this.el.setAttribute("aria-label", prompt);
    this.#keys(null, pick);
  }

  playable(options: PlayOptions | null) {
    this.#endDrag(true);
    this.#clear(".an-key, .an-promote");
    this.el.setAttribute("role", options ? "group" : "img");
    this.#play = options;
    this.#selected = null;
    this.#targets.clear();
    this.#clear(".an-dest");
    this.#clear(".an-sel");
    this.el.classList.toggle("is-playable", !!options);
    if (!options) return;
    this.el.setAttribute("aria-label", `Chessboard, ${this.#black ? "Black" : "White"} at the bottom. Arrow keys move, Enter or Space selects, Escape cancels.`);
    this.#keys(options.color);
  }

  #keys(color: "w" | "b" | null, pick?: (square: Square) => void) {
    const chess = new Chess(this.#fen);
    const names = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
    const squares = chess.board().flat().map((_, i) => `${FILES[i % 8]}${8 - Math.floor(i / 8)}` as Square);
    if (this.#black) squares.reverse();
    const keys = squares.map((square, i) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "an-key";
      button.tabIndex = i === 56 ? 0 : -1;
      const piece = chess.get(square);
      button.dataset.square = square;
      if (piece?.color === color) button.setAttribute("aria-pressed", "false");
      if (pick) button.classList.add("an-pick");
      button.dataset.label = square + (piece ? ` ${piece.color === "w" ? "white" : "black"} ${names[piece.type]}` : " empty");
      button.setAttribute("aria-label", button.dataset.label);
      this.#place(button, square);
      button.onfocus = () => {
        if (button.tabIndex === 0) return;
        this.el.querySelector('.an-key[tabindex="0"]')?.setAttribute("tabindex", "-1");
        button.tabIndex = 0;
      };
      button.onkeydown = e => {
        if (e.key === "Escape") { this.#endDrag(true); this.#select(null); return; }
        navigateBoard(e, keys, button, !!this.#drag);
      };
      button.onclick = e => {
        if (pick) {
          if (!document.documentElement.hasAttribute("data-drawing")) pick(square);
          return;
        }
        // A pointer press already went through the board's capture handlers.
        if (e.detail !== 0) return;
        if (this.#selected && this.#targets.has(square)) this.#commit(this.#selected, square, "key");
        else this.#select(piece?.color === color && this.#selected !== square ? square : null);
      };
      this.el.append(button);
      return button;
    });
  }

  #xy(square: string): [number, number] {
    const file = FILES.indexOf(square[0]!);
    const rank = Number(square[1]) - 1;
    return this.#black ? [7 - file, rank] : [file, 7 - rank];
  }

  #place(el: HTMLElement, square: string) {
    const [x, y] = this.#xy(square);
    // `translate`, not `transform`, so `scale` (a lifted or captured piece) scales the piece where it stands.
    el.style.translate = `${x * 100}% ${y * 100}%`;
  }

  #cell(className: string, square: string) {
    const el = document.createElement("span");
    el.className = `an-cell ${className}`;
    this.#place(el, square);
    return el;
  }

  #clear(selector: string) {
    for (const el of this.el.querySelectorAll(selector)) el.remove();
  }

  #coords() {
    for (let i = 0; i < 8; i++) {
      const file = this.#cell("an-coord file", `${FILES[this.#black ? 7 - i : i]}${this.#black ? 8 : 1}`);
      file.textContent = FILES[this.#black ? 7 - i : i]!;
      const rank = this.#cell("an-coord rank", `${this.#black ? "h" : "a"}${this.#black ? i + 1 : 8 - i}`);
      rank.textContent = String(this.#black ? i + 1 : 8 - i);
      file.classList.toggle("on-dark", i % 2 === 0);
      rank.classList.toggle("on-dark", i % 2 !== 0);
      this.#over.after(file, rank);
    }
  }

  #squareAt(x: number, y: number, box = this.el.getBoundingClientRect()): string | null {
    const col = Math.floor(((x - box.left) / box.width) * 8);
    const row = Math.floor(((y - box.top) / box.height) * 8);
    if (col < 0 || col > 7 || row < 0 || row > 7) return null;
    return this.#black ? `${FILES[7 - col]}${row + 1}` : `${FILES[col]}${8 - row}`;
  }

  #legal(from: string | null) {
    if (from) {
      try { return legalTargets(new Chess(this.#fen), from); }
      catch { /* No destinations for a partial position. */ }
    }
    return new Map<string, Destination>();
  }

  #select(square: string | null) {
    if (square === this.#selected) return;
    const previous = this.#targets;
    this.#selected = square;
    this.#clear(".an-dest");
    this.#clear(".an-sel");
    const targets = this.#targets = this.#legal(square);
    for (const key of this.el.querySelectorAll<HTMLButtonElement>(".an-key")) {
      const name = key.dataset.square!;
      if (name === square || key.ariaPressed === "true") key.ariaPressed = String(name === square);
      if (previous.get(name) !== targets.get(name)) {
        const capture = targets.get(name) === "capture" ? " capture" : "";
        key.setAttribute("aria-label", key.dataset.label! + capture + (targets.has(name) ? " legal destination" : ""));
      }
    }
    if (!square) return;
    this.#under.append(this.#cell("an-sel", square));
    for (const [to, target] of targets) {
      const marker = this.#cell(`an-dest${target === "capture" ? " cap" : ""}`, to);
      marker.dataset.dest = to;
      this.#under.append(marker);
    }
  }

  #down(e: PointerEvent) {
    if (this.#drag || !this.#play || e.button !== 0 || this.el.querySelector(".an-promote")) return;
    const box = this.el.getBoundingClientRect();
    const square = this.#squareAt(e.clientX, e.clientY, box);
    if (!square) return;
    // A destination tap can still be cancelled by leaving the square before release.
    const from = this.#selected && this.#targets.has(square) ? this.#selected : square;
    const chess = new Chess(this.#fen);
    const piece = chess.get(from as Square);
    const img = this.#at.get(from);
    if (!piece || !img || piece.color !== this.#play.color || chess.turn() !== this.#play.color) { this.#select(null); return; }
    e.preventDefault();
    this.el.setPointerCapture(e.pointerId);
    this.#drag = {
      box, from, img, ...boardGrip(e, box, ...this.#xy(from)), moved: false, pointer: e.pointerId,
      wasSelected: this.#selected === square, destination: square === from ? null : square,
    };
    if (from !== square) return this.#markOver(square);
    // Keep keyboard navigation and Escape on the piece that was picked up.
    const key = this.el.querySelector<HTMLButtonElement>(`.an-key[data-square="${square}"]`);
    key?.focus({ preventScroll: true });
    this.#select(square);
  }

  #markOver(square: string | null) {
    if ((this.#hover?.dataset.dest ?? null) === square) return;
    this.#hover?.classList.remove("an-hover");
    this.#hover = square ? this.#under.querySelector(`[data-dest="${square}"]`) : null;
    this.#hover?.classList.add("an-hover");
  }

  #move(e: PointerEvent) {
    const drag = this.#drag;
    if (!drag || drag.pointer !== e.pointerId) return;
    const box = drag.box;
    const over = this.#squareAt(e.clientX, e.clientY, box);
    if (drag.destination) return this.#markOver(over === drag.destination ? over : null);
    if (!drag.moved) {
      if (!dragging(drag, e)) return;
      drag.ghost = drag.img.cloneNode(false) as HTMLImageElement;
      drag.ghost.className = "an-piece an-origin";
      drag.ghost.setAttribute("aria-hidden", "true");
      this.#place(drag.ghost, drag.from);
      this.#under.append(drag.ghost);
      drag.moved = true;
      drag.img.classList.remove("is-returning");
      drag.img.classList.add("is-dragged");
      drag.img.classList.toggle("touch-lift", drag.touch);
    }
    this.#markOver(over && this.#targets.has(over) ? over : null);
    const dx = e.clientX - drag.originX, dy = gripOffsetY(drag, e.clientY, box, drag.img);
    const [x, y] = this.#xy(drag.from);
    drag.img.style.translate = `${x * box.width / 8 + dx}px ${y * box.height / 8 + dy}px`;
  }

  #up(e: PointerEvent) {
    const drag = this.#drag;
    if (!drag || drag.pointer !== e.pointerId) return;
    const to = this.#squareAt(e.clientX, e.clientY);
    // A fast flick can end before the browser delivers a single pointermove.
    const legal = to && this.#targets.has(to) &&
      (drag.destination ? drag.destination === to : drag.moved || dragging(drag, e));
    this.#endDrag(!legal);
    if (legal) this.#commit(drag.from, to!, drag.destination ? "tap" : "drop");
    else if (!drag.moved && drag.wasSelected) this.#select(null);
  }

  #endDrag(back: boolean) {
    const drag = this.#drag;
    if (!drag) return;
    this.#markOver(null);
    drag.ghost?.remove();
    drag.img.style.removeProperty("--lift-scale");
    drag.img.classList.remove("is-dragged", "touch-lift");
    if (back && drag.moved) {
      drag.img.classList.add("is-returning");
      this.#place(drag.img, drag.from);
    }
    if (this.el.hasPointerCapture(drag.pointer)) this.el.releasePointerCapture(drag.pointer);
    this.#drag = null;
  }

  #commit(from: string, to: string, gesture: Gesture) {
    this.#select(null);
    const piece = new Chess(this.#fen).get(from as Square);
    const commit = (move: MoveRef) => {
      if (!this.#play) return;
      this.el.dispatchEvent(new Event("clear-marks"));
      const capture = this.#at.has(to) || (piece?.type === "p" && from[0] !== to[0]);
      // Both play modes call play() synchronously with a validated move, sometimes a new object.
      this.#gesture = gesture;
      try { this.#play.onMove(move); }
      finally { this.#gesture = null; }
      playSound(capture ? "capture" : "move");
    };
    if (piece?.type !== "p" || !/[18]$/.test(to)) {
      commit({ from, to });
      return;
    }
    const img = this.#at.get(from);
    if (img) this.#place(img, from);
    const menu = layer("an-promote");
    menu.setAttribute("role", "group");
    menu.setAttribute("aria-label", "Promote pawn");
    const keys = this.el.querySelectorAll<HTMLButtonElement>(".an-key");
    keys.forEach(key => key.disabled = true);
    const cancel = () => {
      menu.remove();
      keys.forEach(key => key.disabled = false);
      this.el.querySelector<HTMLButtonElement>('.an-key[tabindex="0"]')?.focus();
    };
    menu.onkeydown = e => { if (e.key === "Escape") cancel(); };
    for (const [promotion, name] of Object.entries({ q: "Queen", r: "Rook", b: "Bishop", n: "Knight", "": "Cancel" })) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "control";
      button.textContent = name;
      button.onclick = () => {
        if (!promotion) return cancel();
        cancel();
        commit({ from, to, promotion });
      };
      menu.append(button);
    }
    this.el.append(menu);
    menu.querySelector("button")?.focus();
  }
}

function layer(className: string) {
  const el = document.createElement("div");
  el.className = className;
  return el;
}

const pieceSrc = (color: string, type: string) => `/drills/pieces/${color}${type.toUpperCase()}.svg`;

export function pieceImage(color: string, type: string) {
  const img = document.createElement("img");
  img.className = "an-piece";
  img.src = pieceSrc(color, type);
  img.alt = "";
  img.draggable = false;
  return img;
}

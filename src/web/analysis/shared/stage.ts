import { markPaths, type Mark } from "../../marks/marks.ts";
import { legalTargets, type Destination } from "../../boardTargets.ts";
import { boardGrip, dragging, gripOffsetY, navigateBoard, type BoardGrip } from "../../boardGrip.ts";
import { gradeMarks, gradeName } from "../../vocab.ts";
import type { MoveGrade } from "../../../server/analysis/review-types.ts";
import { travel } from "./step.ts";
import { Chess, type Move, type Square } from "chess.js";
import { attachMarks, buildArrow, pos } from "../../marks.ts";
import { playSound } from "../../boardTools.ts";
import { describePressure, pressure } from "./pressure.ts";
import "./shared.css";
import "./pressure.css";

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

export function gradeBadge(grade: MoveGrade) {
  const badge = document.createElement("span");
  badge.className = "an-grade";
  badge.dataset.grade = grade;
  badge.title = gradeName[grade];
  badge.setAttribute("aria-label", badge.title);
  if (grade === "book") {
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 16 16");
    icon.setAttribute("aria-hidden", "true");
    const pages = document.createElementNS(icon.namespaceURI, "path");
    pages.setAttribute("d", "M8 4Q5 2 1 3V13Q5 12 8 14Q11 12 15 13V3Q11 2 8 4V14");
    icon.append(pages);
    badge.append(icon);
  } else badge.textContent = { ...gradeMarks, good: "✓", best: "★", forced: "!" }[grade];
  return badge;
}

export class Stage {
  readonly #arrows = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  #settle: (() => void) | undefined;
  readonly el: HTMLElement;
  readonly #black: boolean;
  readonly #under: HTMLElement;
  readonly #pieces: HTMLElement;
  readonly #over: HTMLElement;
  readonly #at = new Map<string, HTMLImageElement>();
  #fen = new Chess().fen();
  #pressure: HTMLElement | null = null;
  /** Where the inspection text goes instead of straight under the board, when a screen needs that place. */
  pressureHost: (() => HTMLElement | null) | null = null;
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
    this.#arrows.setAttribute("viewBox", "0 0 8 8");
    this.#arrows.setAttribute("class", "an-arrows");
    this.#arrows.setAttribute("aria-hidden", "true");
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
    this.#settle?.();
    this.#endDrag(true);
    this.inspectable(false);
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
  async play(move: MoveRef, animate = true, duration = MOVE_MS): Promise<void> {
    const chess = new Chess(this.#fen);
    let made;
    try { made = chess.move({ from: move.from, to: move.to, promotion: move.promotion ?? move.san?.match(/=([QRBN])/)?.[1]?.toLowerCase() ?? "q" }); }
    catch { return; }
    const ms = !animate || reduced() || this.#gesture === "key" || this.#gesture === "drop"
      ? 0 : this.#gesture === "tap" ? TAP_MS : duration;
    return this.#travel(made, false, ms);
  }

  /** Replay the final ply of a jump, or undo one ply from its recorded position. */
  step(move: Move, reverse = false) {
    const start = reverse ? move.after : move.before;
    if (this.#fen !== start) this.set(start);
    void this.#travel(move, reverse, reduced() ? 0 : 225);
  }

  async #travel(move: Move, reverse: boolean, ms: number) {
    this.#settle?.();
    this.#endDrag(true);
    this.inspectable(false);
    this.el.dispatchEvent(new Event("clear-marks"));
    this.#select(null);
    const { slides, capture, promoteTo, fen } = travel(move, reverse);
    // Commit the logical position immediately. The next step can synchronously
    // finish this one, including a promotion, before looking up its own pieces.
    this.#fen = fen;
    const animations: Animation[] = [];
    const moving: HTMLImageElement[] = [];
    const taken = capture && !reverse ? this.#at.get(capture.at) : undefined;
    if (capture && taken) {
      this.#at.delete(capture.at);
      taken.classList.add("is-taken");
      if (ms) animations.push(taken.animate({ opacity: [1, 0] }, { delay: ms * .48, duration: ms * .44, fill: "both" }));
    }
    for (const { from, to } of slides) {
      const piece = this.#at.get(from);
      if (!piece) continue;
      this.#at.delete(from);
      this.#at.set(to, piece);
      moving.push(piece);
      piece.classList.remove("is-returning");
      this.#place(piece, to);
      if (!ms) continue;
      piece.classList.add("is-moving");
      const [x, y] = this.#xy(from), [u, v] = this.#xy(to);
      const start = `translate(${(x - u) * 100}%, ${(y - v) * 100}%)`;
      animations.push(piece.animate({ transform: [start, "translate(0%, 0%)"] },
        { duration: ms, easing: "cubic-bezier(.27,.05,.22,1)" }));
    }
    if (capture && reverse) {
      const restored = pieceImage(capture.color, capture.type);
      this.#place(restored, capture.at);
      this.#at.set(capture.at, restored);
      this.#pieces.append(restored);
      if (ms) animations.push(restored.animate({ opacity: [0, 1] }, { delay: ms * .22, duration: ms * .62, fill: "both" }));
    }
    if (!reverse) this.wash(move.from, move.to);
    const finish = () => {
      for (const animation of animations) animation.cancel();
      for (const piece of moving) piece.classList.remove("is-moving");
      taken?.remove();
      if (promoteTo && moving[0]) moving[0].src = pieceSrc(move.color, promoteTo);
      this.#settle = undefined;
    };
    this.#settle = finish;
    if (ms) await wait(ms);
    if (this.#settle === finish) finish();
  }

  /** A lesson can mute unrelated pieces while retaining the complete position. */
  spotlight(squares: ReadonlySet<string> | null) {
    for (const [square, img] of this.#at) img.classList.toggle("an-muted", !!squares && !squares.has(square));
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

  #path(d: string, classes: string) {
    if (!this.#arrows.parentElement) this.#over.prepend(this.#arrows);
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("class", classes);
    path.setAttribute("d", d);
    this.#arrows.append(path);
    return path;
  }

  knightArrow(from: string, to: string, tone: Tone) {
    const shape = buildArrow(pos(from, this.#black), pos(to, this.#black), false, 0, 0);
    if (shape) this.#path(shape.d, "an-knight-arrow t-" + tone);
  }

  /** One silhouette per arrow so the head and shaft share a single opacity. */
  arrow(from: string, to: string, tone: Tone, options: { thin?: boolean; delay?: number; stopShort?: boolean } = {}) {
    const [x, y] = this.#xy(from), [u, v] = this.#xy(to);
    const length = Math.hypot(u - x, v - y) - (options.stopShort ? .36 : 0);
    if (length <= 0) return;
    const stem = options.thin ? .059 : .078;
    const wing = options.thin ? .175 : .218;
    const base = length - (options.thin ? .30 : .36);
    const d = `M0 ${-stem}H${base}V${-wing}L${length} 0 ${base} ${wing}V${stem}H0A${stem} ${stem} 0 0 1 0 ${-stem}Z`;
    const path = this.#path(d, "an-arrow t-" + tone);
    path.setAttribute("transform", `translate(${x + .5} ${y + .5}) rotate(${Math.atan2(v - y, u - x) * 180 / Math.PI})`);
    if (options.delay) path.style.transitionDelay = options.delay + "ms";
    return path;
  }

  /** Draw one mark of a replay. It grows out of the piece it belongs to. */
  mark(mark: Mark) {
    if (mark.kind === "tilt") {
      this.#at.get(mark.at)?.classList.add("mk-loose");
      return;
    }
    const { origin, paths } = markPaths(mark, this.#black);
    for (const { d, turn } of paths) {
      const path = this.#path(d, "mk");
      path.dataset.by = mark.by;
      if (turn) path.style.transform = turn;
      if (reduced()) path.animate({ opacity: [0, 1] }, 120);
      // The end of a guard's bar comes off; everything else grows from its own piece.
      else if (turn) path.animate({ transform: ["none", "none", turn], offset: [0, .3, 1] }, { duration: 420, easing: "cubic-bezier(.23,1,.32,1)" });
      else {
        path.style.transformOrigin = `${origin.x}px ${origin.y}px`;
        path.animate({ transform: ["scale(.2)", "scale(1)"], opacity: [0, 1] }, { duration: 300, easing: "cubic-bezier(.23,1,.32,1)" });
      }
    }
  }

  badge(square: string, grade: MoveGrade) {
    this.#clear(".an-badge");
    const corner = this.#cell("an-badge", square);
    const [x, y] = this.#xy(square);
    corner.classList.toggle("edge", x === 7);
    corner.classList.toggle("top", y === 0);
    corner.append(gradeBadge(grade));
    this.#over.append(corner);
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
    this.#dismissPressure();
    for (const img of this.#at.values()) img.classList.remove("mk-loose");
    this.#under.replaceChildren();
    this.#arrows.replaceChildren();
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

  /** Opt in only on a revealed replay frame. Advancing or entering practice ends inspection. */
  inspectable(enabled: boolean, history?: (square: Square) => string | undefined) {
    if (this.#pressure) {
      this.#dismissPressure();
      this.#pressure.remove();
      this.#pressure = null;
      this.#clear(".an-inspect");
      this.el.removeAttribute("aria-description");
      this.el.setAttribute("role", "img");
    }
    if (!enabled || this.#play || this.el.querySelector(".an-key")) return;
    const panel = this.#pressure = layer("an-pressure");
    panel.setAttribute("role", "status");
    const host = this.pressureHost?.();
    if (host) host.replaceChildren(panel); else this.el.after(panel);
    this.el.setAttribute("role", "group");
    this.el.setAttribute("aria-description", "Select any square to see who covers it. Select again or press Escape to close.");
    const board = new Chess(this.#fen);
    this.#keys(null, square => {
      const same = panel.dataset.square === square;
      this.#dismissPressure();
      if (same) return;
      panel.dataset.square = square;
      this.el.classList.add("is-inspecting");
      this.#under.append(this.#cell("an-pressure-mark an-pressure-target", square));
      const info = pressure(board, square);
      for (const { squares, tone } of info.groups) for (const from of squares) {
        this.#under.append(this.#cell("an-pressure-mark t-" + tone, from));
        this.arrow(from, square, tone, { thin: true, stopShort: true })?.classList.add("an-pressure-mark");
      }
      describePressure(panel, info, history?.(square));
    });
  }

  #dismissPressure() {
    if (!this.#pressure?.dataset.square) return;
    this.#clear(".an-pressure-mark");
    this.el.classList.remove("is-inspecting");
    delete this.#pressure.dataset.square;
    this.#pressure.replaceChildren();
  }

  playable(options: PlayOptions | null) {
    this.inspectable(false);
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
      if (pick) button.classList.add(this.#pressure ? "an-inspect" : "an-pick");
      button.dataset.label = square + (piece ? ` ${piece.color === "w" ? "white" : "black"} ${names[piece.type]}` : " empty");
      button.setAttribute("aria-label", button.dataset.label);
      this.#place(button, square);
      button.onfocus = () => {
        if (button.tabIndex === 0) return;
        this.el.querySelector('.an-key[tabindex="0"]')?.setAttribute("tabindex", "-1");
        button.tabIndex = 0;
      };
      button.onkeydown = e => {
        if (e.key === "Escape") { this.#dismissPressure(); this.#endDrag(true); this.#select(null); return; }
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
    this.#settle?.();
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

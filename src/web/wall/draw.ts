import type { Replay } from "./replay.ts";

/**
 * Small boards are drawn, not built. A wall of 188 boards has 6,000 pieces, and as elements each one is
 * placed by its own transform: the browser then sorts thousands of them into layers on every step.
 * A canvas repaints only the squares that changed.
 */
const codes = ["wK", "wQ", "wR", "wB", "wN", "wP", "bK", "bQ", "bR", "bB", "bN", "bP"];
const LAST = 16;

export interface DrawnBoard { readonly replay: Replay; readonly at: number }

/** What each of the 64 squares shows, as seen by the owner: a piece (1-12), plus 16 on the last move. */
export function squares({ replay, at }: DrawnBoard) {
  const out = new Uint8Array(64);
  const seat = (square: number) => replay.flipped ? 63 - square : square;
  for (const piece of replay.pieces(at)) if (!piece.taken) out[seat(piece.square)] = codes.indexOf(piece.code) + 1;
  for (const square of replay.last(at) ?? []) out[seat(square)]! += LAST;
  return out;
}

/** Whole pixels per square, so neighbours never bleed into each other. CSS scales the board to its exact size. */
export const boardPixels = (size: number) => 8 * Math.max(1, Math.ceil(size * devicePixelRatio / 8));

/** Keep every `canvas[data-game]` inside `root` in step with its `data-at` and width. Returns how to stop. */
export function drawBoards(root: HTMLElement, find: (id: string) => Replay | undefined) {
  const shown = new WeakMap<HTMLCanvasElement, { cell: number; squares: Uint8Array }>();
  let artwork: HTMLImageElement[] | undefined;
  let sheet: { cell: number; canvas: HTMLCanvasElement } | undefined;
  let highlight = "";

  function sprites(cell: number) {
    if (sheet?.cell === cell) return sheet.canvas;
    const canvas = document.createElement("canvas");
    canvas.width = cell * codes.length;
    canvas.height = cell;
    const context = canvas.getContext("2d")!;
    artwork!.forEach((image, i) => context.drawImage(image, (i + .03) * cell, .03 * cell, .94 * cell, .94 * cell));
    sheet = { cell, canvas };
    return canvas;
  }
  function draw(canvas: HTMLCanvasElement) {
    const replay = find(canvas.dataset.game!);
    if (!artwork || !replay) return;
    const cell = canvas.width / 8;
    let board = shown.get(canvas);
    // A new width empties the canvas.
    if (board?.cell !== cell) shown.set(canvas, board = { cell, squares: new Uint8Array(64) });
    const next = squares({ replay, at: Number(canvas.dataset.at) });
    const context = canvas.getContext("2d")!;
    const sheet = sprites(cell);
    context.fillStyle = highlight;
    for (let i = 0; i < 64; i++) {
      const value = next[i]!;
      if (value === board.squares[i]) continue;
      const x = (i % 8) * cell, y = (i >> 3) * cell;
      context.clearRect(x, y, cell, cell);
      if (value & LAST) context.fillRect(x, y, cell, cell);
      const piece = value % LAST;
      if (piece) context.drawImage(sheet, (piece - 1) * cell, 0, cell, cell, x, y, cell, cell);
    }
    board.squares = next;
  }
  /** The last-move tint belongs to the theme. Read it once per theme, never while stepping. */
  function redraw() {
    const probe = document.createElement("i");
    probe.className = "wl-last";
    root.append(probe);
    highlight = getComputedStyle(probe).backgroundColor;
    probe.remove();
    for (const canvas of root.querySelectorAll<HTMLCanvasElement>("canvas[data-game]")) {
      canvas.width = canvas.width;
      shown.delete(canvas);
      draw(canvas);
    }
  }

  const boards = new MutationObserver(changes => {
    const changed = new Set<HTMLCanvasElement>();
    for (const { target, addedNodes } of changes) {
      if (target instanceof HTMLCanvasElement) changed.add(target);
      for (const node of addedNodes) if (node instanceof HTMLElement) {
        if (node instanceof HTMLCanvasElement) changed.add(node);
        else for (const canvas of node.querySelectorAll("canvas")) changed.add(canvas);
      }
    }
    changed.forEach(draw);
  });
  boards.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-at", "data-game", "width"] });
  const theme = new MutationObserver(redraw);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  void Promise.all(codes.map(async code => {
    const image = new Image();
    image.src = `/drills/pieces/${code}.svg`;
    await image.decode();
    return image;
  })).then(images => { artwork = images; redraw(); }, () => { /* The colours and bars still tell the story. */ });
  return () => { boards.disconnect(); theme.disconnect(); };
}

import type { GameRecord } from "../../domain/types.ts";

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, ...children: Array<Node | string>) {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
}

export function link(text: string, href: string, className = "") {
  const node = el("a", text);
  node.href = href;
  node.className = className;
  return node;
}

export function button(text: string, action: () => void) {
  const node = el("button", text);
  node.type = "button";
  node.className = "control";
  node.addEventListener("click", action);
  return node;
}

export function message(text: string, role = "status") {
  const node = el("p", text);
  node.setAttribute("role", role);
  return node;
}

export function errorText(error: unknown) {
  return error instanceof TypeError || error instanceof DOMException
    ? "Could not reach the server."
    : error instanceof Error ? error.message : "Something went wrong.";
}

/** A square mark for a result, like a board square: W, L or D. */
export function resultMark(result: GameRecord["result"]) {
  const mark = el("span", ({ win: "W", loss: "L", draw: "D" } as const)[result] ?? "–");
  mark.className = "result-mark";
  mark.dataset.result = result;
  mark.setAttribute("aria-hidden", "true");
  return mark;
}

/** Win chance before and after the move, drawn as one bar with the lost part in the signal colour. */
export function swing(before: number, after: number) {
  const from = Math.round(before);
  const to = Math.round(after);
  const bar = el("span");
  bar.className = "swing-bar";
  const clamp = (value: number) => Math.max(0, Math.min(100, value));
  bar.style.setProperty("--low", `${clamp(Math.min(from, to))}%`);
  bar.style.setProperty("--high", `${clamp(Math.max(from, to))}%`);
  bar.setAttribute("aria-hidden", "true");
  const figures = el("span", el("strong", `${from}%`), " → ", el("strong", `${to}%`));
  figures.className = "swing-figures";
  const block = el("p", el("span", "Win chance"), figures, bar);
  block.className = "swing";
  block.dataset.direction = to < from ? "drop" : "gain";
  return block;
}

/** The move as a chess book prints it: "4…" for Black, "4." for White, then the move. */
export function moveNumberText(moveNumber: number, color: GameRecord["color"]) {
  return `${moveNumber}${color === "black" ? "…" : "."}`;
}

/** The annotation a turning point earns: "??" for a blunder-sized drop, "?" for a mistake. */
export function annotation(kind: string) {
  return kind === "mistake" ? "?" : "??";
}

/** "4… g6??" set large, with the marks in the mistake colour. */
export function annotatedMove(moveNumber: number, color: GameRecord["color"], san: string, mark: string, tone: "bad" | "good" = "bad") {
  const no = el("span", moveNumberText(moveNumber, color));
  no.className = "no";
  const ann = el("span", mark);
  ann.className = `ann ${tone}`;
  const node = el("p", no, san, ann);
  node.className = "annot";
  node.setAttribute("aria-label", `Move ${moveNumber} for ${color === "black" ? "Black" : "White"}, ${san}, ${mark === "??" ? "a blunder" : mark === "?" ? "a mistake" : "a good move"}`);
  return node;
}

export interface TracePoint { readonly ply: number; readonly before: number; readonly after: number }

/**
 * The win-chance line across a game, drawn from its turning points: level where nothing was
 * recorded, a step at each turning point, and the biggest one as a cliff in the mistake colour.
 */
export function winTrace(points: readonly TracePoint[], focusPly: number, lastPly: number, labels: { before: string; after: string; end: string }) {
  const svgNs = "http://www.w3.org/2000/svg";
  const W = 600, H = 150, pad = 10;
  const sorted = [...points].sort((a, b) => a.ply - b.ply);
  const end = Math.max(lastPly, (sorted.at(-1)?.ply ?? 0) + 4, 10);
  const x = (ply: number) => (Math.max(0, ply) / end) * W;
  const y = (win: number) => pad + (1 - Math.max(0, Math.min(100, win)) / 100) * (H - 2 * pad);
  const path: Array<[number, number]> = [[0, sorted[0]?.before ?? 50]];
  let cliff: [[number, number], [number, number]] | null = null;
  for (const point of sorted) {
    const a: [number, number] = [point.ply - 1, point.before];
    const b: [number, number] = [point.ply, point.after];
    path.push(a, b);
    if (point.ply === focusPly) cliff = [a, b];
  }
  path.push([end, sorted.at(-1)?.after ?? 50]);
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("class", "trace-svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  const even = document.createElementNS(svgNs, "line");
  even.setAttribute("class", "even");
  even.setAttribute("x1", "0"); even.setAttribute("x2", String(W));
  even.setAttribute("y1", String(y(50))); even.setAttribute("y2", String(y(50)));
  const line = document.createElementNS(svgNs, "polyline");
  line.setAttribute("class", "line");
  line.setAttribute("points", path.map(([p, w]) => `${x(p).toFixed(1)},${y(w).toFixed(1)}`).join(" "));
  svg.append(even, line);
  const overlay = el("div");
  overlay.className = "trace-labels";
  overlay.setAttribute("aria-hidden", "true");
  const at = (node: HTMLElement, ply: number, win: number) => {
    node.style.left = `${(x(ply) / W) * 100}%`;
    node.style.top = `${(y(win) / H) * 100}%`;
    overlay.append(node);
    return node;
  };
  if (cliff) {
    const drop = document.createElementNS(svgNs, "line");
    drop.setAttribute("class", "cliff");
    drop.setAttribute("x1", x(cliff[0][0]).toFixed(1)); drop.setAttribute("y1", y(cliff[0][1]).toFixed(1));
    drop.setAttribute("x2", x(cliff[1][0]).toFixed(1)); drop.setAttribute("y2", y(cliff[1][1]).toFixed(1));
    svg.append(drop);
    const top = el("span");
    top.className = "pt ink";
    at(top, cliff[0][0], cliff[0][1]);
    const bottom = el("span");
    bottom.className = "pt";
    at(bottom, cliff[1][0], cliff[1][1]);
    const before = el("span", `${Math.round(cliff[0][1])}%`, el("small", labels.before));
    before.className = "k before";
    at(before, cliff[0][0], cliff[0][1]);
    const after = el("span", `${Math.round(cliff[1][1])}%`, el("small", labels.after));
    after.className = "k after";
    at(after, cliff[1][0], cliff[1][1]);
  }
  const evenLabel = el("span", "even");
  evenLabel.className = "even-l";
  at(evenLabel, end, 50);
  const endLabel = el("span", labels.end);
  endLabel.className = "end";
  at(endLabel, end, sorted.at(-1)?.after ?? 50);
  const figure = el("figure", svg, overlay);
  figure.className = "trace";
  return figure;
}

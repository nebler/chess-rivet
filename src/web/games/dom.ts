import type { GameSummary } from "../../domain/game-sheet.ts";
import type { GameRecord, MomentRecord } from "../../domain/types.ts";
import { symbolNode } from "../symbols.ts";
import { stateWords } from "../ui/state.ts";
import { gradeMarks, gradeName, mistakeLabel, savedGrade, vocab } from "../vocab.ts";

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
    ? stateWords.offline
    : error instanceof Error ? error.message : stateWords.failed;
}

/** What people really put in: a phone's space behind the word, "@name", or the address of their profile. */
export function nameField(input: HTMLInputElement) {
  input.addEventListener("input", () => {
    const name = input.value.replace(/^.*chess\.com\/(?:[a-z]{2}\/)?member\/([^/?#\s]*).*$/i, "$1").replace(/^[\s@]+|\s+$/g, "");
    if (name !== input.value) input.value = name;
  });
}

/** A square mark for a result, like a board square: W, L or D. */
export function resultMark(result: GameRecord["result"]) {
  const mark = el("span", ({ win: "W", loss: "L", draw: "D" } as const)[result] ?? "–");
  mark.className = "result-mark";
  mark.dataset.result = result;
  mark.setAttribute("aria-hidden", "true");
  return mark;
}

/**
 * Win chance before and after the move, drawn as one bar with the lost part in the signal colour.
 * `note` adds a small line under the bar, e.g. that the figure is an estimate, not a record.
 */
export function swing(before: number, after: number, trace?: SVGSVGElement, note?: string) {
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
  const block = el("p", el("span", vocab.winChance), figures, trace ?? bar);
  block.className = "swing";
  block.dataset.direction = to < from ? "drop" : "gain";
  if (note) {
    const small = el("small", note);
    small.className = "swing-note";
    block.append(small);
  }
  return block;
}

/** The move as a chess book prints it: "4…" for Black, "4." for White, then the move. */
export function moveNumberText(moveNumber: number, color: GameRecord["color"]) {
  return `${moveNumber}${color === "black" ? "…" : "."}`;
}

export function annotation(moment: Pick<MomentRecord, "kind" | "ply">, summary?: GameSummary | null) {
  const grade = savedGrade(moment.kind, moment.ply, summary);
  return grade && grade !== "good" ? gradeMarks[grade] : "";
}

/** One grade and at most one cause. A tactic symbol like ! would contradict the grade. */
export function mistakeTag(moment: MomentRecord, summary?: GameSummary | null) {
  const grade = savedGrade(moment.kind, moment.ply, summary);
  const tag = el("p", el("b", mistakeLabel(moment.kind, moment.ply, summary)));
  tag.className = "tag";
  if (grade === "blunder" || grade === "mistake") tag.prepend(symbolNode(grade));
  else if (grade && grade !== "good") tag.prepend(gradeMarks[grade]);
  return tag;
}

/** "4… g6??" set large, with the marks in the mistake colour. */
export function annotatedMove(moveNumber: number, color: GameRecord["color"], san: string, mark: string, tone: "bad" | "good" = "bad") {
  const no = el("span", moveNumberText(moveNumber, color));
  no.className = "no";
  const ann = el("span", mark);
  ann.className = `ann ${tone}`;
  const node = el("p", no, san, ann);
  node.className = "annot";
  // Reserve space for the move number and punctuation even on long promotions.
  node.style.setProperty("--move-length", String(san.length));
  const grade = (Object.keys(gradeMarks) as (keyof typeof gradeMarks)[]).find(key => gradeMarks[key] === mark);
  const label = grade ? ", " + gradeName[grade].toLowerCase() : "";
  node.setAttribute("aria-label", `Move ${moveNumber} for ${color === "black" ? "Black" : "White"}, ${san}${label}`);
  return node;
}

export interface TracePoint { readonly ply: number; readonly before: number; readonly after: number }

/** Join the recorded samples in move order, highlighting the featured move. */
export function winTrace(points: readonly TracePoint[], focusPly: number) {
  const svgNs = "http://www.w3.org/2000/svg";
  const W = 600, H = 100, pad = 6;
  const sorted = [...points].sort((a, b) => a.ply - b.ply);
  const start = sorted[0]?.ply ?? 0;
  const end = (sorted.at(-1)?.ply ?? 0) + 1;
  const x = (ply: number) => ((ply - start) / (end - start)) * W;
  const y = (win: number) => pad + (1 - Math.max(0, Math.min(100, win)) / 100) * (H - 2 * pad);
  const path: Array<[number, number]> = [];
  let cliff: [[number, number], [number, number]] | null = null;
  for (const point of sorted) {
    const a: [number, number] = [point.ply, point.before];
    const b: [number, number] = [point.ply + 1, point.after];
    path.push(a, b);
    if (point.ply === focusPly) cliff = [a, b];
  }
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
  if (cliff) {
    const drop = document.createElementNS(svgNs, "line");
    drop.setAttribute("class", "cliff");
    drop.setAttribute("x1", x(cliff[0][0]).toFixed(1)); drop.setAttribute("y1", y(cliff[0][1]).toFixed(1));
    drop.setAttribute("x2", x(cliff[1][0]).toFixed(1)); drop.setAttribute("y2", y(cliff[1][1]).toFixed(1));
    svg.append(drop);
  }
  return svg;
}

/**
 * Pattern symbols: the "verdict disc" style from design/round5/symbols. A round disc in the
 * pattern's category colour with one chess mark inside, drawn as SVG on a 24-unit grid.
 * Colours are theme tokens (--s-*), so a symbol follows the theme it sits in.
 *
 * `symbolFor(key)` maps any key the app has (motif, moment kind, nemesis exploit, pattern key
 * "kind:motif", insight kind) to a symbol; `symbolSvg(key)` returns the SVG string.
 */

const n = (v: number) => +(+v).toFixed(2);

const C = {
  on: "var(--s-on)", tactic: "var(--s-tactic)", mate: "var(--s-mate)", blunder: "var(--s-blunder, var(--mistake))",
  mistake: "var(--s-mistake)", miss: "var(--s-miss, var(--mistake))", phase: "var(--s-phase)",
  paper: "var(--s-paper, var(--page))",
} as const;

// Piece silhouettes, 20-unit box, base at y = 18.5 (drawn for small sizes).
const P: Record<string, { d: string; cut?: string }> = {
  p: { d: "M10 2A3.4 3.4 0 1 1 10 8.8A3.4 3.4 0 1 1 10 2ZM6.6 10H13.4L12.5 11.4C13 13.6 14.1 15 15.5 16.1V18.5H4.5V16.1C5.9 15 7 13.6 7.5 11.4Z" },
  r: { d: "M4.4 18.5V16H6.1L6.8 9.4H5.1L4.8 3.4H7.6V5.3H8.9V3.4H11.1V5.3H12.4V3.4H15.2L14.9 9.4H13.2L13.9 16H15.6V18.5Z",
    cut: "M6.8 9.4H13.2V10.5H6.8Z" },
  n: { d: "M5.2 18.5H15.8C16 12.8 15.2 8.2 12.3 5.5L12.2 2.6L10.4 4.5L9.3 2.8L8.7 5C6.4 6.2 4.4 8.9 3.6 11.6C3.3 12.8 4.3 13.6 5.4 13.1L7.5 11.9C8.5 11.8 9.4 11.4 10.1 10.6C10.3 12.7 8.8 14.1 7.2 15.6C6.1 16.6 5.2 17.4 5.2 18.5Z",
    cut: "M8.9 7.1A.85 .85 0 1 1 8.9 8.8A.85 .85 0 1 1 8.9 7.1Z" },
  k: { d: "M9.05 .6H10.95V2.2H12.5V4H10.95V6.6H9.05V4H7.5V2.2H9.05ZM8.6 6.6H11.4L10.9 9.3H9.1ZM4.4 18.5H15.6V16.5L14.8 15.5C16.9 13.7 17.4 10.5 15.2 8.9C13.5 7.7 11.4 8.4 10 10.2C8.6 8.4 6.5 7.7 4.8 8.9C2.6 10.5 3.1 13.7 5.2 15.5L4.4 16.5Z",
    cut: "M5.6 14.4C8.4 13.4 11.6 13.4 14.4 14.4L14 15.4C11.4 14.6 8.6 14.6 6 15.4Z" },
};

function piece(t: string, cx: number, base: number, h: number, fill: string, cutFill?: string) {
  const s = h / 18, x = cx - 10 * s, y = base - 18.5 * s;
  const shape = P[t]!;
  const cut = shape.cut && cutFill ? `<path d="${shape.cut}" style="fill:${cutFill}"/>` : "";
  return `<g transform="translate(${n(x)} ${n(y)}) scale(${n(s)})"><path d="${shape.d}" style="fill:${fill}"/>${cut}</g>`;
}

type ArrowOptions = { w?: number; col?: string; hl?: number; hw?: number };
function arrow(x1: number, y1: number, x2: number, y2: number, o: ArrowOptions = {}) {
  const w = o.w ?? 2, col = o.col ?? C.on, hl = o.hl ?? w * 1.9, hw = o.hw ?? w * 1.55;
  const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy), ux = dx / L, uy = dy / L, px = -uy, py = ux;
  const bx = x2 - ux * hl, by = y2 - uy * hl;
  return `<path d="M${n(x1)} ${n(y1)}L${n(bx + ux * .4)} ${n(by + uy * .4)}" style="fill:none;stroke:${col};stroke-width:${w};stroke-linecap:round"/>`
    + `<path d="M${n(x2)} ${n(y2)}L${n(bx + px * hw)} ${n(by + py * hw)}L${n(bx - px * hw)} ${n(by - py * hw)}Z" style="fill:${col}"/>`;
}
function curve(x1: number, y1: number, cx: number, cy: number, x2: number, y2: number, o: ArrowOptions = {}) {
  const w = o.w ?? 2, col = o.col ?? C.on, hl = o.hl ?? w * 1.9, hw = o.hw ?? w * 1.55;
  const dx = x2 - cx, dy = y2 - cy, L = Math.hypot(dx, dy), ux = dx / L, uy = dy / L, px = -uy, py = ux;
  const bx = x2 - ux * hl, by = y2 - uy * hl;
  return `<path d="M${x1} ${y1}Q${cx} ${cy} ${n(bx + ux * .4)} ${n(by + uy * .4)}" style="fill:none;stroke:${col};stroke-width:${w};stroke-linecap:round"/>`
    + `<path d="M${x2} ${y2}L${n(bx + px * hw)} ${n(by + py * hw)}L${n(bx - px * hw)} ${n(by - py * hw)}Z" style="fill:${col}"/>`;
}
const line = (d: string, col: string, w: number) =>
  `<path d="${d}" style="fill:none;stroke:${col};stroke-width:${w};stroke-linecap:round;stroke-linejoin:round"/>`;
const disc = (cx: number, cy: number, r: number, col: string) => `<circle cx="${cx}" cy="${cy}" r="${r}" style="fill:${col}"/>`;
const text = (x: number, y: number, col: string, str: string, size: number, ls = 0) =>
  `<text x="${x}" y="${y}" text-anchor="middle" style="font:800 ${size}px Figtree,system-ui,sans-serif;fill:${col};letter-spacing:${ls}px">${str}</text>`;

// Marks: small symbols in a 10-unit box centred on (0,0), drawn in colour c.
const T = (str: string, size = 8.4, dy = 3, ls = -.3) => (c: string) => text(0, dy, c, str, size, ls);
const mateN = (k: string) => (c: string) => text(-1.35, 3.1, c, "#", 7.6) + text(3.1, 3.1, c, k, 6.4);
const M: Record<string, (c: string) => string> = {
  blunder: T("??", 8.2, 2.95, -.5),
  mistake: T("?", 9.4, 3.3),
  mate: T("#", 9.4, 3.3),
  mate1: mateN("1"), mate2: mateN("2"), mate3: mateN("3"),
  check: (c) => line("M0 -4.2V4.2M-4.2 0H4.2", c, 2.1),
  check2: T("++", 8.4, 2.6, -.8),
  backrank: (c) => text(0, 1.6, c, "#", 7.8) + `<rect x="-4.4" y="3" width="8.8" height="1.7" rx=".4" style="fill:${c}"/>`,
  bang: T("!", 9.4, 3.3),
  take: (c) => line("M-2.9 -2.9L2.9 2.9M2.9 -2.9L-2.9 2.9", c, 1.9),
  pin: (c) => `<g transform="rotate(40)">${line("M0 1.2V5", c, 1.1)}<path d="M-2.9 1.4H2.9L2.1 -.4H-2.1ZM-1.5 -.4L-1.7 -3.2H1.7L1.5 -.4ZM-2.4 -3.2H2.4V-4.8H-2.4Z" style="fill:${c}"/></g>`,
  skewer: (c) => arrow(-4.8, 0, 4.9, 0, { col: c, w: 1.1, hl: 2, hw: 1.6 }) + disc(-2.2, 0, 1.75, c) + disc(1.4, 0, 1.75, c),
  lock: (c) => `<path d="M-3.4 -.4H3.4V4.4H-3.4Z" style="fill:${c}"/>` + line("M-2 -.4V-1.8A2 2 0 0 1 2 -1.8V-.4", c, 1.3),
  deflect: (c) => curve(-3, 4.3, -3, -3.2, 4.4, -2.6, { col: c, w: 1.4, hl: 2.4, hw: 1.9 }),
  crown: (c) => `<path d="M-4 3.4L-4.6 -2.6L-1.8 .2L0 -3.6L1.8 .2L4.6 -2.6L4 3.4Z" style="fill:${c}"/>`,
  book: (c) => `<path d="M-.4 -2.3C-1.9 -3.3 -3.6 -3.6 -4.8 -3.4V3C-3.6 2.8 -1.9 3.1 -.4 4ZM.4 -2.3C1.9 -3.3 3.6 -3.6 4.8 -3.4V3C3.6 2.8 1.9 3.1 .4 4Z" style="fill:${c}"/>`,
  clock: (c) => `<circle r="3.9" style="fill:none;stroke:${c};stroke-width:1.3"/>` + line("M0 0V-2.4M0 0L1.6 1", c, 1.2) + `<path d="M-1.2 -5.6H1.2V-4.6H-1.2Z" style="fill:${c}"/>`,
  cliff: (c) => line("M-4.6 -2.4H-.6L1 3.2H4.6", c, 1.6),
  threat: (c) => `<path d="M0 -4.6L5 4H-5Z" style="fill:${c};stroke:${c};stroke-width:.8;stroke-linejoin:round"/>`
    + `<path d="M-.75 -1.4H.75L.45 1.5H-.45ZM0 2A.75 .75 0 1 1 0 3.5A.75 .75 0 1 1 0 2Z" style="fill:${C.paper}"/>`,
  shield: (c) => `<path d="M0 -4.6L4 -3V.4C4 2.6 2.3 4 0 4.8C-2.3 4 -4 2.6 -4 .4V-3Z" style="fill:${c}"/>`,
  recapture: (c) => arrow(-4.4, 3.6, -.6, -.2, { col: c, w: 1.3, hl: 2.2, hw: 1.7 }) + arrow(4.4, 3.6, .6, -.2, { col: c, w: 1.3, hl: 2.2, hw: 1.7 })
    + line("M-1.6 -4.6L1.6 -1.4M1.6 -4.6L-1.6 -1.4", c, 1.3),
};
const mark = (m: string, cx: number, cy: number, r: number, c: string) =>
  `<g transform="translate(${n(cx)} ${n(cy)}) scale(${n(r / 5)})">${M[m]!(c)}</g>`;

/** A solid disc with a mark, or (missed) a dashed ring with a coloured mark. */
function badge(m: string, col: string, missed = false) {
  const cx = 12, cy = 12, r = 11.2;
  if (missed) {
    const sw = 2.2;
    return `<circle cx="${cx}" cy="${cy}" r="${n(r - sw / 2)}" style="fill:${C.paper};stroke:${col};stroke-width:${sw};stroke-dasharray:${n(r * .55)} ${n(r * .32)}"/>`
      + mark(m, cx, cy, r * .62, col);
  }
  return disc(cx, cy, r, col) + mark(m, cx, cy, r * .62, C.on);
}

export type SymbolKey =
  | "hangingPiece" | "fork" | "pin" | "skewer" | "discoveredAttack" | "doubleCheck" | "trappedPiece" | "deflection"
  | "capturingDefender" | "recapture" | "promotion" | "defensiveMove" | "check"
  | "backRankMate" | "mateIn1" | "mateIn2" | "mateIn3"
  | "allowedMate" | "missedMate" | "missedThreat" | "missedTactic" | "blunder" | "mistake" | "thrownWin"
  | "opening" | "endgame" | "timePressure";

const MARK: Record<SymbolKey, readonly [mark: string, colour: string, missed?: boolean]> = {
  hangingPiece: ["take", C.tactic], fork: ["take", C.tactic], pin: ["pin", C.tactic], skewer: ["skewer", C.tactic],
  discoveredAttack: ["take", C.tactic], doubleCheck: ["check2", C.tactic], trappedPiece: ["lock", C.tactic],
  deflection: ["deflect", C.tactic], capturingDefender: ["take", C.tactic], recapture: ["recapture", C.tactic],
  promotion: ["crown", C.tactic], defensiveMove: ["shield", C.tactic], check: ["check", C.mate],
  backRankMate: ["backrank", C.mate], mateIn1: ["mate1", C.mate], mateIn2: ["mate2", C.mate], mateIn3: ["mate3", C.mate],
  allowedMate: ["mate", C.blunder], missedMate: ["mate", C.miss, true], missedThreat: ["threat", C.miss, true],
  missedTactic: ["bang", C.miss, true], blunder: ["blunder", C.blunder], mistake: ["mistake", C.mistake],
  thrownWin: ["cliff", C.blunder], opening: ["book", C.phase], endgame: ["take", C.phase], timePressure: ["clock", C.phase],
};

// A few read better with a piece inside than with a pictogram.
const DRAW: Partial<Record<SymbolKey, () => string>> = {
  hangingPiece: () => disc(12, 12, 11.2, C.tactic) + piece("r", 9.6, 18.6, 11.4, C.on, C.tactic)
    + arrow(19, 5, 14.2, 9.8, { col: C.on, w: 1.7, hl: 2.8, hw: 2.2 }),
  discoveredAttack: () => disc(12, 12, 11.2, C.tactic) + arrow(8, 19.4, 8, 4.2, { col: C.on, w: 1.8, hl: 3, hw: 2.3 })
    + piece("n", 16, 18.4, 8.4, C.on, C.tactic) + curve(9.4, 14.6, 11.4, 13.2, 12.6, 14.6, { col: C.on, w: 1.1, hl: 1.8, hw: 1.5 }),
  fork: () => disc(12, 12, 11.2, C.tactic) + piece("n", 12, 19.4, 8.4, C.on)
    + arrow(10.6, 9.6, 6.2, 4.8, { col: C.on, w: 1.6, hl: 2.6, hw: 2.1 }) + arrow(13.4, 9.6, 17.8, 4.8, { col: C.on, w: 1.6, hl: 2.6, hw: 2.1 }),
  capturingDefender: () => disc(12, 12, 11.2, C.tactic) + piece("p", 9.4, 18.6, 10, C.on)
    + line("M14.4 5.6L19 10.2M19 5.6L14.4 10.2", C.on, 1.8),
  endgame: () => disc(12, 12, 11.2, C.phase) + piece("k", 9.4, 18, 11, C.on, C.phase) + piece("p", 16.2, 18, 6.6, C.on),
  timePressure: () => disc(12, 12, 11.2, C.phase) + mark("clock", 12, 12.6, 6.6, C.on),
};

export const symbolLabel: Record<SymbolKey, string> = {
  hangingPiece: "Hanging piece", fork: "Fork", pin: "Pin", skewer: "Skewer", discoveredAttack: "Discovered attack",
  doubleCheck: "Double check", trappedPiece: "Trapped piece", deflection: "Deflection", capturingDefender: "Capturing the defender",
  recapture: "Recapture", promotion: "Promotion", defensiveMove: "Defensive move", check: "Checks",
  backRankMate: "Back-rank mate", mateIn1: "Mate in one", mateIn2: "Mate in two", mateIn3: "Mate in three",
  allowedMate: "Allowed mate", missedMate: "Missed mate", missedThreat: "Missed threat", missedTactic: "Missed tactic",
  blunder: "Blunder", mistake: "Mistake", thrownWin: "Lost winning position", opening: "Opening", endgame: "Endgame",
  timePressure: "Time pressure",
};

/** Keys used in src/ (motifs, moment kinds, nemesis exploits, insight kinds) → symbol. */
const ALIASES: Record<string, SymbolKey> = {
  // Moment kinds and insight kinds.
  "missed-threat": "missedThreat", "missed-tactic": "missedTactic", "thrown-win": "thrownWin", "hung-material": "hangingPiece",
  "allowed-mate": "allowedMate", "missed-mate": "missedMate", "missed-fork": "missedTactic", "missed-capture": "missedTactic",
  "time-pressure": "timePressure", "too-fast": "timePressure", "opening-loss": "opening", "win-drop": "blunder",
  "flag-in-non-lost": "timePressure", "resign-in-non-lost": "thrownWin", conversion: "endgame", other: "mistake",
  // Endgame motifs.
  rookEndgame: "endgame", pawnEndgame: "endgame", queenEndgame: "endgame", queenRookEndgame: "endgame",
  bishopEndgame: "endgame", knightEndgame: "endgame",
};

/** Nemesis plans (exploits): every plan whose behaviour is about giving checks gets the check symbol. */
const PLANS: Record<string, SymbolKey> = {
  blunder: "check", "missed-threat": "check", "allowed-mate": "check", "time-pressure": "check",
  "hung-material": "hangingPiece", "thrown-win": "endgame", "missed-fork": "fork", "missed-capture": "hangingPiece",
};

function isSymbol(key: string): key is SymbolKey {
  return Object.hasOwn(MARK, key);
}

/** The symbol for any key the app has. Pattern keys ("kind:motif") use the motif. */
export function symbolFor(key: string | null | undefined): SymbolKey {
  if (!key) return "mistake";
  const motif = key.includes(":") ? key.split(":").at(-1)! : key;
  if (isSymbol(motif)) return motif;
  return ALIASES[motif] ?? (key.includes(":") ? symbolFor(key.split(":")[0]) : "mistake");
}

/** The symbol for a nemesis plan (an exploit key or a behaviour sentence). */
export function planSymbol(exploit: string | null | undefined, behavior?: string | null): SymbolKey {
  if (behavior && /\bchecks?\b/i.test(behavior) && !/double check/i.test(behavior)) return "check";
  if (exploit && Object.hasOwn(PLANS, exploit)) return PLANS[exploit]!;
  return symbolFor(exploit);
}

/** An inline SVG string. Pass `title` to make it an image with a name; otherwise it is decorative. */
export function symbolSvg(key: SymbolKey, o: { title?: string; className?: string } = {}) {
  const [m, col, missed] = MARK[key];
  const body = DRAW[key]?.() ?? badge(m, col, missed);
  const a11y = o.title ? `role="img" aria-label="${o.title.replace(/"/g, "&quot;")}"` : `aria-hidden="true"`;
  return `<svg class="sym ${o.className ?? ""}" viewBox="0 0 24 24" ${a11y}>${body}</svg>`;
}

/** The same symbol as a DOM node (parsed from the trusted SVG string above). */
export function symbolNode(key: SymbolKey, o: { title?: string; className?: string } = {}): Element {
  const template = document.createElement("template");
  template.innerHTML = symbolSvg(key, o);
  return template.content.firstElementChild!;
}

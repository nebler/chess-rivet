import { Chess, SQUARES, type Square } from "chess.js";
import type { CoachStep } from "../../domain/coach.ts";

/**
 * One question asked on a board: name a square, play a move, or pick an idea with its reason.
 * Pure data plus judging, so authored guides and generated lessons share the same rules.
 * Answers are judged against the position, never against the line that happens to follow.
 */
interface Base {
  question: string;
  /** Shown only when asked for. A first wrong answer never reveals anything. */
  cue: string;
  /** Feedback for a particular response key (square, SAN without check marks), right or wrong. */
  replies?: Record<string, string>;
  /** Feedback for a wrong response without its own reply. Shown after the response's label. */
  miss?: string;
  /**
   * A short line the reader can play out after a particular response key: usually the opponent's
   * refutation of a wrong answer, or an optional side line after a right one. Offered, never shown
   * unasked, so the reply text for that key must not name the branch's answer.
   */
  branches?: Record<string, Branch>;
}
/**
 * A what-if line on the board. The reader plays the side to move after `setup` and finds one of
 * `answers`, or asks to see it; `then` follows one move at a time. Checked legal by `validate`.
 */
export interface Branch {
  /** Button text that offers the line, e.g. "Play Black’s reply". */
  label: string;
  /** Moves from the decision position. For a move decision it starts with the response itself. */
  setup: string;
  /** The question on the branch board. It names the side the reader plays. */
  ask: string;
  /** Moves that find the point. The first is the line's own and the one shown on request. */
  answers: string[];
  /** Moves after the found answer, stepped through one at a time. */
  then?: string;
  /** Play every king turn toward this promotion square. Opposing pawn pushes follow the line. */
  chase?: Square;
  /** Shown once the answer is found or shown. */
  explain: string;
  /** Marks for the final position, in prompt format ("b4c3", "!c3"). */
  marks?: string;
  /** A defence the opponent may choose, not a refutation. Labelled as optional. */
  optional?: boolean;
}
export interface SquareDecision extends Base {
  kind: "square";
  answers: Square[];
}
export interface MoveDecision extends Base {
  kind: "move";
  /** Every SAN that counts. Legitimate alternatives belong here, not in a wrong-answer reply. */
  answers: string[];
}
export interface ChoiceOption {
  label: string;
  correct: boolean;
  /** Why this option is right or wrong. Shown when it is chosen. */
  reason: string;
}
export interface ChoiceDecision extends Base {
  kind: "choice";
  options: ChoiceOption[];
}
export type Decision = SquareDecision | MoveDecision | ChoiceDecision;

export type Response =
  | { kind: "square"; square: string }
  | { kind: "move"; from: string; to: string; promotion?: string | undefined }
  | { kind: "choice"; index: number };

export interface Verdict {
  correct: boolean;
  /** Normalized response: a square, a SAN without +/#, or a choice index. */
  key: string;
  /** What to show the reader: the square, the SAN or the option label. */
  label: string;
  /** Authored feedback for this response, if any. */
  note?: string | undefined;
}

const bare = (san: string) => san.replace(/[+#]+$/, "");
const isSquare = (s: string): s is Square => (SQUARES as string[]).includes(s);

/** Judge one response. Returns null when it is not a response to this decision (wrong kind, illegal move). */
export function judge(fen: string, d: Decision, r: Response): Verdict | null {
  if (r.kind !== d.kind) return null;
  if (d.kind === "square" && r.kind === "square") {
    if (!isSquare(r.square)) return null;
    return {
      correct: d.answers.includes(r.square),
      key: r.square,
      label: r.square,
      note: d.replies?.[r.square],
    };
  }
  if (d.kind === "move" && r.kind === "move") {
    let san: string;
    try {
      san = new Chess(fen).move({ from: r.from, to: r.to, promotion: r.promotion ?? "q" }).san;
    } catch {
      return null;
    }
    const key = bare(san);
    return { correct: d.answers.some((a) => bare(a) === key), key, label: san, note: d.replies?.[key] };
  }
  if (d.kind === "choice" && r.kind === "choice") {
    const option = d.options[r.index];
    if (!option) return null;
    return { correct: option.correct, key: String(r.index), label: option.label, note: option.reason };
  }
  return null;
}

const moves = (line: string | undefined) => (line ?? "").split(" ").filter(Boolean);
/** The branch position before the reader moves. Throws if the setup is not legal. */
export function branchStart(fen: string, b: Branch) {
  const pos = new Chess(fen);
  for (const san of moves(b.setup)) pos.move(san);
  return pos;
}
/** The full line the branch shows: setup, then the answer played (or the first answer), then the rest. */
export function branchLine(b: Branch, answer = b.answers[0]!) {
  return [...moves(b.setup), answer, ...(answer === b.answers[0] ? moves(b.then) : [])];
}
/** Is this SAN one of the branch's answers? Check marks do not matter. */
export const branchFinds = (b: Branch, san: string) => b.answers.some((a) => bare(a) === bare(san));

export function chaseSteps(pos: Chess, target: Square) {
  const distance = (sq: Square) =>
    Math.max(Math.abs(sq.charCodeAt(0) - target.charCodeAt(0)), Math.abs(Number(sq[1]) - Number(target[1])));
  const moves = pos.moves({ verbose: true, piece: "k" }).filter(m => distance(m.to) < distance(m.from));
  return { answers: moves.map(m => m.san), remaining: moves.length ? distance(moves[0]!.from) : null };
}

function validateBranch(fen: string, d: Decision, key: string, b: Branch): string[] {
  const errors: string[] = [];
  const name = "branch " + key + ": ";
  if (!b.label.trim() || !b.ask.trim() || !b.explain.trim()) errors.push(name + "missing text");
  if (d.kind === "move" && bare(moves(b.setup)[0] ?? "") !== key) errors.push(name + "setup must start with " + key);
  if (d.kind === "choice" && !d.options[Number(key)]) errors.push(name + "no such option");
  if (d.kind === "square" && !isSquare(key)) errors.push(name + "not a square");
  let pos: Chess;
  try {
    pos = branchStart(fen, b);
  } catch {
    return [...errors, name + "illegal setup " + b.setup];
  }
  if (!b.answers.length) errors.push(name + "no answer");
  const legal = new Set(pos.moves().map(bare));
  for (const a of b.answers) if (!legal.has(bare(a))) errors.push(name + "illegal answer " + a);
  for (const a of b.answers) {
    try {
      const line = new Chess(fen);
      for (const san of branchLine(b, a)) line.move(san);
    } catch {
      errors.push(name + "illegal line after " + a);
    }
  }
  // Offered, not told: the wrong-answer note must leave the answer for the reader to find.
  const note = d.replies?.[key] ?? "";
  for (const a of b.answers)
    if (new RegExp("(^|[\\s…(])" + bare(a).replace(/[=+]/g, "\\$&") + "(?![a-z0-9])").test(note))
      errors.push(name + "reply reveals " + a);
  return errors;
}

/** Problems that would make the decision unfair or unanswerable in this position. Empty means valid. */
export function validate(fen: string, d: Decision): string[] {
  const errors: string[] = [];
  let b: Chess;
  try {
    b = new Chess(fen);
  } catch {
    return ["invalid position " + fen];
  }
  if (!d.question.trim()) errors.push("empty question");
  if (!d.cue.trim()) errors.push("empty cue");
  const replies = Object.keys(d.replies ?? {});
  if (d.kind === "square") {
    if (!d.answers.length) errors.push("no answer");
    for (const a of d.answers) if (!isSquare(a)) errors.push("not a square: " + a);
    for (const k of replies) if (!isSquare(k)) errors.push("reply for a non-square: " + k);
  } else if (d.kind === "move") {
    if (!d.answers.length) errors.push("no answer");
    const legal = new Set(b.moves().map(bare));
    if (b.isGameOver()) errors.push("no legal moves");
    for (const a of d.answers) if (!legal.has(bare(a))) errors.push("illegal answer: " + a);
    if (new Set(d.answers.map(bare)).size !== d.answers.length) errors.push("duplicate answer");
    for (const k of replies) if (!legal.has(k)) errors.push("reply for an illegal move: " + k);
  } else {
    if (d.options.length < 2) errors.push("a choice needs two options");
    if (!d.options.some((o) => o.correct)) errors.push("no correct option");
    if (d.options.every((o) => o.correct)) errors.push("no wrong option");
    for (const o of d.options)
      if (!o.label.trim() || !o.reason.trim()) errors.push("option without a reason");
  }
  for (const [key, b] of Object.entries(d.branches ?? {})) errors.push(...validateBranch(fen, d, key, b));
  return errors;
}

/**
 * The record of one attempt. The first committed response is kept apart from everything after it:
 * a hint, a retry or a reveal can follow, but none of them turns a first miss into an unaided answer.
 */
export interface Attempt {
  readonly responses: readonly Verdict[];
  /** A hint was taken before the first response. */
  readonly hintFirst: boolean;
  readonly hinted: boolean;
  readonly revealed: boolean;
}
export type Outcome = "pending" | "unaided" | "hinted" | "retried" | "revealed";

export const begin = (): Attempt => ({ responses: [], hintFirst: false, hinted: false, revealed: false });
export const first = (a: Attempt): Verdict | undefined => a.responses[0];
export const solved = (a: Attempt) => a.responses.some((v) => v.correct);
/** Once solved or revealed, further taps are not responses. */
export const open = (a: Attempt) => !solved(a) && !a.revealed;
export const misses = (a: Attempt) => a.responses.filter((v) => !v.correct);

export function respond(a: Attempt, v: Verdict): Attempt {
  if (!open(a)) return a;
  return { ...a, responses: [...a.responses, v] };
}
export function hint(a: Attempt): Attempt {
  if (!open(a)) return a;
  return { ...a, hinted: true, hintFirst: a.hintFirst || !a.responses.length };
}
/** Only a deliberate request reveals. Wrong answers never call this. */
export function reveal(a: Attempt): Attempt {
  if (!open(a)) return a;
  return { ...a, revealed: true };
}
export function outcome(a: Attempt): Outcome {
  if (a.revealed) return "revealed";
  if (!solved(a)) return "pending";
  if (!first(a)!.correct) return "retried";
  return a.hintFirst ? "hinted" : "unaided";
}
/** Credit only for a correct first response with no hint. */
export const unaided = (a: Attempt) => outcome(a) === "unaided";

/**
 * What to store about the first response, or null when there is nothing to store yet.
 * Only the first event counts: a response, or a reveal before any response.
 */
export function firstResult(a: Attempt): { correct: boolean; hint: boolean; revealed: boolean } | null {
  const v = first(a);
  if (v) return { correct: v.correct, hint: a.hintFirst, revealed: false };
  if (a.revealed) return { correct: false, hint: a.hinted, revealed: true };
  return null;
}

/** A short heading for the explanation once the attempt is over. */
export function headline(a: Attempt) {
  const tries = a.responses.length;
  return {
    pending: "Keep looking",
    unaided: "Correct",
    hinted: "Found with a hint",
    retried: "Found on try " + tries,
    revealed: "Here’s the answer",
  }[outcome(a)];
}

// Shuffle display order only. Grading keys remain the original option indices.
export function choiceOrder(count: number, random = Math.random) {
  const order = Array.from({ length: count }, (_, i) => i);
  for (let j = order.length - 1; j > 0; j--) {
    const k = Math.floor(random() * (j + 1));
    [order[j], order[k]] = [order[k]!, order[j]!];
  }
  return order;
}

/** The saved form of one decision: its first response, help taken, and practice after it. */
export function stepOf(a: Attempt, kind: Decision["kind"], side: "own" | "other"): CoachStep | null {
  const v = first(a);
  if (!v && !a.revealed) return null;
  return {
    side,
    kind,
    first: v ? (v.correct ? "right" : "wrong") : "none",
    hint: a.hintFirst,
    revealed: a.revealed,
    tries: a.responses.length,
  };
}

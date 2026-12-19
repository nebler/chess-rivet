import { lessonLink } from "./vocab.ts";
import { Chess } from "chess.js";
import type { GameRecord } from "../domain/types.ts";
import type { MomentReplay } from "../server/analysis/moment.ts";

// One breadcrumb for this tab: the last try only. Analysis tries never enter the graded puzzle history.
const key = "chess-rivet:last-analysis:v3";
// v1 stored an engine-match flag rather than a verdict; v2 kept the move even for positions still open for practice.
// Drop both rather than misreport a try or reveal an answer.
const legacyKeys = ["chess-rivet:last-analysis:v1", "chess-rivet:last-analysis:v2"];

export const PRACTICE_VERDICTS = ["held", "failed", "matched", "draw", "won", "lost", "unclear"] as const;
export type PracticeVerdict = typeof PRACTICE_VERDICTS[number];
export type PracticeAttempt = {
  uci: string;
  hinted: boolean;
  verdict?: PracticeVerdict;
  /**
   * True while the position is still trainable, so the move would give the answer away. Only an explicit
   * false lets the move be kept and shown; a missing flag is treated as protected.
   */
  protectedPosition?: boolean;
  theme?: "fork" | "mate";
  pending?: boolean;
};

/**
 * What the board said about the last try. An engine match is reported as a match, not as safe:
 * the line may still lose, and the Analysis board is where that is shown.
 */
export function verdictText(san: string | null, verdict: PracticeVerdict): string {
  if (san === null) return protectedVerdictText(verdict);
  switch (verdict) {
    case "held": return `${san} held`;
    case "failed": return `${san} didn’t hold`;
    case "matched": return `${san} matched the engine`;
    case "draw": return `${san} led to a draw`;
    case "won": return `${san} led to a win`;
    case "lost": return `${san} led to a loss`;
    case "unclear": return `${san} · result unclear`;
  }
}

/** The same verdict without the move, for positions still open for practice. */
function protectedVerdictText(verdict: PracticeVerdict): string {
  switch (verdict) {
    case "held": return "Last defense held";
    case "failed": return "Last defense didn’t hold";
    case "matched": return "Last try matched the engine";
    case "draw": return "Last try led to a draw";
    case "won": return "Last try led to a win";
    case "lost": return "Last try led to a loss";
    case "unclear": return "Last try · result unclear";
  }
}

function isVerdict(value: unknown): value is PracticeVerdict {
  return typeof value === "string" && (PRACTICE_VERDICTS as readonly string[]).includes(value);
}

export function rememberAnalysisPractice(
  player: string,
  game: Pick<GameRecord, "gameId" | "opponent" | "pgnHash">,
  moment: Pick<MomentReplay, "ply" | "moveNumber" | "fenBefore" | "best">,
  attempt: PracticeAttempt,
) {
  try {
    const move = new Chess(moment.fenBefore).move(attempt.uci);
    // Without a verdict from the board, only an exact engine match can be stated; anything else stays unclear.
    const verdict = isVerdict(attempt.verdict) ? attempt.verdict : move.lan === moment.best?.uci ? "matched" : "unclear";
    for (const old of legacyKeys) sessionStorage.removeItem(old);
    sessionStorage.setItem(key, JSON.stringify({
      player, game: game.gameId, hash: game.pgnHash, opponent: game.opponent,
      fen: moment.fenBefore, theme: attempt.theme, pending: attempt.pending === true,
      // The move is kept only when the board says the position is not a practice answer.
      ply: moment.ply, number: moment.moveNumber, san: attempt.protectedPosition === false ? move.san : null,
      hinted: attempt.hinted === true, verdict,
    }));
  } catch { /* Optional context must never interrupt the board. */ }
}

export function forgetAnalysisPractice() {
  try {
    sessionStorage.removeItem(key);
    for (const old of legacyKeys) sessionStorage.removeItem(old);
  } catch { /* Storage is optional. */ }
}

type Stored = {
  player: string; game: string; hash: string; opponent: string; ply: number; number: number;
  san: string | null; hinted: boolean; verdict: PracticeVerdict;
  fen?: string; theme?: "fork" | "mate"; pending?: boolean;
};

/** Reads the breadcrumb back, or null for another player or anything stale, edited or malformed. */
function read(player: string): Stored | null {
  // An older breadcrumb may hold a protected move; never keep it around.
  for (const old of legacyKeys) sessionStorage.removeItem(old);
  const raw = sessionStorage.getItem(key);
  if (!raw || raw.length > 2000) return null;
  const last: unknown = JSON.parse(raw);
  if (!last || typeof last !== "object") return null;
  const s = last as Record<string, unknown>;
  const text = (value: unknown, max: number) => typeof value === "string" && value.length <= max;
  if (s.player !== player || !Number.isInteger(s.ply) || (s.ply as number) < 0 ||
      !Number.isInteger(s.number) || (s.number as number) < 1 || (s.number as number) > 999 ||
      !text(s.opponent, 200) || !text(s.game, 200) || !s.game || !text(s.hash, 200) || !s.hash ||
      // Null for a protected position; otherwise SAN only: a short move like "h1=N+" or "O-O-O", never free text.
      !(s.san === null || typeof s.san === "string" && /^[KQRBNa-hx1-8O=+#-]{2,8}$/.test(s.san)) ||
      (s.fen !== undefined && !text(s.fen, 120)) ||
      (s.theme !== undefined && s.theme !== "fork" && s.theme !== "mate") ||
      (s.pending !== undefined && typeof s.pending !== "boolean") ||
      typeof s.hinted !== "boolean" || !isVerdict(s.verdict)) return null;
  return s as Stored;
}

export function recentAnalysisPractice(player: string, preview?: (fen: string) => HTMLElement): HTMLElement | null {
  try {
    const last = read(player);
    if (!last) return null;
    const note = document.createElement("aside");
    note.className = "recent-analysis";
    note.setAttribute("aria-label", "Last lesson attempt this session");
    const link = document.createElement("a");
    const query = new URLSearchParams({ view: "moment", game: last.game, ply: String(last.ply), hash: last.hash });
    link.href = "/analysis?" + query;
    const name = last.opponent.length > 22 ? last.opponent.slice(0, 21) + "…" : last.opponent;
    link.textContent = lessonLink(last.number) + (name ? " vs " + name : "");
    if (name !== last.opponent) link.title = last.opponent;
    const info = document.createElement("span");
    info.className = "recent-analysis-result";
    const theme = last.theme === "mate" ? "Checkmate" : last.theme === "fork" ? "Fork" : "";
    const outcome = last.pending && theme ? "Your check bought time. The threat remained."
      : (last.san === null ? "" : "Last try: ") + verdictText(last.san, last.verdict);
    info.textContent = [theme, outcome, last.hinted && "Hint used", "Excluded from stats"].filter(Boolean).join(" · ");
    if (preview && last.fen) note.append(preview(last.fen));
    note.append(link, info);
    return note;
  } catch { return null; }
}

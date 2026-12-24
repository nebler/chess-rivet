import type { PlayerProgress } from "../progress/query.ts";
import { ownerJson, type Credentials } from "./games/api.ts";
import type { MomentRecord } from "../domain/types.ts";
import { whenDue } from "../domain/recall.ts";
import { isTrainableMoment, playedMovePasses } from "../puzzles/eligibility.ts";
import { el, link } from "./games/dom.ts";
import { uiLinkButton } from "./ui/button.ts";
import { vocab } from "./vocab.ts";

/** Repeated boards and revised games must never send a player to another move. */
export function practiceAt(moments: readonly MomentRecord[], ply: number, fen: string, played: string) {
  const moment = moments.find(m => m.ply === ply && m.fen === fen && m.playedUci === played);
  const lesson = moment && isTrainableMoment(moment) ? moment : undefined;
  return { moment, lesson, action: lesson ? practiceLink(lesson.momentId) : practiceNote(moment) };
}

/** Free text from a saved lesson may name the solution, including in an older cached headline. */
export function namesBestMove(text: string, san: string | null | undefined) {
  return !!san && text.includes(san.replace(/[+#]$/, ""));
}

export function practiceHeadline(text: string, san: string | null | undefined, played: string) {
  return namesBestMove(text, san) ? `What could you play instead of ${played}?` : text;
}

export function practiceUrl(moment: string) {
  return "/drills?" + new URLSearchParams({ moment });
}

export function practiceLink(momentId: string) {
  // The one primary action of a mistake page, built by the shared button.
  const node = uiLinkButton(`${vocab.practiceThis} position`, practiceUrl(momentId), "primary");
  node.classList.add("review-link");
  return node;
}

export const alreadySafe = "Your move scored too close to the best move for practice.";

export function practiceReason(moment?: MomentRecord | null) {
  return moment === null ? "Can’t practice this position. It couldn’t be read."
    : !moment ? "Can’t practice this position. It wasn’t saved."
    : !moment.evidence ? "This position has no confirmed practice line."
    : moment.evidence.classifierVersion === "game-over" ? "The game was already over."
    : moment.bestUci && moment.bestUci === moment.playedUci ? "You already played the best move."
    : !moment.bestUci || moment.evidence.bestLine?.[0]?.uci !== moment.bestUci ? "No other move was confirmed for practice."
    : playedMovePasses(moment) ? alreadySafe
    : "This position has no confirmed practice line.";
}

export function practiceNote(moment?: MomentRecord | null) {
  return el("small", practiceReason(moment));
}

type Queue = PlayerProgress["ownPractice"];

export function queueText(data: Queue) {
  if (!data || !data.waiting && !data.learning && !data.fixed) return "";
  return `${data.waiting.toLocaleString()} ${vocab.waiting} · ${data.learning.toLocaleString()} ${vocab.learning} · ${data.fixed.toLocaleString()} ${vocab.fixed}`;
}

const queueRequests = new WeakMap<HTMLElement, object>();

/** Finish a cold index in small requests while the rest of the page stays usable. */
export async function showQueue(node: HTMLElement, credentials: Credentials, initial?: PlayerProgress | null) {
  const request = {};
  queueRequests.set(node, request);
  let progress = initial;
  while (progress?.practicePending) {
    node.dataset.pending = "";
    node.hidden = true;
    progress = await ownerJson<PlayerProgress>(credentials, "progress?games=1&weeks=1").catch(() => null);
    if (queueRequests.get(node) !== request || !node.isConnected) return;
  }
  delete node.dataset.pending;
  const data = progress?.ownPractice;
  const counts = queueText(data);
  node.hidden = !counts;
  if (!counts) return data;
  const item = data?.nextMomentId ? link(counts, practiceUrl(data.nextMomentId), "review-link") : el("span", counts);
  item.setAttribute("aria-label", `${vocab.practice} · ${counts}`);
  if (!item.isEqualNode(node.firstChild)) node.replaceChildren(item);
  return data;
}

export function practiceQueue() {
  const queue = el("p");
  queue.className = "practice-queue";
  queue.hidden = true;
  queue.setAttribute("aria-live", "polite");
  return queue;
}

/** Refresh the page header and the graded screen from the same response. */
export function practiceHeader(credentials: Credentials) {
  const queue = practiceQueue();
  const due = el("small");
  due.hidden = true;
  document.querySelector(".page-heading")?.after(queue);
  // Until the first answer arrives the row keeps its place, so the board below does not jump.
  queue.dataset.pending = "";
  let request = 0;
  const refresh = async () => {
    const id = ++request;
    const progress = await ownerJson<PlayerProgress>(credentials, "progress?games=1&weeks=1").catch(() => null);
    if (request !== id) return;
    const data = await showQueue(queue, credentials, progress);
    if (request === id) {
      const at = data?.retryAt;
      due.hidden = !at;
      due.textContent = at ? " · Next review " + whenDue(at, Date.now()) : "";
      // In the row that already keeps its place, so the board below does not move.
      queue.append(due);
    }
    return data;
  };
  void refresh();
  window.addEventListener("pageshow", event => { if (event.persisted) void refresh(); });
  return refresh;
}

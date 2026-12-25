import type { PlayerProgress } from "../progress/query.ts";
import { ownerJson, type Credentials } from "./games/api.ts";
import type { MomentRecord } from "../domain/types.ts";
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
  return !data ? "" : ([[data.waiting, vocab.waiting], [data.learning, vocab.learning], [data.fixed, vocab.fixed]] as const)
    .filter(([count]) => count).map(([count, name]) => `${count.toLocaleString()} ${name}`).join(" · ");
}

const queueRequests = new WeakMap<HTMLElement, object>();

/** What a list page says about your mistakes: one line, with the way to practice first. */
function queueLine(data: Queue) {
  const counts = queueText(data);
  return !counts ? [] : data?.nextMomentId
    // Say what it is for before the numbers, or they read like an error count.
    ? [link("Practice your mistakes", practiceUrl(data.nextMomentId), "review-link"), el("small", counts)] : [el("span", counts)];
}

/** Finish a cold index in small requests while the rest of the page stays usable. `draw` returns nothing when there is nothing to say. */
export async function showQueue(node: HTMLElement, credentials: Credentials, initial?: PlayerProgress | null, draw: (data: Queue) => HTMLElement[] = queueLine) {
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
  const items = draw(data);
  node.hidden = !items.length;
  if (!items.length) return data;
  if (items.length !== node.children.length || items.some((item, i) => !item.isEqualNode(node.children[i]!))) node.replaceChildren(...items);
  return data;
}

export function practiceQueue() {
  const queue = el("p");
  queue.className = "practice-queue";
  queue.hidden = true;
  queue.setAttribute("aria-live", "polite");
  return queue;
}

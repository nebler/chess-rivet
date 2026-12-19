import { gameMistakes, gradeName, lessonLink, mistakeLabel, vocab } from "../vocab.ts";
import { Chess } from "chess.js";
import type { GameRecord, MomentRecord, TimelineRecord } from "../../domain/types.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import { namesBestMove, practiceLink, practiceNote } from "../practice.ts";
import { moveCaption } from "../moveCaption.ts";
import { ownerJson, type Credentials, type GameReview } from "./api.ts";
import { formatCount, gameDate, historyOffset, historyUrl, insightLabel, reportUrl, resultLabel, reviewReady, takeawayText } from "./copy.ts";
import { annotation, button, el, link, message, mistakeTag, resultMark, swing } from "./dom.ts";
import { storyBoard } from "./replay.ts";
import { gameMoves, headline, readStory, revealsReply, swingNote, type Story } from "./story.ts";
import { emptyState, errorState, loadingState } from "../ui/state.ts";
import "./games.css";

export function playedCaption(moment: MomentRecord) {
  try {
    const move = new Chess(moment.fen).move(moment.playedUci);
    return moveCaption(move, move.color);
  } catch {
    // Older reviews may only have usable notation.
    return undefined;
  }
}

/** Takeaways held back until every practice position they would give away has been revealed. */
interface Withheld { readonly node: HTMLElement; readonly waiting: Set<string>; readonly cue?: HTMLElement }

interface Guarded { readonly id: string; readonly ply: number; readonly story: Story; readonly bestSan: string | null }

/** The practice positions a sentence would give away: its own (when guarded) and any whose reply it names. */
function givesAway(guarded: readonly Guarded[], text: string, own?: string) {
  const waiting = new Set<string>();
  for (const entry of guarded) {
    if (entry.story.guarded && (entry.id === own || revealsReply(entry.story, text))) waiting.add(entry.id);
    if (namesBestMove(text, entry.bestSan)) waiting.add("best:" + entry.id);
  }
  return waiting;
}

function momentCard(moment: MomentRecord, game: GameRecord, summary: GameReview["summary"], story: Story | null, index: number,
  takeaways: ReadonlySet<string>, withheld: Withheld[], guarded: readonly Guarded[]) {
  const category = mistakeTag(moment, summary);
  if (summary?.turningPoints.includes(moment.ply)) {
    const point = el("span", vocab.turningPoint);
    point.className = "turning-point";
    category.append(point);
  }
  const mark = el("span", annotation(moment, summary));
  mark.className = "ann";
  const played = `Move ${moment.moveNumber} · You played ${moment.playedSan}`;
  const heading = el("h3", played, mark);
  heading.setAttribute("aria-label", `${played}, ${mistakeLabel(moment.kind, moment.ply, summary)}`);
  // On a practice position the engine's free text waits for "Show threat": it can name the reply
  // in more ways than any pattern can catch. So does any sentence naming another position's
  // reply, and a practice position that can't be drawn (so can't be revealed) keeps its text back.
  const unreadablePractice = !story && isTrainableMoment(moment);
  const explanation = unreadablePractice ? [] : (moment.evidence?.explanation ?? [])
    .filter((sentence) => !takeaways.has(sentence)).map((sentence) => {
      const node = el("p", sentence);
      const waiting = givesAway(guarded, sentence, story?.guarded ? moment.momentId : undefined);
      if (waiting.size) {
        node.hidden = true;
        node.dataset.afterReveal = "";
        withheld.push({ node, waiting });
      }
      return node;
    });
  const scores = swing(moment.beforeWin, moment.afterWin, undefined, story ? swingNote(story) : undefined);
  const header = el("header", category, heading);
  header.className = "moment-heading";
  header.id = `ply-${moment.ply}`;
  header.tabIndex = -1;
  const caption = story ? headline(story) : playedCaption(moment);
  const line = el("p", caption ?? "");
  line.className = "moment-headline";
  line.setAttribute("aria-live", "polite");
  if (caption) header.append(line);
  header.append(scores);
  const details = el("div");
  details.className = "moment-copy";
  const actions = el("div");
  actions.className = "moment-actions";
  const trainable = !!story && isTrainableMoment(moment);
  if (trainable) header.append(practiceLink(moment.momentId));
  else details.append(practiceNote(story ? moment : null));
  if (game.result === "loss") {
    const query = new URLSearchParams({ view: "moment", game: game.gameId, ply: String(moment.ply), hash: game.pgnHash });
    const analyze = link(lessonLink(moment.moveNumber), `/analysis?${query}`, "review-link");
    if (trainable) actions.append(analyze);
    else {
      analyze.classList.add("button-primary", "moment-analyze");
      header.append(analyze);
    }
  }
  if (actions.childElementCount) details.append(actions);
  if (!trainable && !unreadablePractice && moment.bestSan && moment.bestSan !== moment.playedSan) {
    details.append(el("p", `${gradeName.best} · ${moment.bestSan}`));
  }
  details.append(...explanation);
  const release = (id: string) => {
    for (const item of withheld) {
      item.waiting.delete(id);
      if (item.waiting.size) continue;
      item.node.hidden = false;
      if (item.cue) item.cue.hidden = true;
    }
  };
  const card = el("article", header, storyBoard(story, game.color, {
    onReveal: shown => { line.textContent = headline(shown); release(moment.momentId); },
    onAlternative: () => release("best:" + moment.momentId),
    alternative: moment.bestUci, scores: { before: moment.beforeWin, after: moment.afterWin },
  }), details);
  card.id = `moment-${index + 1}`;
  card.tabIndex = -1;
  card.className = "report-moment";
  return card;
}

const eventLabels: Record<TimelineRecord["step"], string> = {
  poll: "Checked Chess.com",
  reviewCommitted: "Game checked",
  nemesisCommit: "Nemesis updated",
};

function showReview(data: GameReview) {
  const { game, review, insights, timeline } = data;
  const moments = (data.practiceMoments ?? data.moments).toSorted((a, b) => a.ply - b.ply);
  const opponent = el("h2", `vs ${game.opponent || "unknown opponent"}`);
  opponent.title = opponent.textContent!;
  // Whose side you were on and both ratings, so the boards below read from your point of view.
  const side = game.color === "black" ? "Black" : game.color === "white" ? "White" : "";
  const ratings = game.myRating > 0 ? `${formatCount(game.myRating)}${game.opponentRating > 0 ? ` vs ${formatCount(game.opponentRating)}` : ""}` : "";
  const count = data.summary ? gameMistakes(data.summary) : "";
  const meta = el("p", [gameDate(game), side ? `You played ${side}` : "", ratings].filter(Boolean).join(" · "));
  if (count) meta.append(el("br"), count);
  meta.className = "report-meta";
  const outcome = resultLabel[game.result];
  const result = el("p", resultMark(game.result), outcome);
  result.className = "game-outcome";
  const hero = el("section", opponent, result, meta);
  hero.className = "report-header hero";
  if (game.opening && !/^unknown(?: opening)?$/i.test(game.opening)) {
    const opening = el("p", game.opening);
    opening.title = game.opening;
    opening.className = "report-opening";
    hero.append(opening);
  }
  const links = el("div");
  links.className = "report-links";
  if (moments.length > 1) {
    // The same lead move as Games, Review and Analysis.
    const lead = data.summary?.primary ?? data.summary?.biggest;
    const largest = moments.find(moment => moment.ply === lead) ?? moments.reduce((a, b) => a.drop >= b.drop ? a : b);
    links.append(link(`Jump to move ${largest.moveNumber}`, `#ply-${largest.ply}`, "review-link"));
  }
  if (/^https:\/\/(?:www\.)?chess\.com\/game\//i.test(game.url)) {
    links.append(link("View on Chess.com", game.url, "review-link"));
  }
  if (links.childElementCount) hero.append(links);

  const takeawaysHead = el("div", el("h2", "Takeaways"));
  takeawaysHead.className = "ledger-head";
  const summary = el("section", takeawaysHead);
  summary.className = "review-insights";
  const moves = moments.length ? gameMoves(game.pgn) : undefined;
  const takeaways = new Set<string>();
  const withheld: Withheld[] = [];
  // Every practice position in the game, whatever ply a takeaway claims: a takeaway with a
  // missing or mismatched ply can still name another position's reply.
  const stories = moments.map(moment => readStory(moment, game.color, moves));
  const guarded: Guarded[] = moments.flatMap((moment, index) => {
    const story = stories[index];
    return story && isTrainableMoment(moment) ? [{ id: moment.momentId, ply: moment.ply, story, bestSan: moment.bestSan }] : [];
  });
  if (insights?.length) {
    const items = el("ul", ...insights.map((insight) => {
      const index = insight.ply === undefined ? -1 : moments.findIndex((moment) => moment.ply === insight.ply);
      const label = insightLabel[insight.kind] ?? "Takeaway";
      // A takeaway about a practice position, or one naming any practice position's reply, would
      // give the answer away: it shows once those threats have been revealed.
      const waiting = givesAway(guarded, insight.explanation, guarded.find((entry) => entry.ply === insight.ply)?.id);
      const text = el("p", takeawayText(insight.explanation));
      const title = index >= 0 ? link(`${label} · Move ${moments[index]!.moveNumber}`, `#moment-${index + 1}`, "review-link") : el("strong", label);
      if (!waiting.size) {
        takeaways.add(insight.explanation);
        return el("li", title, text);
      }
      text.hidden = true;
      text.dataset.afterReveal = "";
      const cue = el("small", [...waiting].some(id => id.startsWith("best:")) ? " · after Show best move" : " · after Show threat");
      cue.className = "takeaway-wait";
      withheld.push({ node: text, waiting, cue });
      return el("li", title, cue, text);
    }));
    summary.append(items);
  } else if (!reviewReady(review?.phase)) {
    summary.append(message(review?.phase === "failed" ? "We couldn’t check this game." : "We haven’t checked this game yet."));
  } else if (!moments.length) {
    summary.append(el("p", "No mistakes."));
  }

  const pointsHead = el("div", el("h2", "Moves to practice"));
  pointsHead.className = "ledger-head";
  const turningPoints = el("section", pointsHead);
  moments.forEach((moment, index) => {
    const card = momentCard(moment, game, data.summary, stories[index] ?? null, index, takeaways, withheld, guarded);
    const previous = moments[index - 1];
    const next = moments[index + 1];
    const nav = el("nav");
    nav.className = "moment-nav";
    nav.setAttribute("aria-label", `Position to practice ${index + 1} of ${moments.length}`);
    if (previous) nav.append(link(`← Move ${previous.moveNumber}`, `#ply-${previous.ply}`, "review-link"));
    nav.append(link(vocab.games, historyUrl(historyOffset(), game.gameId), "review-link"));
    if (next) nav.append(link(`Move ${next.moveNumber} →`, `#ply-${next.ply}`, "review-link"));
    card.append(nav);
    turningPoints.append(card);
  });
  turningPoints.className = "game-turning-points";
  const events = el("details", el("summary", "Import history"));
  events.className = "report-proof";
  if (game.nemesisCommit) events.append(el("p", `Opponent profile ${game.nemesisCommit.slice(0, 8)}`));
  const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
  events.append(timeline.length ? el("ol", ...timeline.map((event) => {
    const time = el("time", timestamp.format(event.at));
    time.dateTime = new Date(event.at).toISOString();
    time.title = time.dateTime;
    return el("li", el("strong", eventLabels[event.step] ?? "Game update"), " ", time);
  })) : el("p", "No events recorded yet."));
  if (moments.length === 1) pointsHead.hidden = true;
  return [hero, ...(moments.length ? [turningPoints] : []), ...(summary.childElementCount > 1 ? [summary] : []), events];
}

export async function openGameReport(mount: HTMLElement, credentials: Credentials) {
  const back = link("← Games", historyUrl(historyOffset()), "review-link report-back");
  const content = el("div");
  content.className = "report-content";
  mount.replaceChildren(back, content);
  async function load() {
    content.replaceChildren(loadingState({ board: true }));
    try {
      let gameId = new URLSearchParams(location.search).get("gameId");
      if (!gameId) {
        const { games } = await ownerJson<{ games: GameRecord[] }>(credentials, "games?limit=1");
        gameId = games[0]?.gameId ?? null;
        if (gameId) history.replaceState(null, "", reportUrl(gameId));
      }
      if (!gameId) {
        content.replaceChildren(emptyState({ text: "Your games will appear here after import.", action: { label: "Open my games", href: "/games" } }));
        return;
      }
      const data = await ownerJson<GameReview>(credentials, `review?${new URLSearchParams({ gameId })}`);
      back.href = historyUrl(historyOffset(), data.game.gameId);
      content.replaceChildren(...showReview(data));
      // The requested position doesn't exist until the review has loaded.
      const target = document.getElementById(location.hash.slice(1));
      if (target && content.contains(target)) {
        target.focus({ preventScroll: true });
        (target.closest(".report-moment") ?? target).scrollIntoView({ block: "start" });
      }
      if (!reviewReady(data.review?.phase) && data.review?.phase !== "failed") {
        content.querySelector(".review-insights")?.append(button("Check again", () => { void load(); }));
      }
    } catch (error) {
      content.replaceChildren(errorState(error, () => { void load(); }));
    }
  }
  await load();
}

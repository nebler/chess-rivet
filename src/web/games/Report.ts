import { Chess } from "chess.js";
import type { GameRecord, MomentRecord, TimelineRecord } from "../../domain/types.ts";
import { motifLabel } from "../../domain/motifs.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import { moveCaption } from "../moveCaption.ts";
import { ownerJson, type Credentials, type GameReview } from "./api.ts";
import { formatCount, gameDate, historyOffset, historyUrl, insightLabel, momentLabel, reportUrl, resultLabel, reviewReady } from "./copy.ts";
import { symbolFor, symbolNode } from "../symbols.ts";
import { annotation, button, el, errorText, link, message, resultMark, swing } from "./dom.ts";
import { storyBoard } from "./replay.ts";
import { gameMoves, headline, readStory, revealsReply, type GameMoves, type Story } from "./story.ts";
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

function momentCard(moment: MomentRecord, game: GameRecord, moves: GameMoves | undefined, index: number, takeaways: ReadonlySet<string>) {
  // The threat type rides on the category line, so the board's actions follow the board directly.
  const themes = (moment.motif ?? []).map((motif) => motifLabel(motif).toLowerCase());
  const category = el("p", symbolNode(symbolFor(moment.kind)), el("b", momentLabel(moment.kind)),
    ` · Move ${moment.moveNumber}`, ...themes.map((theme) => ` · ${theme}`));
  category.className = "tag";
  const mark = el("span", annotation(moment.kind));
  mark.className = "ann";
  const heading = el("h3", `You played ${moment.playedSan}`, mark);
  const story = readStory(moment, game.color, moves);
  // On a practice position, sentences that name the reply wait for "Show threat".
  const explanation = (moment.evidence.explanation ?? [])
    .filter((sentence) => !takeaways.has(sentence)).map((sentence) => {
      const node = el("p", sentence);
      if (story && revealsReply(story, sentence)) {
        node.hidden = true;
        node.dataset.afterReveal = "";
      }
      return node;
    });
  const scores = swing(moment.beforeWin, moment.afterWin);
  const header = el("header", category, heading);
  header.className = "moment-heading";
  header.id = `ply-${moment.ply}`;
  header.tabIndex = -1;
  const caption = story ? headline(story) : playedCaption(moment);
  const line = el("p", caption ?? "");
  line.className = "moment-headline";
  line.setAttribute("aria-live", "polite");
  if (caption) header.append(line);
  // The reason and the win-chance drop come before the board, so a phone shows both at once.
  header.append(scores);
  const details = el("div");
  details.className = "moment-copy";
  // Practice and the analysis replay come straight after the board's own controls.
  const actions = el("div");
  actions.className = "moment-actions";
  if (isTrainableMoment(moment)) {
    const query = new URLSearchParams({ moment: moment.momentId });
    actions.append(link("Practice this position", `/drills?${query}`, "button-primary review-link"));
  }
  if (game.result === "loss") {
    const query = new URLSearchParams({ view: "moment", game: game.gameId, ply: String(moment.ply), hash: game.pgnHash });
    actions.append(link(`Replay move ${moment.moveNumber}`, `/analysis?${query}`, "review-link"));
  }
  if (actions.childElementCount) details.append(actions);
  if (!isTrainableMoment(moment) && moment.bestSan && moment.bestSan !== moment.playedSan) {
    details.append(el("p", `Engine’s choice: ${moment.bestSan}`));
  }
  details.append(...explanation);
  const onReveal = (shown: Story) => {
    line.textContent = headline(shown);
    for (const node of details.querySelectorAll<HTMLElement>("[data-after-reveal]")) node.hidden = false;
  };
  const card = el("article", header, storyBoard(story, game.color, { onReveal }), details);
  card.id = `moment-${index + 1}`;
  card.tabIndex = -1;
  card.className = "report-moment";
  return card;
}

const eventLabels: Record<TimelineRecord["step"], string> = {
  poll: "Archive poll recorded",
  reviewCommitted: "Review committed",
  nemesisCommit: "Nemesis updated",
};

function showReview(data: GameReview) {
  const { game, review, insights, timeline } = data;
  const moments = data.moments.toSorted((a, b) => a.ply - b.ply);
  const opponent = el("h2", `vs ${game.opponent || "unknown opponent"}`);
  opponent.title = opponent.textContent!;
  const hero = el("section", opponent,
    el("p", [gameDate(game), game.color ? `Played ${game.color}` : "",
      game.myRating > 0 ? `${formatCount(game.myRating)} rating` : ""].filter(Boolean).join(" · ")));
  hero.className = "report-header hero";
  const outcome = resultLabel[game.result];
  const result = el("p", resultMark(game.result), outcome);
  result.className = "game-outcome";
  if (game.opening && !/^unknown(?: opening)?$/i.test(game.opening)) {
    const opening = el("span", game.opening);
    opening.title = game.opening;
    opening.className = "report-opening";
    result.append(opening);
  }
  hero.append(result);
  const links = el("div");
  links.className = "report-links";
  if (moments.length > 1) {
    const largest = moments.reduce((a, b) => a.drop >= b.drop ? a : b);
    links.append(link(`Biggest drop · Move ${largest.moveNumber}`, `#ply-${largest.ply}`, "review-link"));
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
  if (insights?.length) {
    const items = el("ul", ...insights.map((insight) => {
      const index = insight.ply === undefined ? -1 : moments.findIndex((moment) => moment.ply === insight.ply);
      const label = insightLabel[insight.kind] ?? "Takeaway";
      // A takeaway that names a practice position's reply would give the answer away: the card says it after the reveal.
      const story = index >= 0 ? readStory(moments[index]!, game.color, moves) : null;
      const withheld = story !== null && revealsReply(story, insight.explanation);
      if (!withheld) takeaways.add(insight.explanation);
      const text = withheld ? [] : [el("p", insight.explanation)];
      return el("li", index >= 0 ? link(`${label} · Move ${moments[index]!.moveNumber}`, `#moment-${index + 1}`, "review-link") : el("strong", label),
        ...text);
    }));
    summary.append(items);
  } else if (!reviewReady(review?.phase)) {
    summary.append(message(review?.phase === "failed" ? "This game could not be reviewed." : "This game is waiting for review."));
  } else if (!moments.length) {
    summary.append(el("p", "No practice moments were recorded in this review."));
  }

  const pointsHead = el("div", el("h2", "Turning points"));
  pointsHead.className = "ledger-head";
  const turningPoints = el("section", pointsHead);
  moments.forEach((moment, index) => {
    const card = momentCard(moment, game, moves, index, takeaways);
    const previous = moments[index - 1];
    const next = moments[index + 1];
    const nav = el("nav");
    nav.className = "moment-nav";
    nav.setAttribute("aria-label", `Turning point ${index + 1} of ${moments.length}`);
    if (previous) nav.append(link(`← Move ${previous.moveNumber}`, `#ply-${previous.ply}`, "review-link"));
    nav.append(link("Game history", historyUrl(historyOffset(), game.gameId), "review-link"));
    if (next) nav.append(link(`Move ${next.moveNumber} →`, `#ply-${next.ply}`, "review-link"));
    card.append(nav);
    turningPoints.append(card);
  });
  turningPoints.className = "game-turning-points";
  const events = el("details", el("summary", "Import and review timeline"));
  events.className = "report-proof";
  if (game.nemesisCommit) events.append(el("p", `Opponent profile ${game.nemesisCommit.slice(0, 8)}`));
  const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
  events.append(timeline.length ? el("ol", ...timeline.map((event) => {
    const time = el("time", timestamp.format(event.at));
    time.dateTime = new Date(event.at).toISOString();
    time.title = time.dateTime;
    return el("li", el("strong", eventLabels[event.step] ?? "Review event"), " ", time);
  })) : el("p", "No events recorded yet."));
  return [hero, ...(summary.childElementCount > 1 ? [summary] : []), ...(moments.length ? [turningPoints] : []), events];
}

export async function openGameReport(mount: HTMLElement, credentials: Credentials) {
  const back = link("← Game history", historyUrl(historyOffset()), "review-link report-back");
  const content = el("div");
  content.className = "report-content";
  mount.replaceChildren(back, content);
  async function load() {
    content.replaceChildren(message("Loading game review…"));
    try {
      let gameId = new URLSearchParams(location.search).get("gameId");
      if (!gameId) {
        const { games } = await ownerJson<{ games: GameRecord[] }>(credentials, "games?limit=1");
        gameId = games[0]?.gameId ?? null;
        if (gameId) history.replaceState(null, "", reportUrl(gameId));
      }
      if (!gameId) {
        content.replaceChildren(message("Your game reviews will appear here after import."));
        return;
      }
      const data = await ownerJson<GameReview>(credentials, `review?${new URLSearchParams({ gameId })}`);
      back.href = historyUrl(historyOffset(), data.game.gameId);
      content.replaceChildren(...showReview(data));
      // The requested position doesn't exist until the review has loaded.
      const target = document.getElementById(location.hash.slice(1));
      if (target && content.contains(target)) {
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: "start" });
      }
      if (!reviewReady(data.review?.phase) && data.review?.phase !== "failed") {
        content.querySelector(".review-insights")?.append(button("Check again", () => { void load(); }));
      }
    } catch (error) {
      content.replaceChildren(message(errorText(error), "alert"), button("Try again", () => { void load(); }));
    }
  }
  await load();
}

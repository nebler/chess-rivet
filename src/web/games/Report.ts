import { Chess } from "chess.js";
import type { GameRecord, MomentRecord, TimelineRecord } from "../../domain/types.ts";
import { motifLabel } from "../../domain/motifs.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import { moveCaption } from "../moveCaption.ts";
import { ownerJson, type Credentials, type GameReview } from "./api.ts";
import { formatCount, gameDate, historyOffset, historyUrl, insightLabel, momentLabel, reportUrl, resultLabel, reviewReady } from "./copy.ts";
import { symbolFor, symbolNode } from "../symbols.ts";
import { annotation, button, el, errorText, link, message, resultMark, swing } from "./dom.ts";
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

export function position(moment: MomentRecord, color: GameRecord["color"]) {
  let ranks: ReturnType<Chess["board"]>;
  try { ranks = new Chess(moment.fen).board(); }
  catch {
    const unavailable = el("p", "Position unavailable.");
    unavailable.className = "report-position";
    return unavailable;
  }
  if (color === "black") ranks.reverse().forEach((rank) => rank.reverse());
  const board = el("figure");
  board.className = "report-position report-board";
  board.setAttribute("role", "img");
  board.setAttribute("aria-label", `Position before ${moment.playedSan}, ${color} at the bottom`);
  ranks.forEach((rank, row) => rank.forEach((piece, column) => {
    const file = color === "black" ? 7 - column : column;
    const square = `${"abcdefgh"[file]}${color === "black" ? row + 1 : 8 - row}`;
    const cell = el("span");
    cell.className = (row + column) % 2 ? "dark-square" : "light-square";
    if (square === moment.playedUci.slice(0, 2) || square === moment.playedUci.slice(2, 4)) cell.classList.add("played-square");
    if (piece) {
      const image = el("img");
      image.alt = "";
      image.src = `/drills/pieces/${piece.color}${piece.type.toUpperCase()}.svg`;
      cell.append(image);
    }
    if (row === 7) cell.append(el("small", square[0]!));
    if (column === 0) {
      const rankLabel = el("small", square[1]!);
      rankLabel.className = "report-rank";
      cell.append(rankLabel);
    }
    board.append(cell);
  }));
  return board;
}

function momentCard(moment: MomentRecord, game: GameRecord, index: number, takeaways: ReadonlySet<string>) {
  const category = el("p", symbolNode(symbolFor(moment.kind)), el("b", momentLabel(moment.kind)), ` · Move ${moment.moveNumber}`);
  category.className = "tag";
  const mark = el("span", annotation(moment.kind));
  mark.className = "ann";
  const heading = el("h3", `You played ${moment.playedSan}`, mark);
  const motifs = el("p", ...(moment.motif ?? []).map((motif) => el("span", symbolNode(symbolFor(motif)), motifLabel(motif))));
  motifs.className = "moment-themes";
  const explanation = (moment.evidence.explanation ?? [])
    .filter((sentence) => !takeaways.has(sentence)).map((sentence) => el("p", sentence));
  const scores = swing(moment.beforeWin, moment.afterWin);
  const header = el("header", category, heading);
  header.className = "moment-heading";
  header.id = `ply-${moment.ply}`;
  header.tabIndex = -1;
  const caption = playedCaption(moment);
  if (caption) header.append(el("p", caption));
  const details = el("div");
  details.className = "moment-copy";
  if (moment.motif?.length) details.append(motifs);
  details.append(...explanation, scores);
  if (isTrainableMoment(moment)) {
    const query = new URLSearchParams({ moment: moment.momentId });
    details.append(link("Practice this position", `/drills?${query}`, "button-primary review-link"));
  } else if (moment.bestSan && moment.bestSan !== moment.playedSan) {
    details.append(el("p", `Engine’s choice: ${moment.bestSan}`));
  }
  if (game.result === "loss") {
    const query = new URLSearchParams({ view: "moment", game: game.gameId, ply: String(moment.ply), hash: game.pgnHash });
    details.append(link(`Replay move ${moment.moveNumber}`, `/analysis?${query}`, "review-link"));
  }
  const card = el("article", header, position(moment, game.color), details);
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
  if (insights?.length) {
    const items = el("ul", ...insights.map((insight) => {
      const index = insight.ply === undefined ? -1 : moments.findIndex((moment) => moment.ply === insight.ply);
      const label = insightLabel[insight.kind] ?? "Takeaway";
      return el("li", index >= 0 ? link(`${label} · Move ${moments[index]!.moveNumber}`, `#moment-${index + 1}`, "review-link") : el("strong", label),
        el("p", insight.explanation));
    }));
    summary.append(items);
  } else if (!reviewReady(review?.phase)) {
    summary.append(message(review?.phase === "failed" ? "This game could not be reviewed." : "This game is waiting for review."));
  } else if (!moments.length) {
    summary.append(el("p", "No practice moments were recorded in this review."));
  }

  const takeaways = new Set((insights ?? []).map(({ explanation }) => explanation));
  const pointsHead = el("div", el("h2", "Turning points"));
  pointsHead.className = "ledger-head";
  const turningPoints = el("section", pointsHead);
  moments.forEach((moment, index) => {
    const card = momentCard(moment, game, index, takeaways);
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

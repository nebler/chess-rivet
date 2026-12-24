import type { TimelineRecord } from "../../domain/types.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import { namesBestMove } from "../practice.ts";
import { gameMistakes } from "../vocab.ts";
import type { GameReview } from "./api.ts";
import { gameDate, insightLabel, takeawayText } from "./copy.ts";
import { button, el, link } from "./dom.ts";
import { gameMoves, readStory, revealsReply } from "./story.ts";

const eventLabels: Record<TimelineRecord["step"], string> = {
  poll: "Checked Chess.com",
  reviewCommitted: "Game checked",
  nemesisCommit: "Nemesis updated",
};

/** Preserve the report's takeaways under the replay. A takeaway may name a
 * different puzzle's solution, even when its own move isn't trainable. */
export function gameNotes(data: GameReview, jump: (ply: number) => void) {
  const { game, timeline, summary } = data;
  const history = gameMoves(game.pgn);
  const protectedMoves = (data.practiceMoments ?? data.moments)
    .filter(m => history?.[m.ply]?.before === m.fen && history[m.ply]?.lan === m.playedUci &&
      isTrainableMoment(m) && !data.fixedPlies?.includes(m.ply))
    .map(m => ({ moment: m, story: readStory(m, game.color, history) }));
  const section = el("section");
  section.className = "rv-notes";
  const meta = [gameDate(game), summary && gameMistakes(summary)].filter(Boolean).join(" · ");
  const info = el("details", el("summary", "Game notes · " + meta));
  const takeaways = (data.insights ?? []).map(insight => {
    const { ply, explanation } = insight;
    const label = insightLabel[insight.kind];
    const move = ply !== undefined ? history?.[ply] : undefined;
    const title = move && ply !== undefined
      ? button(label + " · " + move.san, () => jump(ply)) : el("strong", label);
    const blocked = protectedMoves.filter(({ moment, story }) =>
      namesBestMove(explanation, moment.bestSan) || !story ||
      (story.guarded && (moment.ply === ply || revealsReply(story, explanation))));
    const note = el("p");
    info.append(el("article", title, note));
    return (revealed: ReadonlySet<number>) => {
      const waiting = blocked.find(({ moment }) => !revealed.has(moment.ply));
      note.textContent = waiting ? "Reveal the solution on move " + waiting.moment.moveNumber + " to see this note."
        : takeawayText(explanation);
    };
  });
  if (/^https:\/\/(?:www\.)?chess\.com\/game\//i.test(game.url)) {
    info.append(link("View on Chess.com", game.url, "review-link"));
  }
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
  info.append(events);
  section.append(info);
  return { section, update: (revealed: ReadonlySet<number>) => takeaways.forEach(show => show(revealed)) };
}

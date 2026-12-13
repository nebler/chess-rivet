import { Chess, type Square } from "chess.js";
import type { Story, StoryKind } from "../../../server/analysis/story.ts";
import type { StreakGameResult } from "../../../server/analysis/streak-game.ts";
import type { StreakLoss, StreakSelection } from "../../../server/analysis/streak.ts";
import { loading } from "../moment/index.ts";
import { Stage, wait } from "../shared/stage.ts";
import type { AnalysisContext, AnalysisView } from "../types.ts";
import { CAUSE_ORDER, causeName, headline, pieceName, rule, type Decisive, type StreakCause } from "./copy.ts";
import "./streak.css";

/**
 * "Your streak": every loss as one small board at the move that decided it, grouped by cause.
 * The pattern is what you see across the boards; any board opens its moment.
 */

interface SetResponse {
  readonly selection: StreakSelection;
  readonly losses: readonly StreakLoss[];
  readonly results: Record<string, StreakGameResult>;
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/** One loss: the board at the decisive move, with the one arrow that explains it. */
function mini(loss: StreakLoss, d: Decisive, story: Story | null | undefined, open: () => void) {
  const card = node("button", "an-mini");
  card.type = "button";
  const stage = new Stage(loss.color);
  const facts = d.classification.threat;
  const from = d.uci.slice(0, 2), to = d.uci.slice(2, 4);
  let fen = d.fen;
  let shown = { from, to };
  // A hung piece is seen after your move; a missed threat, before it.
  if (story || d.classification.cause === "hung") {
    try {
      const chess = new Chess(fen);
      chess.move({ from, to, promotion: d.uci[4] ?? "q" });
      fen = chess.fen();
      if (story && story.cost.at > 0) {
        for (const san of d.reply.slice(0, story.cost.at)) shown = chess.move(san);
        fen = chess.fen();
      }
    } catch { /* keep the last complete position */ }
  }
  stage.set(fen);
  if (fen !== d.fen) stage.wash(shown.from, shown.to);
  const focus = story?.focus;
  if (focus?.kind === "mate") {
    if (focus.move) stage.arrow(focus.move.from, focus.move.to, "threat");
    if (focus.target) stage.ring(focus.target.square, "threat");
  } else if (focus?.kind === "capture" && focus.target) {
    const target = story?.cost.piece?.square ?? focus.target.square;
    const board = new Chess(fen);
    const attackers = story && story.cost.at > 0 ? board.attackers(target as Square, board.turn()) : focus.attackers;
    for (const attacker of attackers) stage.arrow(attacker, target, "threat");
    if (!attackers.length && focus.move) stage.arrow(focus.move.from, focus.move.to, "threat");
    stage.ring(target, "threat");
  } else if (!story && facts) {
    stage.arrow(facts.attacker.square, facts.target.square, "threat");
    stage.ring(facts.target.square, "threat");
  } else stage.arrow(from, to, "played");
  const label = node("span", "an-mini-label");
  const piece = story?.cost.piece;
  const lost = piece ? `${pieceName(piece.type)} on ${piece.square}` : story?.focus.kind === "mate" ? "Mate threat" : null;
  const move = story?.moveNumber ?? d.moveNumber;
  const title = lost ? `${lost[0]!.toUpperCase()}${lost.slice(1)} · move ${move}` : `Move ${move}`;
  label.append(node("b", "", title), node("span", "", `${story?.before ?? d.before}% → ${story?.after ?? d.after}% · ${loss.opponent}`));
  if (story && story.cost.at > 0) label.append(node("span", "", "Engine line"));
  card.title = story?.headline ?? loss.opponent;
  card.append(stage.el, label);
  card.setAttribute("aria-label", `${title}, against ${loss.opponent} on ${day(loss.playedAt)}. Open this moment.`);
  card.addEventListener("click", open);
  return card;
}

/** A story's group. A drop from a winning game is its own group: it is a different habit. */
type Group = StoryKind | "slip" | "tactic";
const storyGroup: Record<Group, string> = {
  "moved-into": "Moved into danger",
  "removed-guard": "Moved a defender away",
  "ignored-threat": "Missed an existing attack",
  material: "Risked material",
  tactic: "Missed a tactic",
  mate: "Missed a mate threat",
  slip: "Winning, then let it slip",
  drop: "Lost ground in one move",
  held: "No single move decided it",
};
/** The groups that all mean the same thing on the board: a piece was lost in one move. */
const PIECE_LOSS: readonly Group[] = ["moved-into", "removed-guard", "ignored-threat", "material"];
function groupOf(story: Story): Group {
  if (story.kind !== "drop") return story.kind;
  if (story.lesson === "missed-tactic" || story.lesson === "missed-mate") return "tactic";
  if (story.lesson === "missed-threat") return "ignored-threat";
  if (story.lesson === "thrown-win" || (story.before >= 70 && story.after <= 60 && story.before - story.after >= 20)) return "slip";
  return "drop";
}

export const view: AnalysisView<Pick<AnalysisContext, "open" | "api">> = {
  id: "streak",
  label: "Compare losses",
  open(mount, ctx) {
    let alive = true;
    let data: SetResponse | null = null;
    const done = new Map<string, StreakGameResult | null>();
    const cards = new Map<string, HTMLElement>();
    const root = node("div", "an-streak");
    mount.replaceChildren(root);

    function render() {
      if (!data) return;
      const all = data.losses;
      const found = all.flatMap((loss) => {
        const result = done.get(loss.gameId);
        return result?.decisive ? [{ loss, d: result.decisive, story: result.story, hash: result.pgnHash }] : [];
      });
      const groups = new Map<StreakCause | Group, typeof found>();
      for (const item of found) {
        const cause = item.story ? groupOf(item.story) : item.d.classification.cause;
        groups.set(cause, [...(groups.get(cause) ?? []), item]);
      }
      const order = [...Object.keys(storyGroup), ...CAUSE_ORDER];
      const byCount = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || order.indexOf(a[0]) - order.indexOf(b[0]));
      const isPieceLoss = (entry: (typeof byCount)[number]) => PIECE_LOSS.includes(entry[0] as Group);
      const pieceLosses = byCount.filter(isPieceLoss).reduce((sum, entry) => sum + entry[1].length, 0);
      // When losing a piece in one move is the biggest family, its groups come first, side by side.
      const pieceLed = pieceLosses >= 2 && pieceLosses >= (byCount[0]?.[1].length ?? 0);
      const ranked = pieceLed ? [...byCount.filter(isPieceLoss), ...byCount.filter((entry) => !isPieceLoss(entry))] : byCount;
      // Games with no confirmed turning point still belong in the denominator.
      const analysed = [...done.values()].filter(Boolean).length;
      const finished = done.size === all.length;
      const top = ranked[0];

      const s = data.selection;
      const sample = s.rule === "peak" && s.peak
        ? `Latest ${all.length} rated ${s.peak.timeClass} losses since your ${s.peak.rating} peak on ${day(s.peak.playedAt)}${s.latestRating ? ` · now ${s.latestRating}` : ""}`
        : `Latest ${all.length} rated ${all.length === 1 ? "loss" : "losses"}`;
      function summaryTitle() {
        if (!top) {
          if (!finished) return "Checking your losses…";
          if (!all.length) return "No rated losses in recent games.";
          return analysed ? "No turning point was confirmed." : "Couldn’t load the analysis.";
        }
        const [cause, positions] = top;
        if (!positions[0]!.story) return headline(cause as StreakCause, positions.length, analysed, analysed === all.length);
        if (pieceLed) return `A piece was at risk in ${pieceLosses} of ${analysed} losses.`;
        if (positions.length > 1) return `${storyGroup[cause as Group]} in ${positions.length} of ${analysed} losses`;
        return found.length === 1 ? "One key move to replay" : `Key moves in ${found.length} losses`;
      }
      const head = node("h2", "an-head", summaryTitle());

      const replayMove = ({ loss, d, hash }: (typeof found)[number]) =>
        ctx.open(loss.gameId, "moment", { ply: d.ply, hash });
      const sections = ranked.map(([cause, list]) => {
        const section = node("section", "an-streak-group");
        if (list.length > 2) section.classList.add("is-wide");
        const title = node("h3", "an-streak-cause");
        title.append(node("b", "", String(list.length)), list.some((item) => item.story) ? storyGroup[cause as Group] : causeName[cause as StreakCause]);
        const row = node("div", "an-streak-row");
        list.forEach((item, i) => {
          const { loss, d, story } = item;
          let card = cards.get(loss.gameId);
          if (!card) {
            card = mini(loss, d, story, () => replayMove(item));
            card.style.setProperty("--i", String(i));
            cards.set(loss.gameId, card);
            // Once it has arrived, moving it between groups must not replay its entrance.
            const arrived = card;
            setTimeout(() => arrived.classList.add("is-in"), 600);
          }
          row.append(card);
        });
        section.append(title, row);
        return section;
      });

      const tail: HTMLElement[] = [];
      if (!finished) tail.push(loading("Checking your losses:", done.size, all.length));
      else if (top) {
        const line = node("p", "an-rule");
        line.append(node("small", "", "Over the board"), top[1][0]!.story?.rule ?? rule(top[0] as StreakCause, top[1][0]!.d));
        tail.push(line);
      }
      const stories = found.flatMap(({ story }) => story ? [story] : []);
      const early = stories.filter((story) => story.kind !== "held" && story.moveNumber < 15).length;
      const summary = node("div", "an-streak-summary");
      const earlyNote = early ? ` · ${early} key ${early === 1 ? "move" : "moves"} before move 15` : "";
      const coverage = finished && analysed < all.length ? ` · ${analysed} analysed` : "";
      summary.append(head, node("p", "an-note", sample + coverage + earlyNote));
      const practice = node("a", "review-link an-streak-practice", "Practice against your Nemesis");
      practice.href = "/rematch";
      const groupsEl = node("div", "an-streak-groups");
      groupsEl.append(...sections);
      const lesson = ranked.flatMap(([, list]) => list).find(item => item.story?.practiceId);
      const actions = node("div", "an-actions");
      const opponent = (name: string) => name.length > 24 ? name.slice(0, 23) + "…" : name;
      if (lesson) {
        const train = node("a", "button-primary", `Practice move ${lesson.story!.moveNumber} vs ${opponent(lesson.loss.opponent)}`);
        train.href = `/drills?moment=${encodeURIComponent(lesson.story!.practiceId!)}`;
        actions.append(train);
      } else if (top && found.length > 1) {
        const target = top[1][0]!;
        const replay = node("button", "button-primary", `Replay vs ${opponent(target.loss.opponent)}`);
        replay.onclick = () => replayMove(target);
        actions.append(replay);
      }
      const intro = node("div", "an-streak-intro");
      intro.append(summary, actions);
      // With only one replay, put the invitation on the board itself.
      if (finished && found.length === 1 && !lesson) {
        const label = groupsEl.querySelector(".an-mini-label");
        label?.append(node("span", "an-mini-open", "Replay this move"));
      }
      const guide = node("p", "an-note an-streak-guide", "Possible threats and estimated win chances." +
        (stories.some(s => s.source === "preview") ? " Includes preliminary analysis." : ""));
      if (finished && [...done.values()].some(v => !v)) {
        const retry = node("button", "control", "Retry failed games");
        retry.onclick = () => { done.clear(); cards.clear(); void load(); };
        actions.append(retry);
      }
      root.replaceChildren(intro, ...(found.length ? [guide, groupsEl] : []), ...tail, practice);
    }

    async function load() {
      root.replaceChildren(loading("Finding the losses in your streak…"));
      for (let attempt = 0; ; attempt++) {
        try { data = await ctx.api<SetResponse>("streak/set"); break; }
        catch {
          if (!alive) return;
          if (attempt >= 2) {
            const again = node("button", "control", "Try again");
            again.type = "button";
            again.addEventListener("click", () => void load());
            root.replaceChildren(node("p", "an-note", "Couldn't load your losses."), again);
            return;
          }
          await wait(1500);
        }
      }
      if (!alive || !data) return;
      for (const loss of data.losses) if (data.results[loss.gameId]) done.set(loss.gameId, data.results[loss.gameId]!);
      render();
      for (const loss of data.losses) {
        if (done.has(loss.gameId)) continue;
        let result: StreakGameResult | null = null;
        for (let attempt = 0; attempt < 4 && alive; attempt++) {
          try { result = await ctx.api<StreakGameResult>(`streak/game?${new URLSearchParams({ id: loss.gameId, ...(attempt ? { retry: "1" } : {}) })}`); break; }
          catch { await wait(1500 * (attempt + 1)); }
        }
        if (!alive) return;
        done.set(loss.gameId, result);
        render();
      }
    }

    void load();
    return () => { alive = false; };
  },
};

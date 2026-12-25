import { gameUrl } from "../../games/routes.ts";
import { cause, mistakeLabel, noTurningPoints, vocab } from "../../vocab.ts";
import { Chess, type Square } from "chess.js";
import { costOf } from "../../../domain/reason.ts";
import type { Story, StoryKind } from "../../../server/analysis/story.ts";
import type { StreakGameResult } from "../../../server/analysis/streak-game.ts";
import type { StreakLoss, StreakSelection } from "../../../server/analysis/streak.ts";
import { alreadySafe, practiceHeadline, practiceLink, practiceNote } from "../../practice.ts";
import { boardFrame } from "../../ui/board-frame.ts";
import { Stage, wait } from "../shared/stage.ts";
import { ownerJson, type Credentials } from "../../games/api.ts";
import { CAUSE_ORDER, causeName, headline, pieceName, rule, type Decisive, type StreakCause } from "./copy.ts";
import "./streak.css";

/**
 * Show one loss at a time. Keep the requested game in focus as results arrive.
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

function loading(text: string, done = 0, total = 0) {
  const el = node("div", "an-loading"), bar = node("span"), fill = node("i");
  fill.style.transform = `scaleX(${total ? Math.max(0.03, done / total) : 0.03})`;
  bar.append(fill);
  el.append(node("p", "an-note", total ? `${text} ${done} of ${total}` : text), bar);
  el.setAttribute("role", "status");
  return el;
}

const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });

/** One loss: the board at the decisive move, with the one arrow that explains it. */
function mini(loss: StreakLoss, d: Decisive, story: Story | null | undefined, open: () => void) {
  const card = node("button", "an-mini");
  card.type = "button";
  const stage = new Stage(loss.color, { coords: true });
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
  const threat = (a: string, b: string) => {
    const dx = a.charCodeAt(0) - b.charCodeAt(0);
    const dy = Number(a[1]) - Number(b[1]);
    if (Math.abs(dx * dy) === 2) stage.knightArrow(a, b, "threat");
    else stage.arrow(a, b, "threat");
  };
  const focus = story?.focus;
  if (focus?.kind === "mate") {
    if (focus.move) threat(focus.move.from, focus.move.to);
    if (focus.target) stage.ring(focus.target.square, "threat");
  } else if (focus?.kind === "capture" && focus.target) {
    const target = story?.cost.piece?.square ?? focus.target.square;
    const board = new Chess(fen);
    const attackers = story && story.cost.at > 0 ? board.attackers(target as Square, board.turn()) : focus.attackers;
    for (const attacker of attackers) threat(attacker, target);
    if (!attackers.length && focus.move) threat(focus.move.from, focus.move.to);
    stage.ring(target, "threat");
  } else if (!story && facts) {
    threat(facts.attacker.square, facts.target.square);
    stage.ring(facts.target.square, "threat");
  } else stage.arrow(from, to, "played");

  const piece = story?.cost.piece;
  const lost = piece ? `${pieceName(piece.type)} on ${piece.square}` : story?.focus.kind === "mate" ? "Mate threat" : null;
  const move = story?.moveNumber ?? d.moveNumber;
  const title = lost ? `${lost[0]!.toUpperCase()}${lost.slice(1)} · move ${move}` : `Move ${move}`;
  card.title = story ? practiceHeadline(story.headline, d.bestSan, d.san) : loss.opponent;
  card.append(stage.el);
  const { el: board, evaluate } = boardFrame(card, { evaluation: loss.color });
  evaluate(story && story.cost.at > 0 ? null : fen === d.fen ? d.before : d.after);

  card.setAttribute("aria-label", `${title}, against ${loss.opponent} on ${day(loss.playedAt)}. See the game.`);
  card.addEventListener("click", open);
  return board;
}

/** A story's group. A drop from a winning game is its own group: it is a different habit. */
type Group = StoryKind | "slip" | "tactic";
const storyGroup: Record<Group, string> = {
  "moved-into": "Moved onto an attacked square",
  "removed-guard": "Moved a defender away",
  "ignored-threat": cause.threat,
  material: cause.piece,
  tactic: cause.tactic,
  mate: cause.mate,
  slip: cause.slip,
  drop: "Win chance fell",
  held: cause.unclear,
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

/** What the last losses have in common: one at a time, sorted by what went wrong. */
export function openLosses(mount: HTMLElement, credentials: Credentials) {
  let data: SetResponse | null = null;
  const done = new Map<string, StreakGameResult | null>();
  let selected = new URLSearchParams(location.search).get("game");
  let expanded = false;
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
        return analysed ? noTurningPoints : "Couldn’t load the lessons.";
      }
      const [cause, positions] = top;
      if (!positions[0]!.story) return headline(cause as StreakCause, positions.length, analysed, analysed === all.length);
      if (pieceLed) return `A piece was left hanging in ${pieceLosses} of ${analysed} losses.`;
      if (positions.length > 1) return `${storyGroup[cause as Group]} in ${positions.length} of ${analysed} losses`;
      return found.length === 1 ? "One mistake to learn from" : `Mistakes in ${found.length} losses`;
    }
    const head = node("h2", "an-head", summaryTitle());

    // The review shows the same mistake with the whole game around it.
    const replayMove = ({ loss, d }: (typeof found)[number]) => location.assign(gameUrl(loss.gameId, d.ply));
    const summary = node("div", "an-streak-summary"), back = node("a", "review-link an-back", "← Games");
    back.href = "/games";
    summary.append(back, head, node("p", "an-note", sample));
    const active = document.activeElement;
    const focus = active && root.contains(active) ? [...root.querySelectorAll("button, a, summary")].findIndex(x => x === active) : -1;
    root.replaceChildren(summary);
    const ordered = ranked.flatMap(([, list]) => list);
    const current = ordered.find(item => item.loss.gameId === selected) ?? ordered[0];
    if (current) {
      if (!selected || !all.some(loss => loss.gameId === selected)) selected = current.loss.gameId;
      const { loss, story, d } = current;
      const index = ordered.indexOf(current);
      const layout = node("div", "an-streak-focus");
      const board = mini(loss, d, story, () => replayMove(current));
      const side = node("div", "an-streak-side");
      const controls = node("div", "an-step-controls");
      const switchTo = (id: string, focus: string) => {
        selected = id;
        render();
        root.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
      };
      const arrow = (delta: number, label: string) => {
        const button = node("button", "control", label);
        button.onclick = () => switchTo(ordered[(index + delta + ordered.length) % ordered.length]!.loss.gameId,
          delta === 1 ? ".an-step-controls button:last-child" : ".an-step-controls button:first-child");
        return button;
      };
      if (ordered.length > 1) controls.append(arrow(-1, "← Previous"), node("span", "an-note", `${index + 1} of ${ordered.length}`), arrow(1, "Next →"));
      const replay = node("button", story?.practiceId ? "control" : "button-primary", "See the game");
      replay.onclick = () => replayMove(current);
      const move = node("h3", "", `You played ${d.san}`);
      const target = story?.focus.target;
      const attacker = story?.focus.move?.from;
      const piece = attacker && new Chess(d.fen).get(attacker);
      // The review's words for the piece the board marks, so both pages tell one story.
      const cost = story && costOf(d.fen, d.san, d.reply, "your");
      const marked = story?.cost.piece?.square ?? target?.square;
      const reason = cost && (!marked || cost.target === marked) ? cost.text : story?.focus.kind === "capture" && target && piece && story.cost.at === 0
        ? `Their ${pieceName(piece.type)} on ${attacker} can take your ${pieceName(target.type)} on ${target.square}.`
        : story ? practiceHeadline(story.headline, d.bestSan, d.san) : rule(d.classification.cause, d);
      const label = story?.lesson ? mistakeLabel(story.lesson, story.ply, done.get(loss.gameId)?.summary) : story ? storyGroup[groupOf(story)] : causeName[d.classification.cause];
      side.append(controls, node("p", "an-note", `Move ${d.moveNumber} vs ${loss.opponent} · ${label}`),
        move, node("p", "an-reason", reason),
        story?.practiceId ? practiceLink(story.practiceId) : story?.playedMovePasses ? node("small", "", alreadySafe) : practiceNote(),
        node("p", "an-note", `${vocab.winChance} · ${d.before}% → ${d.after}%`), replay);
      layout.append(board, side);
      root.append(layout);
      if (ordered.length > 1) {
        const groups = node("details", "an-loss-list");
        groups.open = expanded;
        groups.ontoggle = () => { if (groups.isConnected) expanded = groups.open; };
        groups.append(node("summary", "", "Browse by mistake type"));
        for (const [cause, items] of ranked) {
          groups.append(node("h3", "", items.some(i => i.story) ? storyGroup[cause as Group] : causeName[cause as StreakCause]));
          for (const item of items) {
            const pick = node("button", "control", `vs ${item.loss.opponent} · Move ${item.d.moveNumber} · ${item.d.san}`);
            pick.setAttribute("aria-pressed", String(item === current));
            pick.onclick = () => {
              expanded = false;
              switchTo(item.loss.gameId, ".an-mini");
              root.scrollIntoView({ block: "start" });
            };
            groups.append(pick);
          }
        }
        root.append(groups);
      }
    }
    if (focus >= 0 && active) {
      const match = [...root.querySelectorAll<HTMLElement>("button, a, summary")].find(x => x.className === active.className && x.textContent === active.textContent);
      match?.focus({ preventScroll: true });
    }
    if (!finished) root.append(loading("Checking your losses:", done.size, all.length));
    else if ([...done.values()].some(v => !v)) {
      const retry = node("button", "control", "Retry failed games");
      retry.onclick = () => { done.clear(); void load(); };
      root.append(retry);
    }
  }

  async function load() {
    root.replaceChildren(loading("Finding the losses in your streak…"));
    for (let attempt = 0; ; attempt++) {
      try { data = await ownerJson<SetResponse>(credentials, "analysis/streak/set"); break; }
      catch {
        if (!root.isConnected) return;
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
    if (!root.isConnected || !data) return;
    for (const loss of data.losses) if (data.results[loss.gameId]) done.set(loss.gameId, data.results[loss.gameId]!);
    render();
    for (const loss of data.losses) {
      if (done.has(loss.gameId)) continue;
      let result: StreakGameResult | null = null;
      for (let attempt = 0; attempt < 4 && root.isConnected; attempt++) {
        try { result = await ownerJson<StreakGameResult>(credentials, `analysis/streak/game?${new URLSearchParams({ id: loss.gameId, ...(attempt ? { retry: "1" } : {}) })}`); break; }
        catch { await wait(1500 * (attempt + 1)); }
      }
      if (!root.isConnected) return;
      done.set(loss.gameId, result);
      render();
    }
  }

  void load();
}

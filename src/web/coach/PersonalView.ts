import { gameUrl } from "../games/routes.ts";
import { resultLabel } from "../games/copy.ts";
import { vocab } from "../vocab.ts";
import { Chess, type Square } from "chess.js";
import {
  stepsOf,
  modeOf,
  taughtFirst,
  unaidedStep,
  unseenFirst,
  type CoachLedger,
  type CoachResult,
  type CoachStep,
} from "../../domain/coach.ts";
import { recallKind, recallOutcome, type RecallKind } from "../../domain/recall.ts";
import { Stage } from "../analysis/shared/stage.ts";
import { loadingState } from "../ui/state.ts";
import { button, el, link } from "../games/dom.ts";
import { paintMarks, actions, lessonHead, setMeta, revealBoard } from "./GuideView.ts";
import { topic, another, groupSpots, type Spot } from "./personal.ts";
import { whyLine } from "./goals.ts";
import type { Evidence } from "./scan.ts";
import { askOnBoard, branchOnBoard, showPosition } from "./DecisionView.ts";
import {
  headline,
  stepOf,
  misses,
  unaided,
  type Attempt,
  type Branch,
  type SquareDecision,
  type Verdict,
} from "./decision.ts";
import type { DrillStep } from "./insight.ts";
import { conversionLesson, type ConversionOptions } from "./ConversionView.ts";
import "./personal.css";

function box(cls: string, ...children: (Node | string)[]) {
  const d = el("div", ...children);
  d.className = cls;
  return d;
}
function primary(label: string, action: () => void) {
  const b = button(label, action);
  b.className = "button-primary";
  return b;
}
function context({ game, item }: Spot) {
  return (game.timeClass || "Game") + " · vs " + game.opponent + " · move " + item.fen.split(" ")[5];
}
/** How the first response to the first question went, in words. */
function outcome(r: CoachResult) {
  const [s] = stepsOf(r);
  if (!s || s.first === "none") return "answer shown";
  return (s.first === "right" ? "correct" : "missed") + (s.hint ? " with hint" : "");
}
/** The decisions after the first one: the other side's reply and the follow-up. */
function later(r: CoachResult) {
  const rest = stepsOf(r).slice(1);
  return rest.length ? " · then " + rest.filter(unaidedStep).length + "/" + rest.length + " without help" : "";
}
/** The latest delayed recall of a position, in words. A shown answer is not graded. */
export function recallLine(r: CoachResult) {
  return (
    (recallKind(r) === "fresh" ? "New position, same idea · " : "Same position · ") +
    { unfinished: "follow-up unfinished", remembered: "remembered", missed: "missed", shown: "answer shown, not graded" }[recallOutcome(r)]
  );
}
/** One line per position on the shelf: what was taught, what the first test measured, and recall. */
export function status(l: CoachLedger | undefined) {
  const recall = l?.lastRecall ? recallLine(l.lastRecall) : null;
  if (!l?.first) return recall ?? (l?.study?.hint ? "Hint used · not tested yet" : l?.study ? "Walked through · not tested yet" : null);
  if (modeOf(l.first) === "practice")
    return l.recall && l.recall.at <= l.first.at ? recall + " · practiced since" : "Practice · first test not synced";
  return (
    (taughtFirst(l) ? "Tested after a walkthrough · " : "First test · ") +
    outcome(l.first) +
    later(l.first) +
    (recall ? " · " + recall : "")
  );
}

/** The board-led lead of the Coach home. Phone: heading, board, action. Desktop: board left. */
export function lead(o: {
  kicker: string;
  title: string;
  context: string;
  fen?: string;
  label?: string;
  primary?: [string, () => void, string?];
  secondary?: [string, () => void, string?];
  busy?: boolean;
  /** Why this lesson is next, from evidence in the player's games. */
  why?: string;
}) {
  const fen = o.fen;
  const preview = new Stage(fen && new Chess(fen).turn() === "b" ? "black" : "white", { coords: true });
  if (fen) preview.set(fen);
  preview.el.setAttribute("role", "img");
  preview.el.setAttribute("aria-label", o.label ?? "Empty board while your games are checked");
  const board = box("cs-lead-board", preview.el);
  if (o.busy) board.classList.add("is-busy");
  const actions = box("cs-lead-actions");
  for (const [i, a] of [o.primary, o.secondary].entries()) {
    if (!a) continue;
    const b = button(a[0], a[1]);
    b.className = i ? "control quiet" : "button-primary";
    if (a[2]) b.dataset.act = a[2];
    actions.append(b);
  }
  const section = el(
    "section",
    box(
      "cs-lead-head",
      box("cs-kicker", o.kicker),
      // While the games are checked the lead is the shared loading state: one line and the dots,
      // over the empty board that holds the place of the position.
      o.busy ? loadingState({ label: o.title }) : el("h2", o.title),
      el("p", o.context),
      ...(o.why ? [box("cs-why", o.why)] : []),
    ),
    board,
    actions,
  );
  section.className = "cs-lead hero";
  return section;
}

const toMove = (fen: string) => (new Chess(fen).turn() === "w" ? "White" : "Black") + " to move";
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The newest idea found in the player's own games, or null when none is waiting. */
export function personalLead(
  games: Evidence[],
  attempts: Map<string, CoachLedger>,
  launch: (s: Spot, group: Spot[], test: boolean) => void,
  fresh: boolean,
) {
  const group = groupSpots(games, attempts)[0];
  const spot = group?.[0];
  if (!group || !spot || (fresh && attempts.has(spot.item.id))) return null;
  const { item } = spot;
  const others = group.length - 1;
  return lead({
    kicker: "From your games · " + (attempts.has(item.id) ? "Revisit" : "New"),
    title: topic(item),
    context:
      capital(context(spot)) +
      " · " +
      toMove(item.fen) +
      (others ? " · " + others + (others === 1 ? " more game" : " more games") + " with this idea" : ""),
    fen: item.fen,
    label: "Position before move " + item.fen.split(" ")[5] + " · " + toMove(item.fen),
    why: whyLine(group),
    primary: ["Test myself", () => launch(spot, group, true), "test"],
    secondary: ["Walk me through it", () => launch(spot, group, false), "walk"],
  });
}

/**
 * First tests on positions from the player's games. Only a first test of an unseen position is a
 * score. Tests after a walkthrough are counted apart, and practice never changes either.
 */
export function personalRecord(attempts: Map<string, CoachLedger>) {
  const ledgers = [...attempts.entries()].filter(([id]) => id.startsWith("spot:")).map(([, l]) => l);
  const tests = ledgers.map(unseenFirst).filter((r): r is CoachResult => !!r);
  const firsts = tests.filter((r) => stepsOf(r)[0]?.first !== "none");
  const shown = tests.length - firsts.length;
  // Practice after a recall of a fresh position has no first test to miss: the recall came first.
  const missing = ledgers.filter(
    (l) => l.first && modeOf(l.first) === "practice" && !(l.recall && l.recall.at <= l.first.at),
  ).length;
  const taught = ledgers.filter((l) => l.first && modeOf(l.first) !== "practice" && taughtFirst(l)).length;
  if (!tests.length && !taught && !missing) return null;
  const steps = firsts.map(stepsOf);
  const rest = steps.flatMap((s) => s.slice(1));
  const parts = [
    ...(firsts.length ? [steps.filter((s) => s[0] && unaidedStep(s[0])).length + "/" + firsts.length + " first tries without help"] : []),
    ...(shown ? [shown + " shown before answering, not scored"] : []),
    ...(missing ? [missing + " missing a synced first test"] : []),
    ...(rest.length ? [rest.filter(unaidedStep).length + "/" + rest.length + " later decisions"] : []),
    ...(taught ? [taught + " after a walkthrough, not scored"] : []),
  ];
  const line = box("cs-personal-count", "Your games · " + parts.join(" · "));
  line.title =
    "A first test is your first answer to a position you had not been shown. Hints, retries and later visits are practice.";
  return line;
}

export function personalShelf(
  games: Evidence[],
  attempts: Map<string, CoachLedger>,
  launch: (s: Spot, group: Spot[], test: boolean) => void,
  checkNote: string | null = null,
  expanded = new Map<string, number>(),
) {
  const groups = groupSpots(games, attempts);
  const shelf = box("cs-personal");
  if (!groups.length) {
    if (games.length)
      shelf.append(
        el(
          "p",
          "No matching positions yet in " +
            games.length +
            (games.length === 1 ? " game" : " games") +
            ". Practice the set positions above meanwhile.",
        ),
      );
    else shelf.append(link("Import games for personal guides", "/games"));
    return shelf;
  }
  const detail = el(
    "details",
    el(
      "summary",
      "Your games · " +
        groups.length +
        (groups.length === 1 ? " idea" : " ideas") +
        " in " +
        games.length +
        (games.length === 1 ? " game" : " games"),
    ),
  );
  detail.className = "cs-fold";
  detail.open = expanded.has("games");
  detail.append(
    el(
      "p",
      "One position per idea per game, including wins and draws. A tactic counts as missed only when a short Stockfish check confirms it changed the game. Unconfirmed ones are shown as examples.",
    ),
  );
  if (checkNote) {
    const note = el("small", checkNote);
    note.className = "cs-check-note";
    detail.append(note);
  }
  for (const list of groups) {
    const n = list.filter((s) => s.item.outcome === "missed").length;
    const section = el(
      "details",
      el("summary", topic(list[0]!.item) + " · " + list.length + (n ? " · " + n + " missed" : "")),
    );
    const concept = list[0]!.item.concept;
    section.dataset.concept = concept;
    section.addEventListener("toggle", () => {
      if (!section.open || section.childElementCount > 1) return;
      let cursor = 0;
      function more(count = 6) {
        for (const s of list.slice(cursor, cursor + count)) {
          const record = status(attempts.get(s.item.id));
          const choice = button("", () => launch(s, list, true));
          choice.append(
            el("span", context(s)),
            el(
              "small",
              resultLabel[s.game.result] +
                " · " +
                (record
                  ? record
                  : s.item.outcome === "missed" && s.item.check
                    ? "missed · engine-checked"
                    : s.item.outcome),
            ),
          );
          section.append(choice);
        }
        cursor += count;
        section.dataset.shown = String(cursor);
        if (cursor < list.length) {
          const expand = button("More games", () => {
            expand.remove();
            more();
          });
          section.append(expand);
        }
      }
      more(expanded.get(concept) || 6);
    });
    section.open = expanded.has(concept);
    detail.append(section);
  }
  shelf.append(detail);
  return shelf;
}

/** The shelf's entry to the king and queen ending. Needs no imported games. */
export function conversionEntry(open: () => void) {
  const b = button("", open);
  b.className = "control cs-kq-entry";
  b.dataset.act = "conversion";
  b.append(
    el("span", "Win with king and queen"),
    el("small", "Box the king, leave it a move, bring your king, mate. Unscored practice."),
  );
  return b;
}

export function personalLesson(
  spot: Spot,
  currentGroup: () => Spot[],
  attempts: Map<string, CoachLedger>,
  test: boolean,
  go: (s: Spot) => void,
  home: () => void,
  save: (r: CoachResult) => Promise<void>,
  sync: HTMLElement,
  checkMove: (fen: string, played: string) => Promise<{text: string; reply: string | null; harmful: boolean; better: string | null} | null>,
  /** A delayed recall: the position learned before, and whether this one is the same or fresh. */
  recall?: { of: string; kind: RecallKind },
  onMate?: ConversionOptions["onMate"],
) {
  const { item, game } = spot;
  const review = link("Review this move", gameUrl(game.gameId, item.ply));
  const b = new Chess(item.fen);
  const side = b.turn() === "w" ? "White" : "Black";
  const board = new Stage(side === "White" ? "white" : "black", { coords: true });
  const meta = box("cs-meta");
  const head = lessonHead(
    button("‹ Guides", home),
    el("h2", test ? "Read the board" : topic(item)),
    meta,
    "cs-guide-head",
  );
  const panel = box("cs-panel");
  panel.setAttribute("aria-live", "polite");
  const startedAt = Date.now();
  const start = performance.now();
  const prior = attempts.get(item.id);
  // The first test of this position is the score. A later visit is practice, and a test after a
  // walkthrough is saved as seen. Each decision keeps its first response; retries never upgrade it.
  // A recall is its own record: never a first test, never practice. A position first met as a fresh
  // recall has been answered, so a later visit is practice rather than an unseen test.
  const mode = recall && test ? "recall" : prior?.first || prior?.recall ? "practice" : "test";
  const seen = mode === "test" && taughtFirst(prior);
  const steps: CoachStep[] = [];
  let at = 0;
  let seconds = 0;
  function persist(pending: boolean) {
    const s0 = steps[0];
    if (!s0) return;
    if (!at) {
      at = Date.now();
      seconds = Math.min(86400, Math.round((performance.now() - start) / 1000));
    }
    void save({
      id: item.id,
      mode,
      ...(seen ? { seen } : {}),
      ...(mode === "recall" ? { of: recall!.of, ...(pending ? {pending: true as const} : {}) } : {}),
      // A tapped square is not a plan or a move. The steps say what each decision was.
      plan: s0.kind === "choice" && s0.first === "right",
      move: s0.kind === "move" && s0.first === "right",
      finish: null,
      hint: s0.hint,
      revealed: s0.first === "none",
      at,
      startedAt,
      seconds,
      steps: steps.slice(),
    });
  }
  /** Saves the decision at `index` of the first run through the lesson. */
  function track(index: number | null, kind: CoachStep["kind"], who: CoachStep["side"]) {
    if (!test || index === null || index > steps.length || index >= 12) return {};
    const update = (a: Attempt, pending = false) => {
      const step = stepOf(a, kind, who);
      if (!step) return;
      const priorStep = steps[index];
      if (priorStep && priorStep.tries === step.tries && priorStep.revealed === step.revealed) return;
      steps[index] = step;
      persist(pending);
    };
    return { onSettle: update };
  }
  function rememberHint(control: HTMLButtonElement) {
    control.addEventListener("click", () => {
      if (test && !steps.length) study(true);
    }, { once: true });
  }
  function study(hint = false) {
    void save({
      id: item.id,
      mode: "study",
      plan: false,
      move: false,
      finish: null,
      hint,
      revealed: !hint,
      at: Date.now(),
      seconds: 0,
    });
  }
  function set(pos: Chess, label: string) {
    showPosition(board, pos);
    revealBoard(board.el);
    setMeta(meta, label);
    board.el.setAttribute("aria-label", label + " · " + side + " at bottom");
  }
  const bare = (san: string) => san.replace(/[+#]+$/, "");
  const name = (pos: Chess) => (pos.turn() === "w" ? "White" : "Black");
  /** Stalemate lessons go on to how to actually win, from this game's position when it is K+Q v K. */
  function winLink() {
    if (item.concept !== "stalemate-check") return [];
    const open = button("Learn to win king and queen v king", () => {
      const parent = head.parentElement;
      if (!parent) return;
      parent.replaceChildren(...conversionLesson({ back: home, start: item.fen, ...(onMate ? { onMate } : {}) }));
      window.scrollTo(0, 0);
      const title = parent.querySelector("h2");
      if (title) {
        title.tabIndex = -1;
        title.focus({ preventScroll: true });
      }
    });
    open.classList.add("quiet", "cs-kq-open");
    open.dataset.act = "conversion";
    return [open];
  }
  const drawMove = (m: { from: string; to: string; piece: string; color: string }, tone: "played" | "good" | "threat") => {
    if (m.piece === "n") board.knightArrow(m.from, m.to, tone);
    else board.arrow(m.from, m.to, tone);
  };
  function drillStart(node: DrillStep) {
    const pos = new Chess(item.fen);
    const played = node.setup.map((san) => pos.move(san));
    return { pos, last: played.at(-1) };
  }
  /**
   * One generated question. `index` is its place in the first run through the line, or null for a
   * retry or replay. Each question of the first run keeps its first response; the rest is practice.
   */
  function drillAsk(node: DrillStep, index: number | null) {
    const first = index === 0;
    const { pos, last } = drillStart(node);
    const origin = node.source === "game" ? "In your game" : "Possible line";
    set(pos, origin + (last ? " · " + last.san : "") + " · " + name(pos) + " to move");
    if (last) {
      board.wash(last.from, last.to);
      drawMove(last, "played");
    }
    const originLabel = node.source === "game" ? "your game" : "possible line";
    const role = name(pos) === side ? "Play as " + name(pos) + " · " + originLabel
      : name(pos) + " · " + originLabel + " · " + side + " at bottom";
    setMeta(meta, role);
    const questionLabel = () => board.el.getAttribute("aria-label") ?? "";
    const tag = box(
      "cs-tag",
      first
        ? firstTag()
        : node.title +
            (node.source === "game" ? "" : " · not from your game") +
            (index !== null && test && mode !== "practice" ? " · decision " + (index + 1) : " · practice"),
    );
    const who = name(pos) === side ? "own" : "other";
    const tracked = track(index, node.decision.kind, who);
    const asked = askOnBoard({
      board,
      fen: pos.fen(),
      decision: node.decision,
      restoreMarks: () => {
        if (last) {
          board.wash(last.from, last.to);
          drawMove(last, "played");
        }
      },
      onMiss: (a: Attempt) => {
        tracked.onSettle?.(a);
        if (first && a.responses.length === 1 && mode !== "practice") tag.textContent = missedTag();
      },
      onSolve: (a, v) => {
        const next = node.next?.[v.key];
        const ply = node.setup.length + (node.decision.kind === "move" ? 1 : 0);
        tracked.onSettle?.(a, !!next && next.setup.length >= ply);
        drillAnswer(node, index, a, v);
      },
      onReveal: (a) => {
        tracked.onSettle?.(a);
        drillAnswer(node, index, a);
      },
      onBranch: (br) => {
        // The question stays open: the same panel, hint state and first response come back.
        const question = Array.from(panel.childNodes);
        const label = questionLabel();
        whatIf(pos.fen(), br, {
          label: "Back to the question",
          run: () => {
            panel.replaceChildren(...question);
            setMeta(meta, role);
            board.el.setAttribute("aria-label", label);
            asked.resume();
            asked.branch.focus({ preventScroll: true });
          },
        });
      },
    });
    rememberHint(asked.hint);
    const help = actions(asked.hint, asked.reveal);
    help.classList.add("cs-ask");
    panel.replaceChildren(
      tag,
      el("h3", node.decision.question),
      asked.message,
      asked.branch,
      ...(asked.choices ? [asked.choices] : []),
      help,
    );
    revealBoard(board.el);
    board.el.querySelector<HTMLElement>('.an-key[tabindex="0"]')?.focus({ preventScroll: true });
  }
  function whatIf(fen: string, br: Branch, back: { label: string; run: () => void }) {
    panel.replaceChildren(
      branchOnBoard({
        board,
        fen,
        branch: br,
        orientation: side,
        setRole: (text) => setMeta(meta, text),
        back,
      }),
    );
    revealBoard(board.el);
  }
  function drillAnswer(node: DrillStep, place: number | null, a: Attempt, v?: Verdict) {
    const first = place === 0;
    board.playable(null);
    const { pos } = drillStart(node);
    const d = node.decision;
    const index = d.kind === "choice" ? d.options.findIndex((o) => o.correct) : -1;
    const answer = v?.label ?? (d.kind === "choice" ? d.options[index]!.label : d.answers[0]!);
    const key = v?.key ?? (d.kind === "choice" ? String(index) : bare(answer));
    let shown = answer;
    const fen = pos.fen();
    let played = "";
    board.clear();
    if (d.kind === "move") {
      const m = pos.move(answer);
      shown = m.san;
      played = m.lan;
      showPosition(board, pos);
      board.wash(m.from, m.to);
      drawMove(m, "good");
    } else board.set(pos.fen());
    const explained = node.explain[key];
    if (explained) paintMarks(board, pos, explained.marks);
    const label = (v ? "Your try · " : "Example · ") + shown + " · " +
      (pos.isCheckmate() ? "Checkmate" : pos.isDraw() ? "Draw" : name(pos) + " to move");
    setMeta(meta, label);
    board.el.setAttribute("aria-label", label + " · " + side + " at bottom");
    const heading = v
      ? (first && unaided(a) ? "Correct" : headline(a)) + " · " + shown
      : "One answer · " + shown;
    const next = node.next?.[key];
    // Distinguish playing the next turn from replaying a reply or rewinding to the decision.
    const currentPly = node.setup.length + (d.kind === "move" ? 1 : 0);
    const nextLabel = !next ? "" : next.setup.length < currentPly
      ? "Retry your move"
      : d.kind === "move" && next.setup.length > currentPly
        ? "See " + name(pos) + "’s reply"
        : "Continue as " + name(drillStart(next).pos);
    // Going on to the next decision continues the first run. Rewinding to retry is practice.
    const onward = place !== null && next && next.setup.length >= currentPly ? place + 1 : null;
    const forward = next
      ? primary(nextLabel, () => drillAsk(next, onward))
      : primary(item.recorded === item.steps.length ? "Replay game line" : "Replay example", () => step(1));
    const retry = button("Try again", () => drillAsk(node, null));
    panel.replaceChildren(
      el("h3", heading),
      el("p", explained?.text ?? (d.kind === "choice" ? d.options[Number(key)]!.reason : "")),
      ...(node.source === "possible" ? [box("cs-tag", "Possible line · not from your game")] : []),
      actions(retry, forward),
    );
    if (!next) {
      const other = another(currentGroup(), spot, attempts);
      // Outside the action row, which is pinned on phones.
      const leave = other ? button("Try another game", () => go(other)) : button("Back to Guides", home);
      leave.classList.add("quiet");
      panel.append(leave, ...winLink(), box("cs-rule", el("strong", "Before your next move"), el("p", item.habit)), review);
    }
    if (node.verifyReply && played) {
      const status = el("small", "Checking a few moves deeper…");
      panel.querySelector(".cs-actions")!.before(status);
      const original = first && node.setup.length === 1 && node.setup[0] === item.played
        ? checkMove(item.fen, new Chess(item.fen).move(item.played).lan)
        : null;
      void Promise.all([checkMove(fen, played), original]).then(([result, push]) => {
        if (!status.isConnected) return;
        if (original) {
          const context = !push ? "" : push.harmful
            ? "Stockfish prefers " + push.better + " to " + item.played + ". "
            : item.played + " passed the engine check. ";
          status.textContent = context + (!result ? "The pawn attack is an example only." :
            result.harmful ? name(new Chess(fen)) + " had a stronger move, " + result.better + "." :
            "The engine found no clear refutation of " + shown + ".");
          if (result?.harmful) panel.querySelector("h3")!.textContent = shown + " hits a piece but is risky";
          return;
        }
        status.textContent = result?.text ?? "The engine didn’t answer. Only their next capture was checked.";
        if (result?.harmful) {
          panel.querySelector("h3")!.textContent = shown + " looks safe, but it isn’t best";
          status.textContent = (result.reply ? name(pos) + " can answer " + result.reply + ". " : "") +
            "Stockfish prefers " + result.better + " over " + shown + ".";
        }
        if (result?.reply) {
          const reply = new Chess(pos.fen()).move(result.reply);
          board.clear();
          drawMove(reply, "threat");
          board.ring(reply.to, "threat");
        }
      });
    }
    revealBoard(board.el);
    forward.focus({ preventScroll: true });
  }
  function firstTag() {
    if (mode === "recall")
      return recall!.kind === "fresh"
        ? vocab.memoryCheck + " · new position from another game"
        : vocab.memoryCheck + " · same position as before";
    return mode === "practice"
      ? "Practice · first test saved"
      : seen
        ? "First test after a walkthrough · scored apart"
        : "Your first try";
  }
  function missedTag() {
    if (mode === "recall") return "Memory check saved as missed · keep looking";
    return seen ? "Saved as missed · keep looking" : "First try saved as missed · keep looking";
  }
  function ask() {
    if (item.drill) return drillAsk(item.drill, 0);
    set(b, side + " to move · " + context(spot));
    const tag = box("cs-tag", firstTag());
    const tracked = track(0, "square", "own");
    const decision: SquareDecision = {
      kind: "square",
      question: item.question,
      answers: item.answers as Square[],
      cue: item.hint,
    };
    const asked = askOnBoard({
      board,
      fen: item.fen,
      decision,
      intro: "Tap a square. Explain your choice to yourself before you look.",
      onMiss: (a) => {
        tracked.onSettle?.(a);
        if (a.responses.length === 1 && mode !== "practice") tag.textContent = missedTag();
      },
      onSolve: (a, v) => {
        tracked.onSettle?.(a);
        step(0, unaided(a) ? "Correct · " + v.label : headline(a), misses(a)[0]?.key as Square | undefined);
      },
      onReveal: (a) => {
        tracked.onSettle?.(a);
        step(0, "Worked example", misses(a)[0]?.key as Square | undefined);
      },
    });
    rememberHint(asked.hint);
    panel.replaceChildren(tag, el("h3", item.question), asked.message, actions(asked.hint, asked.reveal));
  }
  function step(i: number, label?: string, wrong?: Square) {
    const pos = new Chess(item.fen);
    for (const s of item.steps.slice(0, i)) pos.move(s.san);
    const last = pos.history({ verbose: true }).at(-1);
    const final = i === item.steps.length;
    set(
      pos,
      i
        ? (i <= item.recorded ? "Played" : "Possible line") +
            " · " +
            last!.san +
            " · " +
            i +
            " / " +
            item.steps.length
        : side + " to move · " + context(spot),
    );
    const stepData = item.steps[i - 1];
    if (last) board.wash(last.from, last.to);
    if (stepData && last) {
      // Preserve the route even for steps whose annotations only name the target.
      if (!stepData.marks.some((mark) => mark.replace("!", "").length === 4)) {
        const tone = last.color === b.turn() ? "good" : "threat";
        if (last.piece === "n") board.knightArrow(last.from, last.to, tone);
        else board.arrow(last.from, last.to, tone);
      }
      paintMarks(board, pos, stepData.marks);
    } else if (!item.drill) {
      const firstMove = new Chess(item.fen).move(item.steps[0]!.san);
      if (item.answers.includes(firstMove.to)) {
        if (firstMove.piece === "n") board.knightArrow(firstMove.from, firstMove.to, "good");
        else board.arrow(firstMove.from, firstMove.to, "good");
      } else if (item.concept === "abandoned-guard") {
        for (const square of item.answers) board.arrow(firstMove.from, square, "good", { thin: true });
      }
      for (const a of item.answers) board.ring(a, "good");
      if (wrong) board.ring(wrong, "threat");
    }
    const other = another(currentGroup(), spot, attempts);
    const next = final
      ? other
        ? primary("Try another game", () => go(other))
        : primary("Back to Guides", home)
      : primary(i === 0 ? "Show the line" : "Next move", () => step(i + 1));
    const back = button("Back", () => step(i - 1));
    const title =
      label ?? (i === 0 ? item.title : i <= item.recorded ? "In your game" : "One possible continuation");
    const controls = actions(...(i ? [back] : []), next);
    panel.replaceChildren(el("h3", title), el("p", stepData?.text ?? item.why));
    if (!i && item.drill) {
      panel.append(el("small", "You played " + item.played + ". Step through the line, or play both sides yourself."));
      const play = button("Play it on the board", () => drillAsk(item.drill!, null));
      play.classList.add("quiet");
      panel.append(play);
    } else if (!i)
      panel.append(
        el(
          "small",
          (!item.why.includes(item.played) ? "You played " + item.played + ". " : "") +
            (wrong ? "The red square was your first choice. " : "") +
            "Green marks " +
            (item.answers.length === 1 ? "the answer." : "the possible answers."),
        ),
      );
    // The engine evidence names the move, so it appears only once the answer is on the board.
    if (!i && item.check) {
      const note = el("p", item.check.text);
      note.className = "cs-check" + (item.check.counted ? "" : " is-uncounted");
      panel.append(note);
    }
    if (i === item.recorded + 1 && item.alternative) {
      const recordedMove = item.alternative;
      const compare = button("Compare with " + recordedMove + " in the game", () => {
        const actual = new Chess(item.fen);
        for (const m of item.steps.slice(0, item.recorded)) actual.move(m.san);
        const played = actual.move(recordedMove);
        set(actual, "Recorded game · " + played.san);
        board.wash(played.from, played.to);
        paintMarks(board, actual, [(played.color === b.turn() ? "" : "!") + played.from + played.to]);
        const mate = actual.moves().some((m) => m.endsWith("#"));
        panel.replaceChildren(
          el("h3", (played.color === b.turn() ? "You played " : "They played ") + played.san),
          el(
            "p",
            actual.isCheckmate()
              ? "That was checkmate."
              : mate
                ? "There is a mate in one for " + (actual.turn() === "w" ? "White" : "Black") + " here."
                : item.habit,
          ),
          actions(primary("Return to " + item.steps[i - 1]!.san, () => step(i))),
        );
      });
      compare.classList.add("quiet");
      panel.append(compare);
    }
    panel.append(controls);
    if (final) panel.append(...winLink(), box("cs-rule", el("strong", "Before your next move"), el("p", item.habit)));
    if (final) {
      panel.append(sync, review);
    }
  }
  if (test) ask();
  else {
    // A walkthrough teaches the position. It is saved so a later test is not read as unseen.
    study();
    step(0, "What to notice");
  }
  return [head, box("cs-play cs-guide cs-personal-board", box("cs-position", board.el), panel)];
}

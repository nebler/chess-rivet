import { Chess } from "chess.js";
import type { TodayPlan } from "../../actors/bank/today.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import { ownerJson, type Credentials, type GameReview } from "../games/api.ts";
import { el, link } from "../games/dom.ts";
import { gameUrl } from "../games/routes.ts";
import { practiceUrl, queueText } from "../practice.ts";
import { evidencePanel } from "../progress/evidence.ts";
import { readTimeControl, saveTimeControl, type TimeControl } from "../time-control.ts";
import { takeTurn } from "../rematch/studies.ts";
import { uiButton, uiLinkButton } from "../ui/button.ts";
import { errorState, loadingState } from "../ui/state.ts";
import { themeLabel } from "../vocab.ts";
import { duePosition, position, warmup } from "./board.ts";
import { begin, day, minute, names, phase, redistribute, schedule, speed, streak, type Session } from "./clock.ts";
import { sessionBar } from "./session.ts";
import { loadBook, saveBook } from "./sync.ts";
import "./today.css";

function cueFor(theme: string) {
  switch (theme) {
    case "hangingPiece": return "Before you move, check what you’ll leave undefended and who can take it.";
    case "fork": return "Before you move, ask whether one of their moves could attack two of your pieces at once.";
    case "pin": return "Before moving a defender, look along the line behind it.";
    case "mateIn1": case "mateIn2": case "backRankMate": return "Look at every check, yours and theirs, before you choose a move.";
    case "defensiveMove": return "Ask what their last move threatens before you make your own plan.";
    default: return "Look for " + themeLabel(theme).toLowerCase() + " chances for both sides before you move.";
  }
}

function timePicker(current: TimeControl, change: (choice: TimeControl) => void) {
  const picker = el("div");
  picker.className = "ui-seg";
  picker.setAttribute("role", "group");
  picker.setAttribute("aria-label", "Time control");
  for (const kind of ["blitz", "rapid"] as const) {
    const control = uiButton(kind === "blitz" ? "Blitz" : "Rapid", () => { if (kind !== current) change(kind); });
    control.setAttribute("aria-pressed", String(current === kind));
    picker.append(control);
  }
  return picker;
}

async function matchSummary(credentials: Credentials, gameId: string, host: HTMLElement) {
  host.replaceChildren(loadingState({ label: "Checking your Nemesis game" }));
  for (let attempt = 0; host.isConnected && attempt < 60; attempt++) {
    const review = await ownerJson<GameReview>(credentials, "review?" + new URLSearchParams({ gameId })).catch(() => null);
    if (review?.summary) {
      const ply = review.summary.biggest;
      const move = review.summary.moves.find(m => m.ply === ply);
      if (!move) { host.replaceChildren(el("p", "No counted mistakes in this game.")); return; }
      const target = review.practiceMoments?.find(m => m.ply === ply && isTrainableMoment(m));
      host.replaceChildren(el("h3", "Biggest mistake against Nemesis"),
        link("Move " + move.moveNumber + " · " + move.san + " · " + move.before + "% → " + move.after + "% win chance", gameUrl(gameId, move.ply, true), "review-link"));
      if (target) host.append(uiLinkButton("Practice this position", practiceUrl(target.momentId)));
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  host.replaceChildren(link("Check your game in Games", gameUrl(gameId), "review-link"));
}

export async function mountToday(root: HTMLElement, credentials: Credentials) {
  const { player } = credentials;
  const book = await loadBook(credentials);
  let selection = book.session?.selection ?? readTimeControl(player);
  let plan: TodayPlan;
  let controller: ReturnType<typeof sessionBar>;
  root.classList.add("today");
  function save() { saveBook(player, book); }
  function streakLine() {
    const n = streak([...plan.active.map(day), ...book.days]);
    return n === 0 ? "No active streak" : n + "-day practice streak";
  }
  function score(s: Session) {
    const yesterday = book.scores[day(s.started) - 1];
    return el("p", "Warm-up · " + (speed(s) ? speed(s) + " correct per minute"
      : s.warmDone ? s.warmRight + " of " + s.warmDone + " correct · Under a minute" : "Not played today") +
      (yesterday ? " · Yesterday " + yesterday : ""));
  }
  function summary(s: Session) {
    const back = s.missed + (s.missed === 1 ? " position" : " positions") + " will come back";
    const section = el("section", el("small", streakLine()),
      el("h2", s.solved ? s.solved + " solved" + (s.missed ? " · " + back : "") : s.missed ? back : "Session complete"),
      score(s), el("h3", "Tomorrow’s cue"), el("p", cueFor(plan.cue)));
    section.className = "today-summary hero";
    root.replaceChildren(section);
    if (s.finishedGame) {
      const result = el("div");
      section.append(result);
      void matchSummary(credentials, s.finishedGame, result);
    }
    section.append(uiButton("Finish session", controller.next, "primary"));
  }
  function run(s: Session) {
    controller = sessionBar(player, book, redraw);
    function redraw() {
      const ctx = { credentials, root, s, plan, book, save, redraw, next: controller.next };
      const step = s.index;
      const failed = (error: unknown) => {
        if (step === s.index) root.replaceChildren(errorState(error, redraw));
      };
      switch (phase(s)) {
        case "warm": warmup(ctx); break;
        case "queue": void duePosition(ctx).catch(failed); break;
        case "loss":
          if (!plan.lesson) { redistribute(s); controller.next(); break; }
          if (s.lessonDone) {
            const review = el("section", el("h2", "Replay your loss"), el("p", "Try the position again against a different reply."),
              s.study ? uiLinkButton("Resume replay", s.study, "primary") : takeTurn(credentials, plan.lesson.origin, "Replay vs Nemesis"),
              uiButton("Next · Nemesis", controller.next));
            review.className = "today-summary hero";
            root.replaceChildren(review);
            break;
          }
          void duePosition(ctx, plan.lesson).catch(failed);
          break;
        case "guide": {
          const section = el("section", el("small", "Guide · Converting a win"), el("h2", "Finish with a queen"),
            el("p", "Keep one escape square open until you’re ready to give checkmate."),
            uiLinkButton("Open guide", "/drills?mode=coach&guide=conversion", "primary"));
          section.className = "today-summary hero";
          root.replaceChildren(section);
          break;
        }
        case "play": {
          // The game ended on its own page and the player came back without pressing Wrap up.
          if (s.finishedGame) { controller.next(); break; }
          const { frame } = position(new Chess().fen());
          const launch = uiLinkButton(s.matchId ? "Resume game" : "Play vs Nemesis", "/rematch", "primary");
          launch.onclick = () => {
            if (s.matchId) {
              try { sessionStorage.setItem("chess-rivet:rematch:" + player, s.matchId); } catch { /* Browser storage disabled. */ }
            }
            save();
          };
          const prompt = el("div", el("small", "Your cue · " + themeLabel(plan.cue)), el("h2", cueFor(plan.cue)),
            launch, el("p", "Choose your side or continue a game. Finish the game even if the timer runs out."));
          prompt.className = "today-prompt";
          const layout = el("section", frame.el, prompt);
          layout.className = "today-exercise";
          root.replaceChildren(layout);
          break;
        }
        case "wrap": summary(s); break;
        case undefined: home(); break;
      }
    }
    redraw();
  }
  function startSession(blocks: Session["blocks"]) {
    book.session = { ...begin(blocks, Date.now()), selection };
    save();
    run(book.session);
  }
  /** Today's session is over. Say so, and let more training be a choice. */
  function done() {
    const more = plan.queue.length > 0;
    const section = el("section", el("small", streakLine()), el("h2", "Done for today"),
      el("h3", "Tomorrow’s cue"), el("p", cueFor(plan.cue)),
      ...(more ? [uiButton("Train 10 more minutes", () => startSession([
        { phase: "queue", duration: 10 * minute }, { phase: "wrap", duration: 2 * minute },
      ]))] : []),
      uiLinkButton("Play Nemesis", "/rematch", more ? "quiet" : undefined));
    section.className = "today-summary hero";
    root.replaceChildren(section);
  }
  function home() {
    if (book.since && day(book.since) === day()) { done(); return; }
    const blocks = schedule({ warm: !!plan.warm.length, queue: !!plan.queue.length, loss: !!plan.lesson,
      guide: plan.due < 5 && new Set([...book.days, ...plan.active.map(day)]).size % 3 === 2 });
    const first = plan.warm[0];
    const { frame, stage } = position(first?.fen ?? plan.lesson?.fen ?? new Chess().fen());
    frame.el.inert = true;
    frame.el.setAttribute("aria-hidden", "true");
    if (first) { stage.set(first.start); void stage.play(first); }
    const total = blocks.reduce((sum, block) => sum + block.duration, 0) / minute;
    const start = uiButton("Start " + total + " minutes", () => startSession(blocks), "primary");
    const steps = el("ol");
    steps.setAttribute("aria-label", "Today’s session");
    for (const b of blocks) {
      const extra = b.phase === "queue" ? (plan.due ? plan.due + " due" : "Fresh positions") : b.phase === "loss" && plan.lesson ? "vs " + plan.lesson.opponent
        : b.phase === "guide" ? "Queen ending" : b.phase === "warm" ? "Spot attacks"
        : b.phase === "play" ? "Play a game" : "Review & cue";
      steps.append(el("li", el("strong", names[b.phase]), el("span", extra), el("span", b.duration / minute + " min")));
    }
    const picker = timePicker(selection, value => {
      selection = value;
      saveTimeControl(player, value);
      void load();
    });
    const days = new Set([...book.days, ...plan.active.map(day)]);
    const track = el("div");
    track.className = "today-week";
    track.setAttribute("role", "img");
    const week = Array.from({ length: 7 }, (_, i) => day() - 6 + i);
    track.setAttribute("aria-label", week.filter(d => days.has(d)).length + " practice days in the last week");
    for (const d of week) {
      const dot = el("span");
      dot.dataset.active = String(days.has(d));
      track.append(dot);
    }
    const top = el("div", el("div", el("small", streakLine()), track), picker);
    top.className = "today-top";
    const focus = el("div", el("h2", first ? "Spot the threat" : "Train with Nemesis"),
      el("p", first ? "Find the piece under attack in your games. Then face Nemesis."
        : cueFor(plan.cue)));
    focus.className = "today-focus";
    const hero = el("section", top, focus, frame.el, steps, start);
    hero.className = "hero today-hero";
    const { count, biggest } = plan.recent;
    const activity = el("section", el("h2", "New since last session"));
    activity.append(el("p", !book.since ? "New reviews will appear here after your first session."
      : count + (count === 1 ? " reviewed game" : " reviewed games")));
    if (biggest) activity.append(link("Practice the biggest trainable mistake · " + biggest.number + ". " + biggest.san, practiceUrl(biggest.id), "review-link"));
    if (!plan.ownPractice?.waiting && !plan.ownPractice?.learning && !plan.ownPractice?.fixed) activity.append(link("Open Games to import more positions", "/games", "review-link"));
    activity.append(el("h3", "Practice queue"), el("p", queueText(plan.ownPractice) || "No positions yet"),
      el("p", "Solve without help, then recall it after 1 day, 3 more days and 7 more days to mark it fixed."));
    const yesterday = book.scores[day() - 1];
    if (yesterday) activity.append(el("p", "Yesterday’s warm-up · " + yesterday + " correct per minute"));
    const lower = el("div", activity);
    lower.className = "today-lower";
    if (plan.evidence) lower.append(evidencePanel(plan.evidence, selection, true));
    root.replaceChildren(hero, lower);
  }
  async function load() {
    root.replaceChildren(loadingState({ label: "Preparing today’s positions", board: true }));
    try {
      const path = "today?" + new URLSearchParams({ selection, since: String(book.since ?? 0) });
      for (;;) {
        const response = await ownerJson<TodayPlan | { pending: true; checked: number; total: number }>(credentials, path);
        if (!root.isConnected) return;
        if (response.pending) {
          const label = root.querySelector(".ui-state-text");
          if (label) label.textContent = "Finding practice positions · " + response.checked + " of " + response.total + " games checked";
          continue;
        }
        plan = response;
        break;
      }
      if (book.session && phase(book.session)) run(book.session);
      else home();
    } catch (error) { root.replaceChildren(errorState(error, () => void load())); }
  }
  await load();
}

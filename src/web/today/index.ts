import { Chess } from "chess.js";
import type { TodayPlan } from "../../actors/bank/today.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import { wait } from "../analysis/shared/stage.ts";
import { ownerJson, type Credentials, type GameReview, type ImportProgress } from "../games/api.ts";
import { el, link } from "../games/dom.ts";
import { gameUrl } from "../games/routes.ts";
import { practiceUrl } from "../practice.ts";
import { learnUrl } from "../puzzles/line-lesson.ts";
import { chosenTimeControl, saveTimeControl, type TimeControl } from "../time-control.ts";
import { uiButton, uiLinkButton } from "../ui/button.ts";
import { errorState, loadingState } from "../ui/state.ts";
import { themeLabel } from "../vocab.ts";
import { duePosition, position } from "./board.ts";
import { begin, day, minute, names, phase, redistribute, schedule, type Session } from "./clock.ts";
import { exampleBoard, nextTime } from "./recap.ts";
import { closed } from "./record.ts";
import { warmMinutes } from "./ladder.ts";
import { Questions, type Question } from "./questions.ts";
import { sessionBar } from "./session.ts";
import { loadBook, saveBook } from "./sync.ts";
import { firstQuestion, ladderOf, questionBoard, stepText, warmup } from "./warmup.ts";
import "./today.css";

function timePicker(kinds: readonly TimeControl[], current: TimeControl | null, change: (choice: TimeControl) => void) {
  const picker = el("div");
  picker.className = "ui-seg";
  picker.setAttribute("role", "group");
  picker.setAttribute("aria-label", "The games to train on");
  for (const kind of kinds) {
    const control = uiButton(kind[0]!.toUpperCase() + kind.slice(1), () => { if (kind !== current) change(kind); });
    control.setAttribute("aria-pressed", String(current === kind));
    picker.append(control);
  }
  return picker;
}

/** A way back to the Nemesis game. Once it is checked, straight to the move that cost the most. */
function lookBack(credentials: Credentials, gameId: string) {
  const host = el("span", uiLinkButton("Look at your Nemesis game", gameUrl(gameId)));
  void (async () => {
    for (let attempt = 0; attempt < 60; attempt++) {
      const review = await ownerJson<GameReview>(credentials, "review?" + new URLSearchParams({ gameId })).catch(() => null);
      if (review?.summary) {
        const target = review.practiceMoments?.find(m => m.ply === review.summary!.biggest && isTrainableMoment(m));
        if (target) host.replaceChildren(uiLinkButton("Try your biggest Nemesis mistake again", practiceUrl(target.momentId)));
        return;
      }
      await wait(2000);
      if (!host.isConnected) return;
    }
  })();
  return host;
}

/** The name of the opening is enough here. Its variation comes with the board. */
const lineText = ([line, ...more]: TodayPlan["lines"]) => line!.name.split(":")[0] + (more.length ? ` and ${more.length} more` : "");
const short = (): Session["blocks"] => [{ phase: "queue", duration: 10 * minute }];

export async function mountToday(root: HTMLElement, credentials: Credentials) {
  const { player } = credentials;
  const book = await loadBook(credentials);
  let selection = book.session?.selection ?? chosenTimeControl(player);
  let plan: TodayPlan;
  let questions: Questions;
  /** The first board of the warm-up. Without one there is no warm-up. */
  let first: Question | undefined;
  let controller: ReturnType<typeof sessionBar>;
  // Positions of a session that ended on this page. The plan was made before them, so more training leaves them out.
  let tried: string[] = [];
  root.classList.add("today");
  function save() { saveBook(player, book); }
  /** The last seven days, as they were. No streak to lose. */
  function week() {
    const days = new Set([...book.days, ...plan.active.map(day)]);
    const week = Array.from({ length: 7 }, (_, i) => days.has(day() - 6 + i)), count = week.filter(Boolean).length;
    const track = el("div", ...week.map(active => {
      const dot = el("span");
      dot.dataset.active = String(active);
      return dot;
    }));
    track.className = "today-week";
    track.setAttribute("aria-hidden", "true");
    return el("div", el("small", count ? "Practiced " + count + " of the last 7 days" : "The last 7 days"), track);
  }
  function run(s: Session, resumed = false) {
    controller = sessionBar(player, book, redraw);
    function redraw() {
      const keyboard = !!root.querySelector(":focus-visible");
      // The time ran out while the last board was still open, or is about to. A new board needs more than a few seconds.
      if (s.left < (resumed ? 1 : minute / 2) && (phase(s) === "warm" || phase(s) === "queue")) { controller.next(); return; }
      const ctx = { credentials, root, s, plan, questions, book, save, redraw, next: controller.next, keyboard };
      const step = s.index;
      const failed = (error: unknown) => {
        if (step === s.index) root.replaceChildren(errorState(error, redraw));
      };
      switch (phase(s)) {
        case "warm": void warmup(ctx).catch(failed); break;
        case "queue": void duePosition(ctx).catch(failed); break;
        case "loss":
          if (s.lessonDone) {
            // Solved before this page was opened again. Only a replay that was started is still worth a stop.
            if (!s.study) { controller.next(); break; }
            const review = el("section", el("h2", "Your replay is waiting"), uiLinkButton("Resume replay", s.study, "primary"),
              uiButton("Next step", controller.next));
            review.className = "today-summary hero";
            root.replaceChildren(review);
            break;
          }
          if (!plan.lesson) { redistribute(s); controller.next(); break; }
          void duePosition(ctx, plan.lesson).catch(failed);
          break;
        case "line": {
          const [line] = plan.lines;
          // Played on the Openings page since, or finished before the player came back.
          if (!line) { redistribute(s); controller.next(); break; }
          const url = learnUrl(line.moves, line.color, true);
          if (!resumed) { location.assign(url); break; }
          const { frame } = position(new Chess().fen()), prompt = el("div", el("small", "Opening line"), el("h2", line.name), uiLinkButton("Play it from memory", url, "primary"));
          prompt.className = "today-prompt";
          const layout = el("section", frame.el, prompt);
          layout.className = "today-exercise";
          root.replaceChildren(layout);
          break;
        }
        case "play": {
          // The game ended on its own page and the player came back without pressing Wrap up.
          if (s.finishedGame) { controller.next(); break; }
          // One start screen, and it is the game's own. Whoever comes back to Today still sees where they were.
          if (!resumed) { location.assign("/rematch"); break; }
          const { frame } = position(new Chess().fen());
          const launch = uiLinkButton(s.matchId ? "Resume game" : "Play Nemesis", "/rematch", "primary");
          launch.onclick = () => {
            if (s.matchId) {
              try { sessionStorage.setItem("chess-rivet:rematch:" + player, s.matchId); } catch { /* Browser storage disabled. */ }
            }
            save();
          };
          const prompt = el("div", el("h2", s.matchId ? "Your Nemesis game is waiting" : "Last step: a game against Nemesis"), launch);
          prompt.className = "today-prompt";
          const layout = el("section", frame.el, prompt);
          layout.className = "today-exercise";
          root.replaceChildren(layout);
          break;
        }
        case undefined: tried = s.attempted; void open().catch(failed); break;
      }
    }
    redraw();
    resumed = false;
  }
  function startSession(blocks: Session["blocks"]) {
    // More training after a session that ran past midnight still belongs to that evening.
    book.session = { ...begin(blocks, closed(book) && book.since || Date.now()), attempted: [...tried], ...(selection && { selection }) };
    save();
    run(book.session);
  }
  /** Today's session is over: one thing for the next game, shown on the board. More training is a choice. */
  function done() {
    const { example, games, of } = plan.habit, { last } = book;
    const habit = nextTime(plan.cue, example);
    if (last && last.habit !== habit) { last.habit = habit; save(); }
    const board = example && exampleBoard(example);
    const today = last && [
      !last.solved && !last.missed && last.warmDone && "Warm-up " + last.warmRight + " of " + last.warmDone,
      last.solved && last.solved + " solved",
      last.missed && last.missed + (last.missed > 8 ? " to try again" : " to try again tomorrow"),
    ].filter(Boolean).join(" · ");
    const actions = el("div",
      ...(last?.finishedGame ? [lookBack(credentials, last.finishedGame)] : []),
      ...(plan.queue.some(id => !tried.includes(id)) ? [uiButton("Train 10 more minutes", () => startSession(short()), "quiet")] : []),
      ...(last?.finishedGame ? [] : [uiLinkButton("Play Nemesis", "/rematch", "quiet")]));
    actions.className = "today-actions";
    const finished = el("div", el("strong", "Done for today"), el("span", today || ""));
    finished.className = "today-done";
    const prompt = el("div", el("small", "For your next game"), el("h2", habit));
    if (board && example) {
      prompt.append(board.note, board.again, el("small", "Your game vs " + example.opponent + " · move " + example.moveNumber +
        (games > 1 ? ". The same kind of mistake cost you in " + games + " of your last " + of + " " + (plan.selection ? plan.selection + " " : "") + "games." : "")));
    }
    prompt.className = "today-prompt";
    const lesson = el("section", ...(board ? [board.frame.el] : []), prompt);
    lesson.className = board ? "today-exercise" : "today-summary";
    const foot = el("div", week(), actions);
    foot.className = "today-foot";
    root.replaceChildren(finished, lesson, foot);
    board?.play();
  }
  /** No position yet: bring games in, wait for the ones being checked, or play. */
  async function empty() {
    const data = await ownerJson<ImportProgress>(credentials, "import-progress").catch(() => null);
    if (!root.isConnected) return;
    const waiting = data && (data.discoveryStatus === "discovering" || data.gamesFound > data.gamesReviewed + data.gamesFailed);
    const none = data && !waiting && (data.discoveryStatus === "empty" || data.gamesFound > 0);
    const focus = el("div", ...(waiting ? [el("h2", "Checking your games"), el("p", "Your first mistakes will be here in a minute or two.")]
      : none ? [el("h2", data.gamesFound ? "No mistakes to practice yet" : "No games to learn from yet"), el("p", "Play Nemesis. That game is checked too.")]
      : [el("h2", "Bring in your games"), el("p", "Every day you practice the mistakes you made in them.")]));
    focus.className = "today-focus";
    const { frame } = position(new Chess().fen());
    frame.el.inert = true;
    frame.el.setAttribute("aria-hidden", "true");
    const go = el("div", ...(none ? [uiLinkButton("Play Nemesis", "/rematch", "primary")]
      : [uiLinkButton(waiting ? "See your games" : "Bring in your games", "/games", "primary"), uiLinkButton("Play Nemesis first", "/rematch", "quiet")]));
    go.className = "today-go";
    const hero = el("section", focus, frame.el, go);
    hero.className = "hero today-hero";
    root.replaceChildren(hero);
    if (!waiting) return;
    await wait(10_000);
    if (hero.isConnected) void load(true);
  }
  async function open() {
    if (closed(book)) { done(); return; }
    // Shown on the start screen, and kept as the first one of the session.
    first = await firstQuestion(questions, ladderOf(book, plan.warm.rating));
    if (root.isConnected && !book.session) home();
  }
  function home() {
    if (!first && !plan.queue.length && !plan.lesson && !plan.lines.length) { void empty(); return; }
    const { step } = ladderOf(book, plan.warm.rating);
    const blocks = schedule({ warm: first ? warmMinutes(step) : 0, queue: !!plan.queue.length, loss: !!plan.lesson, line: !!plan.lines.length });
    const { frame } = first ? questionBoard(first) : position(plan.lesson?.fen ?? new Chess().fen());
    frame.el.inert = true;
    frame.el.setAttribute("aria-hidden", "true");
    const total = blocks.reduce((sum, block) => sum + block.duration, 0) / minute;
    // Half an hour is a lot to ask of somebody who has never seen a board of it. They start with the ten minutes the app is for.
    const newHere = book.since === undefined && !book.days.length && !!plan.queue.length;
    const start = uiButton(newHere ? "Or all " + total + " minutes" : "Start " + total + " minutes", () => startSession(blocks), newHere ? "quiet" : "primary");
    // A tired day still counts. Ten minutes go straight to the player's own mistakes.
    const brief = uiButton(newHere ? "Start 10 minutes" : "Only 10 minutes today", () => startSession(short()), newHere ? "primary" : "quiet");
    const steps = el("ol");
    steps.setAttribute("aria-label", "Today’s session");
    for (const b of blocks) {
      const extra = b.phase === "queue" ? (plan.due ? "Back again, and new ones" : "Find a better move") : b.phase === "loss" && plan.lesson ? "vs " + plan.lesson.opponent
        : b.phase === "warm" ? stepText(step) : b.phase === "line" ? lineText(plan.lines) : "A full game";
      steps.append(el("li", el("strong", names[b.phase]), el("span", extra), el("span", b.duration / minute + " min")));
    }
    const picker = timePicker(plan.kinds, plan.selection, value => {
      selection = value;
      saveTimeControl(player, value);
      void load();
    });
    const top = week();
    top.className = "today-top";
    // The one thing from the last closing screen, before the next games are played.
    const reminder = book.last?.habit;
    const focus = el("div", el("h2", newHere ? "Fix your mistakes" : first ? step > 1 ? "Look ahead" : "Spot the threat" : plan.queue.length ? "Fix your mistakes" : "Train with Nemesis"),
      el("p", newHere ? "Moves that went wrong in your own games. Find a better one." : reminder ? "From last time: " + reminder[0]!.toLowerCase() + reminder.slice(1)
        : nextTime(plan.cue, plan.habit.example)));
    focus.className = "today-focus";
    const go = el("div", ...(newHere ? [brief, start] : plan.queue.length ? [start, brief] : [start]));
    go.className = "today-go";
    const hero = el("section", ...(newHere ? [] : [top]), focus, frame.el, ...(newHere ? [] : [steps]), go);
    hero.className = "hero today-hero";
    root.replaceChildren(hero);
    // Below the session only what has changed. Numbers about getting better are on Progress.
    const { count } = plan.recent, own = plan.ownPractice, news = el("section");
    if (count) news.append(link(count + (count === 1 ? " new game" : " new games") + " checked since last time", "/games", "review-link"));
    if (own?.fixed || own?.learning) news.append(el("p", [own.fixed && own.fixed + (own.fixed === 1 ? " mistake" : " mistakes") + " fixed",
      own.learning && own.learning + (own.fixed ? "" : own.learning === 1 ? " solved mistake" : " solved mistakes") + " coming back"].filter(Boolean).join(" · ")));
    // Nothing to choose for somebody who plays one kind of game.
    const source = el("div", ...(news.childElementCount ? [news] : []), ...(plan.kinds.length > 1 ? [el("div", "Train on your games in", picker)] : []));
    source.className = "today-source";
    if (source.childElementCount) root.append(source);
  }
  async function load(quiet = false) {
    if (!quiet) root.replaceChildren(loadingState({ label: "Preparing today’s positions", board: true }));
    try {
      const path = "today?" + new URLSearchParams({ ...(selection && { selection }), since: String(book.since ?? 0) });
      for (;;) {
        const response = await ownerJson<TodayPlan | { pending: true; checked: number; total: number }>(credentials, path);
        if (!root.isConnected) return;
        if (response.pending) {
          const label = root.querySelector(".ui-state-text");
          if (label) label.textContent = "Finding practice positions · " + response.checked + " of " + response.total + " games checked";
          continue;
        }
        plan = response;
        // Nothing chosen yet, or a kind that is never played: the other pages follow what is shown here.
        if (plan.selection && plan.selection !== selection) saveTimeControl(player, selection = plan.selection);
        break;
      }
      questions = new Questions(plan.warm, day());
      if (book.session && phase(book.session)) run(book.session, true);
      else await open();
    } catch (error) { root.replaceChildren(errorState(error, () => void load())); }
  }
  await load();
}

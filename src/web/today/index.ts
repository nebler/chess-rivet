import { Chess } from "chess.js";
import type { TodayPlan } from "../../actors/bank/today.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import { wait } from "../analysis/shared/stage.ts";
import { ownerJson, type Credentials, type GameReview, type ImportProgress } from "../games/api.ts";
import { el, link } from "../games/dom.ts";
import { gameUrl } from "../games/routes.ts";
import { practiceUrl } from "../practice.ts";
import { readTimeControl, saveTimeControl, type TimeControl } from "../time-control.ts";
import { uiButton, uiLinkButton } from "../ui/button.ts";
import { errorState, loadingState } from "../ui/state.ts";
import { themeLabel } from "../vocab.ts";
import { duePosition, position, warmItem, warmup } from "./board.ts";
import { begin, day, minute, names, phase, redistribute, schedule, type Session } from "./clock.ts";
import { exampleBoard, nextTime } from "./recap.ts";
import { closed } from "./record.ts";
import { sessionBar } from "./session.ts";
import { loadBook, saveBook } from "./sync.ts";
import "./today.css";

function timePicker(current: TimeControl, change: (choice: TimeControl) => void) {
  const picker = el("div");
  picker.className = "ui-seg";
  picker.setAttribute("role", "group");
  picker.setAttribute("aria-label", "Train on your blitz or rapid games");
  for (const kind of ["blitz", "rapid"] as const) {
    const control = uiButton(kind === "blitz" ? "Blitz" : "Rapid", () => { if (kind !== current) change(kind); });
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

const short = (): Session["blocks"] => [{ phase: "queue", duration: 10 * minute }];

export async function mountToday(root: HTMLElement, credentials: Credentials) {
  const { player } = credentials;
  const book = await loadBook(credentials);
  let selection = book.session?.selection ?? readTimeControl(player);
  let plan: TodayPlan;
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
      const ctx = { credentials, root, s, plan, book, save, redraw, next: controller.next, keyboard };
      const step = s.index;
      const failed = (error: unknown) => {
        if (step === s.index) root.replaceChildren(errorState(error, redraw));
      };
      switch (phase(s)) {
        case "warm": warmup(ctx); break;
        case "queue": void duePosition(ctx).catch(failed); break;
        case "loss":
          if (!plan.lesson) { if (!s.lessonDone) redistribute(s); controller.next(); break; }
          if (s.lessonDone) {
            // Solved before this page was opened again. Only a replay that was started is still worth a stop.
            if (!s.study) { controller.next(); break; }
            const review = el("section", el("h2", "Your replay is waiting"), uiLinkButton("Resume replay", s.study, "primary"),
              uiButton("Next step", controller.next));
            review.className = "today-summary hero";
            root.replaceChildren(review);
            break;
          }
          void duePosition(ctx, plan.lesson).catch(failed);
          break;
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
        case undefined: tried = s.attempted; home(); break;
      }
    }
    redraw();
    resumed = false;
  }
  function startSession(blocks: Session["blocks"]) {
    // More training after a session that ran past midnight still belongs to that evening.
    book.session = { ...begin(blocks, closed(book) && book.since || Date.now()), attempted: [...tried], selection };
    save();
    run(book.session);
  }
  /** Today's session is over: one thing for the next game, shown on the board. More training is a choice. */
  function done() {
    const { example, games, of } = plan.habit, { last } = book;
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
    const prompt = el("div", el("small", "For your next game"), el("h2", nextTime(plan.cue, example)));
    if (board && example) {
      prompt.append(board.note, board.again, el("small", "Your game vs " + example.opponent + " · move " + example.moveNumber +
        (games > 1 ? ". The same kind of mistake cost you in " + games + " of your last " + of + " " + selection + " games." : "")));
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
  function home() {
    if (closed(book)) { done(); return; }
    if (!plan.warm.length && !plan.queue.length && !plan.lesson) { void empty(); return; }
    const blocks = schedule({ warm: !!plan.warm.length, queue: !!plan.queue.length, loss: !!plan.lesson });
    const first = warmItem(plan, 0);
    const { frame, stage } = position(first?.fen ?? plan.lesson?.fen ?? new Chess().fen());
    frame.el.inert = true;
    frame.el.setAttribute("aria-hidden", "true");
    if (first) { stage.set(first.start); void stage.play(first); }
    const total = blocks.reduce((sum, block) => sum + block.duration, 0) / minute;
    const start = uiButton("Start " + total + " minutes", () => startSession(blocks), "primary");
    // A tired day still counts. Ten minutes go straight to the player's own mistakes.
    const brief = uiButton("Only 10 minutes today", () => startSession(short()), "quiet");
    const steps = el("ol");
    steps.setAttribute("aria-label", "Today’s session");
    for (const b of blocks) {
      const extra = b.phase === "queue" ? (plan.due ? plan.due + " to see again" : "Find a better move") : b.phase === "loss" && plan.lesson ? "vs " + plan.lesson.opponent
        : b.phase === "warm" ? "What do they attack?" : "A full game";
      steps.append(el("li", el("strong", names[b.phase]), el("span", extra), el("span", b.duration / minute + " min")));
    }
    const picker = timePicker(selection, value => {
      selection = value;
      saveTimeControl(player, value);
      void load();
    });
    const top = week();
    top.className = "today-top";
    const focus = el("div", el("h2", first ? "Spot the threat" : plan.queue.length ? "Fix your mistakes" : "Train with Nemesis"),
      el("p", first ? "Then solve your own mistakes and play Nemesis." : nextTime(plan.cue, plan.habit.example)));
    focus.className = "today-focus";
    const go = el("div", start, ...(plan.queue.length ? [brief] : []));
    go.className = "today-go";
    const hero = el("section", top, focus, frame.el, steps, go);
    hero.className = "hero today-hero";
    root.replaceChildren(hero);
    // Below the session only what has changed. Numbers about getting better are on Progress.
    const { count } = plan.recent, own = plan.ownPractice, news = el("section");
    if (count) news.append(link(count + (count === 1 ? " new game" : " new games") + " checked since last time", "/games", "review-link"));
    if (own?.fixed || own?.learning) news.append(el("p", [own.fixed && own.fixed + (own.fixed === 1 ? " mistake" : " mistakes") + " fixed",
      own.learning && own.learning + " solved and coming back to check"].filter(Boolean).join(" · ")));
    const choice = el("div", "Train on your games in", picker), source = el("div", ...(news.childElementCount ? [news] : []), choice);
    source.className = "today-source";
    root.append(source);
  }
  async function load(quiet = false) {
    if (!quiet) root.replaceChildren(loadingState({ label: "Preparing today’s positions", board: true }));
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
      if (book.session && phase(book.session)) run(book.session, true);
      else home();
    } catch (error) { root.replaceChildren(errorState(error, () => void load())); }
  }
  await load();
}

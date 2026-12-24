import { showPosition } from "./DecisionView.ts";
import { resultLabel } from "../games/copy.ts";
import { vocab } from "../vocab.ts";
import { choiceOrder } from "./decision.ts";
import { starts } from "./conversion.ts";
import { conversionLesson } from "./ConversionView.ts";
import { conversionEntry, personalShelf, personalLesson, personalLead, personalRecord, lead } from "./PersonalView.ts";
import { groupSpots, placement, topic, type Spot } from "./personal.ts";
import {
  nextRecall,
  recallOutcome,
  recallProgress,
  recallQueue,
  whenDue,
  DAY,
  type RecallItem,
  type RecallKind,
  type RecallPlan,
} from "../../domain/recall.ts";
import type { Insight } from "./insight.ts";
import { transfer } from "./transfer.ts";
import { chapters } from "./chapters.ts";
import { guideView, paintMarks, actions, tools, lessonHead, setMeta, revealBoard } from "./GuideView.ts";
import { guides, type Guide } from "./guides.ts";
import { evidenceLine, goalOf, goals, laterGoal, laterStudies, tally, type Goal } from "./goals.ts";
import { comparison, contrasts } from "./compare.ts";
import { Chess } from "chess.js";
import {
  addResult,
  coachResult,
  extendsResult,
  ledgerRows,
  taughtFirst,
  unseenFirst,
  type CoachLedger,
  type CoachResult,
  type CoachStep,
} from "../../domain/coach.ts";
import { takeTurn } from "../rematch/studies.ts";
import type { Evidence } from "./scan.ts";
import { Stage } from "../analysis/shared/stage.ts";
import { errorState } from "../ui/state.ts";
import { button, el, link } from "../games/dom.ts";
import { ownerJson, type Credentials } from "../games/api.ts";
import { course, matches, topics, type Lesson } from "./course.ts";
import { history } from "./history.ts";
import { checkPracticeMove, coverage, loadChecks, settle, verifyHistory, type EngineState } from "./verify.ts";
import "./coach.css";

function action(text: string, fn: () => void, cls = "button-primary") {
  const b = button(text, fn);
  b.className = cls;
  return b;
}
function box(cls: string, ...children: (Node | string)[]) {
  const d = el("div", ...children);
  d.className = cls;
  return d;
}
function tag(text: string) {
  return box("cs-tag", text);
}
function score(r: CoachResult) {
  return !r.plan
    ? "Revisit the plan"
    : !r.move
      ? "Practice the first move"
      : r.finish === false
        ? "Practice the follow-up"
        : vocab.solved;
}
const follow: Record<string, string> = {
  "rook-lift": "Bring your queen behind the rook on the same file.",
  entry: "Stay two files away from the white king.",
  race: "Keep the king inside the pawn’s square.",
  push: "Now that h8 is blocked, look for a capture.",
  pause: "Resolve the pressure in the center.",
  tempo: "Use the rook on h4 to put pressure on g6.",
  counter: "Recapture with a pawn and attack the bishop again.",
  block: "Finish with a queen move protected by your rook.",
  clearance: "Use the open rank to win their queen.",
};

export function openCoach(mount: HTMLElement, credentials: Credentials) {
  const root = box("cs");
  mount.replaceChildren(root);
  // Every saved contact with a position: its first test, first study and latest answer.
  const visits = new Map<string, CoachLedger>();
  const leadSlot = box("cs-lead-slot");
  const goalsSlot = box("cs-tracks");
  // The goal of the lesson the lead offers. Its track comes first.
  let leadSpot: string | null = null;
  let leadGoal: Goal["id"] | null = null;
  const personal = box("cs-discovery");
  let scanned = "Finding positions in your games…";
  function openSpot(s: Spot, group: Spot[], test: boolean, recall?: { of: string; kind: RecallKind }) {
    active = true;
    const currentGroup = () =>
      groupSpots(sources, visits).find((list) => list[0]!.item.concept === s.item.concept) ?? group;
    const latest = currentGroup().find(x => x.item.id === s.item.id) ?? s;
    show(
      ...personalLesson(
        latest,
        currentGroup,
        visits,
        test,
        (next) => openSpot(next, currentGroup(), true),
        home,
        async (r) => { await save(r); },
        sync,
        (fen, played) => checkPracticeMove(credentials, fen, played),
        recall,
        rememberMate,
      ),
    );
  }
  let loaded = false;
  let failed = false;
  // A background response must not replace the control being used. Refresh
  // after focus leaves it, unless its action already opened a lesson.
  function deferRefresh(scope: HTMLElement, update: () => void) {
    const current = document.activeElement;
    if (!current || !scope.contains(current) || !current.matches("button, a, summary, input, select"))
      return false;
    current.addEventListener(
      "blur",
      () =>
        setTimeout(() => {
          if (!active && root.isConnected) update();
        }),
      { once: true },
    );
    return true;
  }
  function refreshShelf() {
    if (active) return;
    if (deferRefresh(leadSlot, refreshShelf) || deferRefresh(goalsSlot, refreshShelf) || deferRefresh(personal, refreshShelf))
      return;
    // A failed scan is said where the lesson starts, with a way to try again: the set position
    // below it is a fallback, not the lesson from the player's games.
    leadSlot.replaceChildren(
      ...(failed ? [errorState("Couldn’t check your games. This is a set position instead.", () => location.reload())] : []),
      leadView(),
    );
    goalsSlot.replaceChildren(...goalViews());
    const expanded = new Map<string, number>();
    personal.querySelectorAll<HTMLDetailsElement>("details[open]").forEach(section => {
      expanded.set(section.dataset.concept ?? "games", Number(section.dataset.shown) || 6);
    });
    personal.replaceChildren(
      loaded
        ? personalShelf(sources, visits, openSpot, checkNote(), expanded)
        : failed
          ? el("p", "Couldn’t check your games. Set positions still work.")
          : el("small", scanned),
    );
  }
  /** Set positions answered at least once, and their first and latest answers. */
  const records = {
    has: (id: string) => !!visits.get(id)?.latest,
    get: (id: string) => visits.get(id)?.latest,
    get size() {
      return course.filter((l) => visits.get(l.id)?.latest).length;
    },
  };
  const first = {
    has: (id: string) => !!visits.get(id)?.first,
    get: (id: string) => visits.get(id)?.first,
  };
  const key = "sense:coach:v1:" + credentials.player;
  const mateKey = key + ":queen-practice";
  function rememberMate(start: string, moves: number, clean: boolean) {
    const next = (starts.indexOf(start) + 1) % starts.length;
    try {
      localStorage.setItem(mateKey, JSON.stringify({ at: Date.now(), next, moves, clean }));
    } catch { /* Practice also works without device storage. */ }
  }
  function queenReview() {
    try {
      const row = JSON.parse(localStorage.getItem(mateKey) ?? "null");
      if (Number.isSafeInteger(row?.at) && Number.isSafeInteger(row.next) && starts[row.next] &&
          Number.isInteger(row.moves) && row.moves > 0 && row.moves <= 50 && typeof row.clean === "boolean")
        return { at: Number(row.at), fen: starts[row.next]!, moves: Number(row.moves), clean: Boolean(row.clean) };
    } catch { /* Ignore damaged device records. */ }
    return null;
  }
  const sync = box("cs-note", "Checking saved guides…");
  const practice = el("details"),
    archive = el("details");
  practice.className = "cs-fold cs-course";
  archive.className = "cs-fold cs-archive";
  const historyTitle = el("summary", "Your game history");
  const gamesLabel = (n: number) => n + (n === 1 ? " game" : " games");
  const evidence = box("cs-evidence", "Reading your games…");
  const url = "/api/players/" + encodeURIComponent(credentials.player) + "/coach";
  function merge(rows: unknown[]) {
    for (const raw of rows) {
      const r = coachResult(raw);
      if (r && (r.id.startsWith("spot:") || course.some((l) => l.id === r.id))) addResult(visits, r);
    }
  }
  try {
    merge(JSON.parse(localStorage.getItem(key) ?? "[]"));
  } catch {}
  let active = false;
  let sources: Evidence[] = [];
  // Scanned games before engine verdicts. `sources` is the settled view the shelf shows.
  let raw: Evidence[] = [];
  // Imported games that could not be read: the player has games, so nothing asks them to import.
  let unread = 0;
  const cachedChecks = loadChecks(credentials.player);
  let checks: Awaited<typeof cachedChecks> = new Map();
  let engine: EngineState = "checking";
  function resettle() {
    sources = settle(raw, checks, engine);
  }
  function checkNote() {
    const { total, checked, misses } = coverage(raw, checks);
    if (!total) return null;
    const head = "Engine-checked " + checked + " of " + total + " tactical positions · " + misses + (misses === 1 ? " confirmed miss" : " confirmed misses");
    return engine === "checking"
      ? head + " · checking more…"
      : engine === "unavailable"
        ? head + " · engine unavailable, unchecked ones are shown as examples"
        : checked < total
          ? head + " · more are checked on your next visit"
          : head;
  }
  function local() {
    try {
      localStorage.setItem(key, JSON.stringify(ledgerRows(visits)));
      return true;
    } catch {
      return false;
    }
  }
  // Retry only locally saved attempts that the server lacks or has partially saved.
  const localRows = ledgerRows(visits);
  async function save(r: CoachResult) {
    merge([r]);
    const cached = local();
    sync.textContent = "Saving guide…";
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { authorization: "Bearer " + credentials.token, "content-type": "application/json" },
        body: JSON.stringify(r),
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw Error();
      merge(await response.json());
      local();
      sync.textContent = "Saved to your coach";
      return true;
    } catch {
      sync.textContent = cached ? "Saved on this device only." : "Results are available until you reload.";
      return false;
    }
  }
  const scheduleByPosition = new Map<string, number>();
  void ownerJson<Record<string, number | null>>(credentials, "practice/schedule")
    .then(schedule => {
      for (const [key, due] of Object.entries(schedule)) scheduleByPosition.set(key, due ?? Infinity);
      if (scheduleByPosition.size) refreshProgress();
    })
    .catch(() => { /* Keep guide recall available while the practice bank is offline. */ });
  void ownerJson<unknown[]>(credentials, "coach")
    .then(async (rows) => {
      merge(rows);
      local();
      sync.textContent = "Progress saved per guide";
      if (!active) refreshProgress();
      const remote = new Map(rows.map(coachResult).filter((r): r is CoachResult => !!r)
        .map((r) => [r.id + ":" + r.at, r]));
      for (const r of localRows) {
        const saved = remote.get(r.id + ":" + r.at);
        if (saved && (!extendsResult(saved, r) || extendsResult(r, saved))) continue;
        if (!(await save(r))) break;
      }
    })
    .catch(() => {
      sync.textContent = "Using progress on this device.";
    });
  void history(
    credentials,
    (n) => {
      evidence.textContent = "Looked through " + n + " games…";
      scanned = "Looking for examples · " + n + " games so far";
      if (!loaded) {
        const status = leadSlot.querySelector(".cs-lead-head > p");
        if (status && leadSlot.querySelector(".is-busy")) status.textContent = scanned;
        if (personal.firstElementChild?.tagName === "SMALL") personal.firstElementChild.textContent = scanned;
      }
    },
    (firstGames) => {
      raw = firstGames;
      resettle();
      loaded = true;
      refreshShelf();
    },
  )
    .then(async ({ games, skipped }) => {
      checks = await cachedChecks;
      raw = games;
      unread = skipped;
      resettle();
      loaded = true;
      refreshShelf();
      // Verify after the shelf is on screen, a few claims at a time. Never blocks the page.
      void verifyHistory({
        credentials,
        games,
        checks,
        onUpdate: () => {
          resettle();
          const note = personal.querySelector(".cs-check-note");
          if (note) note.textContent = checkNote();
        },
      }).then((state) => {
        engine = state;
        resettle();
        refreshShelf();
      });
      const blitz = games.filter((g) => g.rated && g.timeClass === "blitz");
      const count = (r: string) => games.filter((g) => g.result === r).length;
      historyTitle.textContent = "Your game history · " + gamesLabel(games.length);
      evidence.replaceChildren(
        tag("Your game history"),
        el("h3", gamesLabel(games.length) + " looked through"),
        el("p", count("win") + " won · " + count("draw") + " drawn · " + count("loss") + " lost"),
      );
      if (skipped) evidence.append(el("p", skipped + " incomplete or unreadable records skipped."));
      if (!games.length) {
        evidence.append(link("Import games", "/games"));
        return;
      }
      for (const tc of ["blitz", "rapid"]) {
        const pool = games.filter((g) => g.rated && g.timeClass === tc);
        const chances = pool.filter((g) => g.mate);
        if (!chances.length) continue;
        evidence.append(
          box(
            "cs-stat",
            el("strong", tc === "blitz" ? "Blitz" : "Rapid"),
            el("span", gamesLabel(pool.length)),
            el(
              "b",
              chances.length
                ? chances.filter((g) => g.mate?.found).length + " / " + chances.length + " mates found"
                : "No mate in one",
            ),
          ),
        );
      }
      if (evidence.querySelector(".cs-stat"))
        evidence.append(
          el(
            "p",
            "For each rated Blitz or Rapid game, we check whether you played the first available checkmate in one.",
          ),
        );
      for (const kind of ["storm", "ending"] as const) {
        const spots = blitz.filter((g) => g[kind] !== null);
        if (!spots.length) continue;
        const list = el(
          "details",
          el("summary", kind === "storm" ? "Practice your wing pushes" : "Practice your pawn endings"),
          el(
            "p",
            kind === "storm"
              ? "Before committing the second pawn, look for a central break. Play it out against Nemesis."
              : "Try the ending again against Nemesis. Which square does the other king need?",
          ),
        );
        for (const g of spots) {
          const ply = g[kind]!;
          list.append(
            takeTurn(
              credentials,
              { gameId: g.gameId, pgnHash: g.pgnHash, ply },
              "vs " + g.opponent + " · move " + (Math.floor(ply / 2) + 1) + " · " + resultLabel[g.result],
            ),
          );
        }
        evidence.append(list);
      }
      const misses = games
        .filter((g) => g.mate && !g.mate.found)
        .sort((a, b) => Number(b.timeClass === "blitz") - Number(a.timeClass === "blitz"));
      if (misses.length) {
        const list = el(
          "details",
          el(
            "summary",
            "Try missed mates from " + misses.length + (misses.length === 1 ? " game" : " games"),
          ),
        );
        for (const g of misses) {
          const m = g.mate!;
          const label =
            "vs " +
            g.opponent +
            " · " +
            (g.timeClass || "Game") +
            " · move " +
            new Chess(m.fen).moveNumber() +
            " · " +
            resultLabel[g.result];
          list.append(
            button(label, () =>
              lesson({
                id: "extra",
                fen: m.fen,
                question: label,
                plans: [],
                topic: 1,
                mate: true,
                task: "Find checkmate in one.",
                hint: "Look for a check from " + new Chess(m.fen).move(m.solution).from + ".",
                line: [[m.solution, "The king has no legal reply."]],
                played: [m.played, "This was the game move. You had an immediate mate."],
              }),
            ),
          );
        }
        evidence.append(list);
      }
    })
    .catch(() => {
      failed = true;
      refreshShelf();
      evidence.replaceChildren(errorState("Couldn’t check your games. You can still try the guides.", () => location.reload()));
    });
  function show(...nodes: Node[]) {
    root.replaceChildren(...nodes);
    revealBoard(root);
    const h = root.querySelector("h2");
    if (h) {
      h.tabIndex = -1;
      h.focus({ preventScroll: true });
    }
  }
  // Keep the first response separate from rehearsal. Only spaced attempts update recall.
  const recallKey = key + ":contrast";
  const recall = new Map<string, { first: boolean; at: number; later?: boolean; version?: number }>();
  try {
    for (const [id, r] of JSON.parse(localStorage.getItem(recallKey) ?? "[]")) {
      if (["tempo", "clearance", "back-rank"].includes(id) && r?.version !== 2) continue;
      if (chapters.some((c) => c.id === id) && typeof r?.first === "boolean" && Number.isFinite(r.at))
        recall.set(id, r);
    }
  } catch {}
  const due = (time: number) => Date.now() - time >= 86400000;
  // A guided study walks through its set position. A later first try there is not an unseen test.
  function learn(g: Guide, back = home, review = false) {
    active = true;
    if (course.some((l) => l.id === g.id))
      void save({
        id: g.id,
        mode: "study",
        plan: false,
        move: false,
        finish: null,
        hint: false,
        revealed: true,
        seconds: 0,
        at: Date.now(),
      });
    show(
      ...guideView(
        g,
        back,
        () => lesson(course.find((l) => l.id === g.id)!),
        (correct) => {
          const previous = recall.get(g.id);
          if (previous && !due(previous.at)) return;
          recall.set(g.id, {
            first: previous?.first ?? correct,
            version: 2,
            at: Date.now(),
            ...(previous ? { later: correct } : {}),
          });
          try {
            localStorage.setItem(recallKey, JSON.stringify([...recall]));
          } catch {}
        },
        review,
      ),
    );
  }
  const titles: Record<string, string> = {
    "rook-lift": "Two ways to capture",
    push: "Two rooks and a runner",
    pause: "Pressure in the center",
    "back-rank": "A pawn near promotion",
    entry: "The king’s route",
    tempo: "A rook under pressure",
    counter: "Facing a flank attack",
    block: "The last escape",
    race: "A race to promotion",
    clearance: "Across the back rank",
  };
  const toMove = (fen: string) => (new Chess(fen).turn() === "w" ? "White" : "Black") + " to move";
  /**
   * Was this set position taught before its first test? Guided studies before this change left only
   * a local recall entry, so an entry older than the first test also counts.
   */
  function taught(id: string) {
    const l = visits.get(id);
    if (taughtFirst(l)) return true;
    const r = recall.get(id);
    return !!r && (!l?.first || (!l.first.mode && r.at < l.first.at));
  }
  // Scores keep the first test of an unseen position. Retries are practice; tests after a study are counted apart.
  function record() {
    const rows = course.map((l) => (taught(l.id) ? null : unseenFirst(visits.get(l.id)))).filter((r): r is CoachResult => !!r);
    const studied = course.filter((l) => first.has(l.id) && taught(l.id)).length;
    const mine = personalRecord(visits);
    const panel = box("cs-record");
    if (!rows.length && !mine && !studied) return panel;
    panel.append(box("cs-kicker", "First tries on new positions"));
    if (rows.length) {
      const later = rows.filter((r) => r.finish !== null);
      const metric = (title: string, group: CoachResult[], test: (r: CoachResult) => boolean) => {
        const n = group.filter(test).length;
        const m = box("cs-metric", el("b", n + " / " + group.length), el("span", title));
        m.style.setProperty("--share", String(group.length ? n / group.length : 0));
        return m;
      };
      panel.append(
        box(
          "cs-stats",
          metric("Plan", rows, (r) => r.plan),
          metric("First move", rows, (r) => r.move),
          ...(later.length ? [metric("Follow-up", later, (r) => !!r.finish)] : []),
        ),
      );
      if (later.length && later.length !== rows.length)
        panel.append(el("small", "Only positions with a second move count here."));
      const planned = rows.filter((r) => r.plan && !r.move).length;
      const finished = rows.filter((r) => r.move && r.finish === false).length;
      const lucky = rows.filter((r) => !r.plan && r.move).length;
      const tip = planned
        ? "In " +
          planned +
          " of " +
          rows.length +
          ", you chose the right plan but needed help with the move. Name the piece and its target before moving."
        : finished
          ? "First move found, the reply needed help in " +
            finished +
            " of " +
            later.length +
            ". Predict their reply before committing."
          : lucky
            ? "Move found after the plan was explained in " +
              lucky +
              " of " +
              rows.length +
              ". Recognize the setup before calculating."
            : "";
      if (tip) panel.append(el("p", tip));
    }
    const help = rows.filter((r) => r.hint).length + rows.filter((r) => r.revealed).length;
    if (mine || help || studied)
      panel.append(
        box(
          "cs-record-foot",
          ...(mine ? [mine] : []),
          ...(rows.length || studied
            ? [
                el(
                  "small",
                  [
                    ...(rows.length
                      ? [
                          rows.filter((r) => r.hint).length + " with hints",
                          rows.filter((r) => r.revealed).length + " with answers shown",
                        ]
                      : []),
                    ...(studied ? [studied + " tried after a guide, not scored"] : []),
                  ].join(" · "),
                ),
              ]
            : []),
        ),
      );
    return panel;
  }
  /** Every position that can come back: set positions as repeats, game positions grouped by idea. */
  function recallItems(): RecallItem[] {
    const spots = loaded
      ? groupSpots(sources, visits).flatMap((group) =>
          group.map((s) => ({ id: s.item.id, concept: s.item.concept, game: s.game.gameId, placement: placement(s), dueAt: scheduleByPosition.get(placement(s)) })),
        )
      : [];
    return [...course.map((l) => ({ id: l.id, concept: "set:" + l.id, placement: l.fen.split(" ").slice(0, 4).join(" ") })), ...spots];
  }
  const conceptName = (concept: string) =>
    concept.startsWith("set:") ? titles[concept.slice(4)] ?? concept : topic({ concept } as Insight);
  function ago(since: number) {
    const days = Math.floor((Date.now() - since) / DAY);
    return days <= 1 ? "yesterday or earlier" : days + " days ago";
  }
  /** The one action of the home when an idea is due to come back. */
  function recallLead(p: RecallPlan) {
    // Another tab may have completed the recall while this card was visible.
    const launch = (open: () => void) => () => {
      try {
        merge(JSON.parse(localStorage.getItem(key) ?? "[]"));
      } catch { /* Device storage may be disabled. */ }
      const current = nextRecall(recallItems(), visits, Date.now());
      if (!current || current.target !== p.target || current.since !== p.since) return home();
      open();
    };
    const fresh = p.kind === "fresh";
    const kicker = vocab.memoryCheck + " · " + (fresh ? "new position from another game" : "same position as before");
    const context = "Last practiced " + ago(p.since) + ". Your first score stays the same.";
    if (p.concept.startsWith("set:")) {
      const l = course.find((l) => l.id === p.target)!;
      return lead({
        kicker,
        title: titles[l.id]!,
        context,
        fen: l.fen,
        label: "Position " + (course.indexOf(l) + 1) + " · " + toMove(l.fen),
        primary: ["Try it again", launch(() => lesson(l, true)), "recall"],
      });
    }
    const group = groupSpots(sources, visits).find((g) => g[0]!.item.concept === p.concept) ?? [];
    const spot = group.find((s) => s.item.id === p.target)!;
    return lead({
      kicker,
      title: topic(spot.item),
      context,
      fen: spot.item.fen,
      label: "Position before move " + spot.item.fen.split(" ")[5] + " · " + toMove(spot.item.fen),
      primary: ["Try it again", launch(() => openSpot(spot, group, true, { of: p.cue, kind: p.kind })), "recall"],
    });
  }
  /** What a day later kept, and what to work on next, in plain words. */
  function recallNote() {
    const items = recallItems();
    const progress = recallProgress(items, visits);
    const queue = recallQueue(items, visits);
    const now = Date.now();
    const parts: string[] = [];
    const ideas = (n: number) => n + (n === 1 ? " idea" : " ideas");
    if (progress.first.graded)
      parts.push(
        "On your first memory check, you remembered " +
          progress.first.remembered +
          " of " +
          ideas(progress.first.graded) +
          (progress.latest.graded && (progress.latest.remembered !== progress.first.remembered || progress.latest.graded !== progress.first.graded)
            ? ", " + progress.latest.remembered + " of " + progress.latest.graded + " most recently"
            : ""),
      );
    if (progress.fresh) parts.push(ideas(progress.fresh) + " tried on a new position from another game");
    if (progress.unfinished) parts.push(progress.unfinished + " unfinished, not graded");
    if (progress.shown) parts.push(progress.shown + " shown before answering, not graded");
    const slipped = progress.concepts.find((c) => recallOutcome(c.latest) === "missed");
    const upcoming = nextRecall(items, visits, now) ?? [...queue].sort((a,b) => a.dueAt - b.dueAt)[0];
    const slippedPlan = queue.find((q) => q.concept === slipped?.concept);
    const focus = slipped && slippedPlan
      ? "Next focus · " + conceptName(slipped.concept) + ". Try it again " + whenDue(slippedPlan.dueAt, now) + "."
      : upcoming
        ? "Next memory check · " + conceptName(upcoming.concept) + " " + whenDue(upcoming.dueAt, now) +
          (upcoming.kind === "fresh" ? ", on a position from another game" : ", the same position")
        : null;
    if (!parts.length && !focus) return null;
    const note = box("cs-recall-note", ...(parts.length ? [el("span", parts.join(" · "))] : []), ...(focus ? [el("strong", focus)] : []));
    note.title =
      "An idea comes back at least a day after you last touched it. Remembering it moves the next check further away. Your first score and practice results stay the same.";
    return note;
  }
  function courseLead(l: Lesson, kicker: string, verb: string) {
    const at = course.indexOf(l) + 1;
    return lead({
      kicker,
      title: titles[l.id]!,
      context: l.question,
      fen: l.fen,
      label: "Position " + at + " · " + toMove(l.fen),
      primary: [verb + " position " + at, () => lesson(l), "lesson"],
    });
  }
  // One lead and one action: a new idea from their games, else the next set position.
  function leadView() {
    const next = bySkill.find((l) => !records.has(l.id));
    const focus = bySkill.find((l) => records.has(l.id) && score(records.get(l.id)!) !== vocab.solved);
    const track = (l: Lesson) => tracks.find((t) => t.topics.includes(l.topic))!.name;
    let view: HTMLElement | null = null;
    if (!loaded && !failed)
      view = lead({
        kicker: "From your games",
        title: "Finding tonight’s position",
        context: scanned,
        busy: true,
        ...(next ? { secondary: ["Practice a set position instead", () => lesson(next), "lesson"] } : {}),
      });
    // A due recall comes first: retrieving an idea a day later is what makes it stick.
    const due = nextRecall(recallItems(), visits, Date.now());
    const topGroup = loaded ? groupSpots(sources, visits)[0] : undefined;
    const goalOfLesson = (l: Lesson) => goals.find((g) => g.topic === l.topic)?.id ?? null;
    leadGoal = null;
    leadSpot = due?.target ?? null;
    if (due) {
      view = recallLead(due);
      leadGoal = due.concept.startsWith("set:")
        ? goalOfLesson(course.find((l) => l.id === due.target)!)
        : (goalOf(due.concept)?.id ?? null);
    }
    if (!view && loaded) {
      view = personalLead(sources, visits, openSpot, true);
      if (view && topGroup) {
        leadSpot = topGroup[0]!.item.id;
        leadGoal = goalOf(topGroup[0]!.item.concept)?.id ?? null;
      }
    }
    if (!view && next) leadGoal = goalOfLesson(next);
    if (!view && next)
      view = courseLead(
        next,
        track(next) + " · " + records.size + " of " + course.length + " played",
        records.size ? "Continue with" : "Start",
      );
    if (!view && focus) leadGoal = goalOfLesson(focus);
    if (!view && focus) view = courseLead(focus, track(focus) + " · " + score(first.get(focus.id)!), "Retry");
    if (!view && loaded) {
      view = personalLead(sources, visits, openSpot, false);
      if (view && topGroup) {
        leadSpot = topGroup[0]!.item.id;
        leadGoal = goalOf(topGroup[0]!.item.concept)?.id ?? null;
      }
    }
    if (!view) {
      const later = (id: string) => laterStudies.has(id) || goals.some(g => g.id === laterGoal && g.studies.includes(id));
      const c = chapters.find((c) => !recall.has(c.id) && !later(c.id)) ?? chapters.find((c) => !recall.has(c.id)) ?? chapters[0]!;
      const l = course.find((l) => l.id === c.id)!;
      view = lead({
        kicker: vocab.guide + " · " + c.concept,
        title: c.name,
        context: "You’ve tried every set position. Compare two plans in a guide.",
        fen: l.fen,
        label: c.name + " · " + toMove(l.fen),
        primary: ["Open the guide", () => learn(guides.find((g) => g.id === c.id)!), "study"],
      });
    }
    if (loaded && !sources.length && !unread && !view.querySelector(".is-busy")) {
      const invite = link("Import games to practice your own positions", "/games");
      invite.className = "quiet";
      view.querySelector(".cs-lead-actions")!.append(invite);
    }
    view.append(record());
    const remembered = recallNote();
    if (remembered) view.querySelector(".cs-record")!.append(remembered);
    if (focus && view.querySelector('[data-act="lesson"]')?.textContent?.startsWith("Retry") !== true) {
      const retry = action("Retry · " + titles[focus.id], () => lesson(focus), "control quiet cs-retry");
      view.querySelector(".cs-record")!.append(retry);
    }
    return view;
  }
  /** Set positions in the order of the goals: pieces and mates before pawn breaks. */
  const bySkill = goals.flatMap((g) => course.filter((l) => l.topic === g.topic));
  const tracks = goals.map((g) => ({ goal: g.id, name: g.name, note: g.note, topics: [g.topic], studies: g.studies }));
  let laterOpen = false;
  /** Goal tracks, the lead's goal first, then by what the games prove. */
  function goalViews() {
    const groups = loaded ? groupSpots(sources, visits) : [];
    const spotsOf = (t: (typeof tracks)[number]) =>
      groups.filter((list) => goalOf(list[0]!.item.concept)?.id === t.goal);
    const ranked = tracks.map((t, i) => ({ t, i, groups: spotsOf(t), n: tally(spotsOf(t).flat()) }));
    ranked.sort(
      (a, b) =>
        Number(b.t.goal === leadGoal) - Number(a.t.goal === leadGoal) ||
        b.n.confirmed - a.n.confirmed ||
        b.n.missed - a.n.missed ||
        b.n.total - a.n.total ||
        a.i - b.i,
    );
    const views = ranked.map(({ t, groups }) => ({ id: t.goal, view: trackView(t, groups) }));
    // Advanced guides stay one tap away, but out of the way of the ones that win games now.
    const later = el("details", el("summary", "More guides · for later"),
      ...views.filter(({ id }) => id === laterGoal).map(({ view }) => view),
      box("cs-shelf", ...[...laterStudies].map(id => studyLink(chapters.find(c => c.id === id)!))));
    later.className = "cs-later";
    later.open = laterOpen;
    later.addEventListener("toggle", () => { laterOpen = later.open; });
    return [...views.filter(({ id }) => id !== laterGoal).map(({ view }) => view), later];
  }
  function studyLink(c: (typeof chapters)[number]) {
    const g = guides.find((g) => g.id === c.id)!;
    const icon = el("img");
    icon.alt = "";
    icon.src = "/drills/pieces/" + c.piece + ".svg";
    const go = action("", () => learn(g), "cs-book");
    go.dataset.guide = g.id;
    const copy = el("div", el("strong", c.name));
    const r = recall.get(c.id);
    copy.append(
      el(
        "small",
        r
          ? (r.later === undefined ? "First choice" : vocab.memoryCheck) +
              " · " +
              ((r.later ?? r.first) ? "Correct" : "Revisit why")
          : vocab.guide + " · " + c.concept,
      ),
    );
    go.append(icon, copy);
    return go;
  }
  function trackView(t: (typeof tracks)[number], groups: Spot[][]) {
    const lessons = course.filter((l) => t.topics.includes(l.topic));
    const target =
      lessons.find((l) => !records.has(l.id)) ??
      lessons.find((l) => records.has(l.id) && score(records.get(l.id)!) !== vocab.solved) ??
      lessons[0]!;
    const preview = new Stage(new Chess(target.fen).turn() === "b" ? "black" : "white", { coords: false });
    preview.set(target.fen);
    preview.el.setAttribute("aria-hidden", "true");
    const played = lessons.filter((l) => first.has(l.id));
    const scored = played.filter((l) => !taught(l.id));
    const clean = scored.filter((l) => score(first.get(l.id)!) === vocab.solved).length;
    const open = button("", () => lesson(target));
    open.className = "cs-track-open";
    open.dataset.track = t.name;
    open.append(
      preview.el,
      box(
        "cs-track-copy",
        box("cs-kicker", t.name),
        el("h3", t.note),
        el("span", (records.has(target.id) ? "Retry · " : "Next · ") + titles[target.id] + " ›"),
      ),
    );
    const pips = box("cs-pips", el("span", "Set positions"));
    pips.setAttribute("role", "group");
    pips.setAttribute("aria-label", t.name + " positions");
    for (const l of lessons) {
      const r = first.get(l.id);
      // A first try after a guided study is shown, but not as a score.
      const studied = !!r && taught(l.id);
      const pip = button(
        (!r ? "" : studied ? "○ " : score(r) === vocab.solved ? "✓ " : "◐ ") + (course.indexOf(l) + 1),
        () => lesson(l),
      );
      pip.className =
        "cs-pip " + (!r ? "is-new" : studied ? "is-studied" : score(r) === vocab.solved ? "is-clean" : "is-helped");
      pip.setAttribute(
        "aria-label",
        titles[l.id] + " · " + (r ? (studied ? "After a guide · " : "") + score(r) : "Not played"),
      );
      pip.title = titles[l.id]!;
      pips.append(pip);
    }
    pips.append(
      el(
        "small",
        played.length && !scored.length ? "○ Practiced after a guide" : played.length
          ? clean +
              " of " +
              scored.length +
              " without help · ✓ without help · ◐ with help" +
              (scored.length < played.length ? " · ○ after a guide" : "")
          : "",
      ),
    );
    const shelf = box("cs-shelf");
    shelf.append(...t.studies.filter(id => !laterStudies.has(id)).map(id => studyLink(chapters.find(c => c.id === id)!)));
    // Positions from the player's games for this goal: what they prove, and one tap to the best one.
    // Only unseen positions: an answered one comes back as a delayed recall, never early from here.
    let games: HTMLElement;
    const unseen = groups.flatMap(list => list.filter(s => !visits.has(s.item.id)).map(s => [s, list] as const));
    const pick = unseen.find(([s]) => s.item.id !== leadSpot);
    const line = evidenceLine(tally(groups.flat()));
    if (pick) {
      games = button("", () => openSpot(pick[0], pick[1], true));
      games.className = "cs-goal-games";
      games.dataset.act = "goal-games";
      games.append(el("span", "From your games"), el("strong", line + " · Test yourself ›"));
    } else {
      games = el(
        "small",
        groups.length
          ? "From your games · " + line + (unseen.length ? " · featured above" : " · all answered, memory checks come later")
          : loaded
            ? "No positions for this goal in your games yet"
            : failed
              ? "Couldn’t check your games"
              : "Checking your games…",
      );
      games.className = "cs-goal-games is-empty";
    }
    if (t.goal === "finish") {
      const last = queenReview();
      if (last) {
        const ready = Date.now() - last.at >= 86_400_000;
        const note = el("small", "Last mate on this device · " + last.moves + (last.moves === 1 ? " move" : " moves") +
          (last.clean ? " without help" : " with help") + (ready ? "" : " · New position after 24 hours"));
        shelf.prepend(note);
        if (ready) shelf.prepend(action("Try a new queen ending", () => {
          active = true;
          show(...conversionLesson({ back: home, at: 5, practiceStart: last.fen, onMate: rememberMate }));
        }, "control cs-queen-recall"));
      }
      shelf.prepend(conversionEntry(() => {
        active = true;
        show(...conversionLesson({ back: home, onMate: rememberMate }));
      }));
    }
    // Until one is played the numbers say nothing "Next" does not.
    const article = el("article", open, games, ...(played.length ? [pips] : []), shelf);
    article.className = "cs-theme-track cs-goal";
    article.dataset.goal = t.goal;
    return article;
  }
  function refreshProgress() {
    if (active || deferRefresh(root, refreshProgress)) return;
    const y = window.scrollY;
    renderHome(true);
    window.scrollTo(0, y);
  }
  function home() {
    const url = new URL(location.href);
    if (url.searchParams.get("guide") === "conversion") {
      url.searchParams.delete("guide");
      window.history.replaceState(window.history.state, "", url);
    }
    renderHome(false);
  }
  function renderHome(background: boolean) {
    active = false;
    const lessons = box(
      "cs-lessons",
      box(
        "cs-ledger",
        el("h2", "What to work on"),
      ),
    );
    const revisit = [...recall].filter(([, r]) => due(r.at)).sort((a, b) => a[1].at - b[1].at)[0];
    // One main action: when a delayed recall leads the home, the study review is secondary.
    const recallLeads = !!nextRecall(recallItems(), visits, Date.now());
    if (revisit) {
      const review = action(
        "Try an earlier guide again",
        () => learn(guides.find((g) => g.id === revisit[0])!, home, true),
        recallLeads ? "control cs-due" : "button-primary cs-due",
      );
      review.dataset.review = revisit[0];
      lessons.append(review);
    }
    if (recall.size)
      lessons.append(
        el(
          "small",
          "Changed positions · " +
            [...recall.values()].filter((r) => r.first).length +
            " of " +
            recall.size +
            " first choices correct. Try again after 24 hours on this device. Earlier retries are practice.",
        ),
      );
    const misses = chapters.filter((c) => {
      const record = recall.get(c.id);
      return record && !(record.later ?? record.first);
    });
    if (misses.length) {
      const recap = el("details");
      recap.className = "cs-recap";
      recap.append(
        el(
          "summary",
          "Before your next game · " +
            misses.length +
            (misses.length === 1 ? " idea" : " ideas") +
            " to revisit",
        ),
      );
      for (const c of misses) {
        recap.append(
          el("strong", c.name),
          el("p", transfer[c.id]!.habit),
          action("Open guide", () => learn(guides.find((g) => g.id === c.id)!), "control"),
        );
      }
      lessons.append(recap);
    }
    lessons.append(goalsSlot);
    const list = box("cs-list");
    topics.forEach(([title, rule], i) => {
      const row = box("cs-topic", el("h3", title), el("p", rule));
      for (const l of course) {
        if (l.topic !== i) continue;
        const r = first.get(l.id);
        const b = button("", () => lesson(l));
        b.dataset.lesson = l.id;
        b.append(
          el("strong", titles[l.id]!),
          el("span", r ? (taught(l.id) ? "After a guide · " : "") + score(r) : "Play →"),
        );
        row.append(b);
        const latest = records.get(l.id);
        if (r && latest && latest.at > r.at) row.append(el("small", "Latest practice · " + score(latest)));
      }
      list.append(row);
    });
    refreshShelf();
    practice.replaceChildren(
      el("summary", "All set positions · " + records.size + " of " + course.length + " complete"),
      list,
    );
    archive.replaceChildren(historyTitle, evidence);
    const more = box(
      "cs-more",
      box("cs-ledger", el("h2", "Everything else")),
      personal,
      practice,
      archive,
      sync,
    );
    if (background) root.replaceChildren(leadSlot, lessons, more);
    else show(leadSlot, lessons, more);
  }
  function lesson(l: Lesson, recalled = false) {
    active = true;
    const index = course.indexOf(l),
      extra = index < 0,
      initial = new Chess(l.fen);
    const side = initial.turn() === "w" ? "White" : "Black";
    const board = new Stage(side === "White" ? "white" : "black", { coords: true });
    const panel = box("cs-panel");
    panel.setAttribute("aria-live", "polite");
    const practice = first.has(l.id);
    // A delayed recall of an answered set position. It is never a first test or practice.
    const recallMode = recalled && practice;
    // Decided at the start: a guided study opened mid-lesson does not change this attempt.
    const startedAt = Date.now();
    const seen = !practice && taught(l.id);
    const meta = box("cs-meta");
    const intro = lessonHead(
      button("‹ Guides", home),
      el(
        "strong",
        extra
          ? "From your games"
          : (recallMode ? vocab.memoryCheck + " · " : practice ? "Practice · " : seen ? "Studied · " : "Position ") +
            (index + 1) +
            " / " +
            course.length,
      ),
      meta,
      "cs-top",
    );
    const original = () => sources.find((g) => g.gameId === "chesscom:live/" + l.game);
    const area = box("cs-play cs-lesson", box("cs-position", board.el), panel);
    show(intro, area);
    let planned = false,
      move = true,
      finish: boolean | null = null,
      hint = false,
      revealed = false;
    let started = performance.now(),
      seconds = 0;
    // The plan, the first move and the follow-up, each with its own first response and help.
    const steps: CoachStep[] = [];
    function stepAt(i: number, kind: CoachStep["kind"]) {
      return (steps[i] ??= { side: "own", kind, first: "none", hint: false, revealed: false, tries: 0 });
    }
    const moveStep = (n: number) => (n ? 2 : 1);
    let line = l.line.slice();
    function draw(b: Chess, label: string) {
      showPosition(board, b);
      revealBoard(board.el);
      board.el.setAttribute(
        "aria-label",
        label + " · " + (b.turn() === "w" ? "White" : "Black") + " to move",
      );
      setMeta(meta, label);
    }
    draw(
      initial,
      side +
        " to move · " +
        (l.game ? "Move " + initial.moveNumber() : vocab.guide) +
        (original() ? " vs " + original()!.opponent : ""),
    );
    function render(...children: Node[]) {
      panel.replaceChildren(...children);
      const h = panel.querySelector("h2");
      if (h) {
        h.tabIndex = -1;
        h.focus({ preventScroll: true });
      }
    }
    let recallAt = 0;
    function checkpoint() {
      if (!recallMode) return;
      recallAt ||= Date.now();
      void save({
        id: l.id, of: l.id, mode: "recall", startedAt, at: recallAt, pending: true,
        plan: planned, move: !!steps[1] && move, finish, hint, revealed, seconds: 0,
        steps: steps.filter((s) => s && (s.tries || s.revealed)).map((s) => ({...s})),
      });
    }
    function plan() {
      const choices = box("cs-choices");
      for (const n of choiceOrder(l.plans.length))
        choices.append(
          button(l.plans[n]![0], () => {
            // Feedback reveals the plan. If the learner leaves before finishing,
            // a new attempt must not be presented as an unseen test.
            // A recall left here has still met the position today, so it is not offered again at once.
            if (!extra && !recallMode && !practice && !seen) void save({
              id: l.id, mode: "study", plan: false, move: false, finish: null, hint: false,
              revealed: true, seconds: 0, at: Math.max(Date.now(), startedAt + 1),
            });
            planned = n === 0;
            Object.assign(stepAt(0, "choice"), { first: planned ? "right" : "wrong", tries: 1 });
            checkpoint();
            render(
              tag(planned ? "Plan found" : "Better plan"),
              el("h2", l.plans[0]![0]),
              // The reason is about the plan they chose, not the one in the heading.
              planned
                ? el("p", "Try the idea on the board. Then see what changes after their reply.")
                : el("p", el("strong", "You chose “" + l.plans[n]![0] + "”. "), l.plans[n]![1]),
              actions(action("Play the plan", () => tryMove(0))),
            );
          }),
        );
      render(tag("Choose a plan"), el("h2", l.question), choices);
    }
    function position(n: number) {
      const b = new Chess(l.fen);
      for (const [san] of line.slice(0, n)) b.move(san);
      return b;
    }
    function tryMove(n: number) {
      const b = position(n),
        target = line[n]![0],
        answer = new Chess(b.fen()).move(target);
      draw(b, side + " to move · " + (n ? "Follow-up" : "Your turn"));
      const note = el("p", "Tap a piece and its destination, or drag.");
      const helped = () => {
        if (n) finish = false;
        else move = false;
      };
      let level = 0;
      function showClue() {
        board.playable(input);
        board.clear();
        if (level === 1) {
          board.ring(answer.from, "good");
          note.textContent = n
            ? line[0] === l.line[0]
              ? follow[l.id]!
              : "Start with the highlighted piece."
            : l.task;
          note.textContent += " Start on " + answer.from + ".";
          clue.textContent = "Show path";
        } else {
          paintMarks(board, b, [answer.from + answer.to]);
          note.textContent =
            (n ? "Follow the marked path. " : l.hint + " ") + answer.from + " → " + answer.to;
          clue.textContent = "Hide hint";
        }
      }
      const clue = button("Hint", () => {
        hint = true;
        const s = stepAt(moveStep(n), "move");
        if (!s.tries) s.hint = true;
        helped();
        level = (level + 1) % 3;
        if (level) showClue();
        else {
          board.playable(input);
          board.clear();
          note.textContent = "Tap a piece and its destination, or drag.";
          clue.textContent = "Hint";
        }
      });
      const reveal = button("Show answer", () => {
        revealed = true;
        stepAt(moveStep(n), "move").revealed = true;
        helped();
        accept(false);
      });
      render(
        tag(extra ? l.question : n ? "Continue the line" : "Play your move"),
        el("h2", extra ? l.task : n ? "What changed after their reply?" : "What would you play?"),
        note,
        actions(clue, reveal),
      );
      if (n && finish === null) finish = true;
      started = performance.now();
      function accept(found: boolean) {
        checkpoint();
        seconds += Math.round((performance.now() - started) / 1000);
        review(n, found ? "You found it" : "Answer shown", false);
      }
      function enableBoard() {
        board.playable(input);
        if (panel.querySelector("h2:focus-visible")) {
          board.el.querySelector<HTMLButtonElement>('.an-key[tabindex="0"]')?.focus({ preventScroll: true });
        }
      }
      function resume() {
        draw(b, side + " to move · " + (n ? "Follow-up" : "Your turn"));
        render(tag("Try again"), el("h2", "What would you change?"), note, actions(clue, reveal));
        enableBoard();
        if (level) showClue();
      }
      const input: NonNullable<Parameters<Stage["playable"]>[0]> = {
        color: b.turn(),
        onMove: (m) => {
          const test = new Chess(b.fen()),
            made = test.move(m);
          const san = made.san;
          const s = stepAt(moveStep(n), "move");
          const respond = (right: boolean) => {
            if (!s.tries) s.first = right ? "right" : "wrong";
            s.tries++;
          };
          if (!n && l.alternatives?.[san]) {
            line = l.alternatives[san]!.slice();
            respond(true);
            accept(true);
            return;
          }
          if (n && line[0]![0] === l.line[0]![0] && l.finishes?.[san]) {
            line[n] = [san, l.finishes[san]!];
            respond(true);
            accept(true);
            return;
          }
          if (n && l.id === "race" && ["Ke5", "Ke6", "Ke7"].includes(san)) {
            // Every legal e-file entry here reaches d6 or d7 in time.
            line[n] = [san, "You stay inside the square. Keep closing in on b8."];
            if (san === "Ke5") line[4] = ["Kd6", "Two steps left to b8."];
            respond(true);
            accept(true);
            return;
          }
          if (n ? san === target : matches(l, san)) {
            if (l.mate && san !== target) line[0] = [san, "Checkmate. There’s no legal reply."];
            respond(true);
            accept(true);
            return;
          }
          const recorded = !n ? l.replies?.[san] : undefined;
          const replies = test.moves({ verbose: true });
          const escape = test.inCheck() ? replies.find((r) => r.piece === "k") : undefined;
          const take = replies.find((r) => r.to === made.to && r.captured);
          const reply = recorded ? replies.find((r) => r.san === recorded[0]) : (escape ?? take);
          const reason =
            recorded?.[1] ??
            (l.id === "race"
              ? "You are outside the pawn’s square. Count the moves from your king to b8, including the capture after promotion."
              : undefined) ??
            (!n && l.played?.[0] === san
              ? l.played[1]
              : escape
                ? "The king can escape to " + escape.to + ". Check which squares your move stopped covering."
                : take
                  ? "They can take the piece on " + take.to + ". Check whether the exchange helps your plan."
                  : l.mate
                    ? test.inCheck()
                      ? "They can answer the check. Can you close every escape?"
                      : "This gives no check. Look for a move that ends the game now."
                    : "This move isn’t in the guide. Compare it with the plan you’re practicing.");
          // A legal move outside the study line is not judged, so it is not a response.
          if (recorded || escape || take || l.mate || l.id === "race" || l.id === "entry") { respond(false); checkpoint(); }
          draw(test, "Your try · " + san);
          board.arrow(made.from, made.to, "played");
          if (reply) board.arrow(reply.from, reply.to, "threat");
          const close = () => {
            helped();
            resume();
          };
          const controls = actions(action("Try again", close));
          if (!recorded && !escape && !take && !l.mate && l.id !== "race" && l.id !== "entry") {
            // A legal alternative that has not been evaluated isn't evidence of a mistake.
            controls.replaceChildren(action("Back to the position", resume));
          }
          if (reply)
            controls.prepend(
              button("See " + reply.san, () => {
                test.move(reply.san);
                draw(test, "Possible reply · " + reply.san);
                board.arrow(reply.from, reply.to, "threat");
                render(
                  tag("Possible reply"),
                  el("h2", reply.san),
                  el("p", reason),
                  actions(action("Try again", close)),
                );
              }),
            );
          render(tag("Your try"), el("h2", san), el("p", reason), controls);
        },
      };
      enableBoard();
    }
    function review(n: number, status: string, completed: boolean) {
      const b = position(n),
        m = b.move(line[n]![0]);
      draw(b, (n % 2 ? "Their reply" : "Your move") + " · " + m.san);
      paintMarks(board, b, [(n % 2 ? "!" : "") + m.from + m.to]);
      const mark = line[n] === l.line[n] ? l.marks?.[n] : undefined;
      if (mark && !(n === 1 && follow[l.id] && !completed)) {
        board.ring(mark[1], "good");
        if (mark[0] !== mark[1]) board.arrow(mark[0], mark[1], "good", { thin: true });
      }
      if (m.san === "dxe5" && (l.id === "pause" || l.id === "counter")) {
        const paths = b
          .moves({ verbose: true })
          .filter((t) => t.to === "e5" && t.captured)
          .map((t) => (l.id === "pause" ? "!" : "") + t.from + t.to);
        paintMarks(board, b, paths);
        if (b.get("f3")?.type === "n") board.knightArrow("f3", "e5", l.id === "pause" ? "good" : "threat");
      }
      const last = n === line.length - 1;
      const next = last
        ? action("What to remember", () => done(completed))
        : n === 1 && follow[l.id] && !completed
          ? action("Play the follow-up", () => tryMove(2))
          : action(n % 2 === 0 ? "See a reply" : "Next move", () => review(n + 1, "Example line", completed));
      const controls = actions(next);
      if (n && completed) controls.prepend(button("Back", () => review(n - 1, "Example line", true)));
      render(
        tag(status),
        el("h2", m.san + (b.isCheckmate() ? " · Checkmate" : "")),
        el(
          "p",
          line[n]![1] +
            (m.san === "dxe5"
              ? " The knight on c6 and pawn on f6 can both take. White’s knight on f3 guards e5."
              : ""),
        ),
        controls,
      );
      const g = guides.find((g) => g.id === (l.id === "counter" ? "pause" : l.id));
      if (g && (last || m.san === "dxe5")) {
        const open = action(
          "Explore · " + g.title,
          () =>
            learn(g, () => {
              show(intro, area);
              review(n, status, completed);
            }),
          "control cs-learn",
        );
        panel.append(open);
      }
    }
    function done(completed: boolean) {
      // A step with its answer shown before any response keeps first: "none".
      const saved = steps.filter((x): x is CoachStep => !!x && (x.tries > 0 || x.revealed));
      const study = visits.get(l.id)?.study;
      const seenAtStart = !practice && (seen || (!!study && study.at <= startedAt));
      const result: CoachResult = {
        id: l.id,
        mode: recallMode ? "recall" : practice ? "practice" : "test",
        ...(recallMode ? { of: l.id } : {}),
        startedAt,
        ...(seenAtStart ? { seen: true } : {}),
        steps: saved,
        plan: planned,
        move,
        finish,
        hint,
        revealed,
        seconds: Math.min(seconds, 86400),
        at: recallAt || Date.now(),
      };
      if (!extra && !completed) void save(result);
      const next = bySkill.find((item) => !records.has(item.id));
      const text = el("p", extra ? "Check every escape square before chasing material." : l.plans[0]![1]);
      const summary = extra
        ? tag("Extra practice")
        : recallMode
          ? tag(
              vocab.memoryCheck + " · " +
                { unfinished: "follow-up unfinished", remembered: "remembered", missed: "needed help", shown: "answer shown, not graded" }[
                  recallOutcome(result)
                ],
            )
          : tag((practice ? "Practice · " : seenAtStart ? "First try after a guide · " : "First attempt · ") + score(result));
      const controls = actions(
        button("Try again", () => lesson(l)),
        action(!extra && next ? "Next position" : "Back to Guides", () =>
          !extra && next ? lesson(next) : home(),
        ),
      );
      const replay = button("Replay the line", () => review(0, "Example line", true));
      const options = tools(contrasts[l.id] ? "Compare plans, replay and more" : "Replay and more", replay);
      const list = options.lastElementChild!;
      const title = chapters.find((c) => c.id === l.id)?.name ?? topics[l.topic]![0];
      const takeaway =
        !extra && l.played ? el("p", "In the game · " + l.played[0] + " · " + l.played[1]) : text;
      render(summary, el("h2", title), takeaway, controls);
      if (takeaway !== text) panel.append(text);
      if (l.topic === 0)
        panel.append(
          box(
            "cs-rule",
            el("strong", "Before the next pawn push"),
            el("p", "1. Can they hit my center or a loose piece?"),
            el("p", "2. Does my push force a reply?"),
            el("p", "3. Could a rook use the file instead?"),
          ),
        );
      panel.append(options);
      if (contrasts[l.id]) {
        list.prepend(
          button("Compare plans", () =>
            comparison(l, board, meta, panel, () => {
              draw(position(line.length), "Guide · final position");
              done(true);
            }),
          ),
        );
      } else if (l.played) {
        const game = button("Game move", () => {
          const b = new Chess(l.fen),
            m = b.move(l.played![0]);
          draw(b, "In the game · " + m.san);
          board.arrow(m.from, m.to, "played");
          text.textContent = l.played![1];
          game.replaceWith(
            button("Final position", () => {
              draw(position(line.length), "Guide · final position");
              done(true);
            }),
          );
        });
        list.prepend(game);
      }
      const source = original();
      if (source && l.id !== "counter") {
        const ply = (initial.moveNumber() - 1) * 2 + (initial.turn() === "b" ? 1 : 0);
        list.append(
          takeTurn(
            credentials,
            { gameId: source.gameId, pgnHash: source.pgnHash, ply },
            "Play it out against Nemesis",
          ),
        );
      }
      if (l.game && source)
        list.append(link("Original game ↗", "https://www.chess.com/game/live/" + l.game));
      if (!extra) panel.append(sync);
    }
    if (extra) tryMove(0);
    else plan();
  }
  if (new URLSearchParams(location.search).get("guide") === "conversion") {
    active = true;
    show(...conversionLesson({ back: home, onMate: rememberMate }));
  } else home();
}

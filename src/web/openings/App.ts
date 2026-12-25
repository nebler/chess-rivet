import type { OpeningsReply, OpeningReport } from "../../domain/opening.ts";
import type { ReviewIndex } from "../../server/analysis/review-types.ts";
import { ownerJson, type Credentials } from "../games/api.ts";
import { resultLabel } from "../games/copy.ts";
import { button, el, link, resultMark } from "../games/dom.ts";
import { gameUrl } from "../games/routes.ts";
import { learnUrl } from "../puzzles/line-lesson.ts";
import { readTimeControl, saveTimeControl } from "../time-control.ts";
import { TIME_CONTROLS } from "../today/record.ts";
import { uiLinkButton } from "../ui/button.ts";
import { errorState, loadingState } from "../ui/state.ts";
import { openingBoard } from "./focus.ts";
import { linesAgain } from "./lines.ts";
import { openingLibrary, plainClick } from "./library.ts";
import { saveWorked, workedOn } from "./memory.ts";
import { openingRows, score, verdict } from "./rows.ts";
import { familyUrl, nemesisUrl, openingUrl, side, worthFixing, type Opening } from "./words.ts";
import "./openings.css";

const POLL_MS = 4000;
/** Games shown at once. */
const ROWS = 12;
const date = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", timeZone: "UTC" });

/** The one to work on: the worst weak one that is not settled yet, else the one that loses the most games later. */
export function pickFocus(player: string, openings: readonly Opening[]) {
  const weak = openings.filter(o => o.verdict === "weak");
  return weak.find(o => workedOn(player, o)?.due) ?? weak.find(o => !workedOn(player, o)?.known) ?? weak[0]
    // A move to fix is something to do now. Bad luck is only something to know.
    ?? openings.find(o => worthFixing(o.leak) && o.verdict !== "few" && !workedOn(player, o)?.known) ?? openings.find(o => o.verdict === "unlucky") ?? null;
}

/** Which openings are you weak in, and what to do about the worst one. */
export async function openOpenings(mount: HTMLElement, credentials: Credentials) {
  const { player } = credentials;
  const selection = el("select", ...TIME_CONTROLS.map(type => new Option(type[0]!.toUpperCase() + type.slice(1), type)));
  selection.className = "control";
  selection.setAttribute("aria-label", "Games");
  selection.value = readTimeControl(player);
  const filter = el("div", selection);
  filter.className = "op-filter";
  /** The way down to every opening. On a phone the line above the board has no room for it, so it comes after the board. */
  function findLink() {
    const node = link("Choose an opening", openingUrl() + "#all", "review-link op-find");
    node.addEventListener("click", event => { if (plainClick(event)) { event.preventDefault(); toLibrary(); } });
    return node;
  }
  const find = findLink();
  filter.prepend(find);
  const page = el("div"), own = el("div");
  page.className = "op-page";
  own.className = "op-own";
  document.querySelector(".page-heading")!.append(filter);
  mount.replaceChildren(page);
  page.append(own);
  /** Lines learned here come back. They wait at the top of the list, not on the page of one opening. */
  const again = linesAgain(credentials);

  let report: OpeningReport | undefined, turn = 0, way = 0, seen = new Set<string>();
  let index: Promise<ReviewIndex | null> | undefined;
  const games = () => index ??= ownerJson<ReviewIndex>(credentials, "analysis/review/games").catch(() => null);
  games.again = () => { index = undefined; };
  /** One opening of the book has the page for itself. */
  const alone = () => /[?&](family|moves)=/.test(location.search);
  const chosen = () => new URLSearchParams(location.search).get("opening");
  const library = openingLibrary(credentials, {
    report: () => report?.openings ?? [],
    secret: fen => !!report?.openings.some(o => o.verdict === "weak" && o.leak && same(o.leak.fen, fen) && (workedOn(player, o)?.due ?? true)),
    rating: async () => (await games())?.games.filter(g => g.timeClass === selection.value && g.myRating).sort((a, b) => b.playedAt - a.playedAt)[0]?.myRating,
    named: name => { if (alone()) document.title = `${name} · Chess Sense`; },
    open: url => { history.pushState(null, "", url); route(true); },
  });

  selection.onchange = () => {
    saveTimeControl(player, selection.value);
    if (chosen()) history.replaceState(null, "", openingUrl());
    void load();
  };
  addEventListener("popstate", () => route(false));

  function open(id?: string) {
    history.pushState(null, "", openingUrl(id));
    route(true);
  }

  /** What the address asks for: any opening of the book, one of the player's own, or all of them. */
  function route(moved: boolean) {
    const query = new URLSearchParams(location.search), family = query.get("family"), moves = query.get("moves"), asked = query.get("color");
    const color = asked === "black" ? "black" as const : asked === "white" ? "white" as const : null;
    const mine = ++way, single = alone();
    filter.hidden = single;
    if (single) {
      own.remove();
      page.replaceChildren(library.el);
      if (family === null) library.show(moves!.split(".").filter(Boolean), color ?? "white", moved);
      else void library.family(family).then(found => {
        if (mine !== way) return;
        if (found) library.show(found.moves, color ?? found.color, moved);
        else page.replaceChildren(errorState("There is no opening with this address.", () => open(), "All openings"));
      }).catch(error => { if (mine === way) page.replaceChildren(errorState(error, () => route(moved))); });
    } else {
      // The side somebody chooses for stays when they come back to the list.
      if (library.moves.length || color && color !== library.side) library.show([], color ?? library.side, false);
      if (report) draw(); else show(...own.childNodes);
    }
    if (!moved) return;
    if (!single && location.hash === "#all") { toLibrary(); return; }
    scrollTo(0, 0);
    page.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  }
  function toLibrary() {
    library.el.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    library.heading.focus({ preventScroll: true });
  }
  /** The player's own part of the page. Every opening of the book comes after it, and does not wait for it. */
  function show(...nodes: Node[]) {
    own.replaceChildren(...nodes);
    if (alone()) return;
    if (!own.isConnected) page.prepend(own);
    if (chosen()) again.remove(); else if (page.firstChild !== again) page.prepend(again);
    if (chosen()) library.el.remove(); else if (own.nextSibling !== library.el) own.after(library.el);
    find.hidden = !library.el.isConnected || !own.querySelector(".op-focus, .op-none");
  }

  async function load() {
    const mine = ++turn;
    report = undefined;
    if (!own.querySelector(".op-wait")) show(waiting("Loading"));
    try {
      const reply = await ownerJson<OpeningsReply>(credentials, "openings?selection=" + selection.value);
      if (mine !== turn) return;
      if ("pending" in reply) {
        show(waiting("Still checking your games", reply));
        window.setTimeout(() => { if (mine === turn && page.isConnected) void load(); }, POLL_MS);
        return;
      }
      report = reply;
      draw();
      library.refresh();
    } catch (error) {
      if (mine !== turn) return;
      show(errorState(error, () => void load()));
    }
  }

  function draw() {
    if (alone()) return;
    const { openings, selection: type } = report!;
    const id = chosen(), one = id ? openings.find(o => o.id === id) : undefined;
    const top = one ? null : pickFocus(player, openings);
    document.title = `${one?.name ?? "Openings"} · Chess Sense`;
    if (!openings.length) {
      show(message(report!.games ? "No opening twice yet. Once you have played one more than once, this page starts with it."
        : `No rated ${type} games yet. Once you have some, this page starts with your own openings.`));
      // Games that are here but not checked yet, or none of any kind, are something else than "none of this kind".
      if (!report!.games) void games().then(index => {
        if (!index || !own.isConnected || !report || report.games) return;
        if (index.waiting && index.games.some(g => g.timeClass === type)) {
          show(waiting("Still checking your games"));
          const mine = turn;
          window.setTimeout(() => { if (mine === turn && page.isConnected) { games.again(); void load(); } }, 2 * POLL_MS);
        }
        else if (!index.games.length) {
          const bring = message("Once your games are here, this page starts with your own openings. ");
          bring.append(link("Bring in your games", "/games", "review-link"));
          show(bring);
        }
      });
      return;
    }
    if (one) {
      show(focus(one, true), ...beside(one) ? [] : [gameList(one)]);
      return;
    }
    const rest = openingRows(player, openings.filter(o => o !== top), open);
    const nodes: Node[] = [];
    if (id) nodes.push(message("That opening isn’t in these games any more."));
    if (top) nodes.push(focus(top, false));
    else {
      const enough = openings.some(o => o.verdict !== "few");
      const none = el("section", el("h2", enough ? "Your openings hold up" : "Too few games to say"),
        el("p", enough ? "You come out of them as well as you should. Your games are decided later, so that is what to practice."
          : "No opening has enough games yet. Keep playing the same ones and this page will tell you where they go wrong."),
        enough ? uiLinkButton("Practice your mistakes", "/drills", "primary") : uiLinkButton("Play Nemesis", "/rematch", "primary"));
      none.className = "op-none";
      nodes.push(none);
    }
    const count = message(`From ${report!.games} rated ${type} games${report!.skipped ? `, ${report!.skipped} more were too short to count` : ""}.`);
    count.classList.add("op-count");
    show(...nodes, findLink(), rest, count);
  }

  function backLink() {
    const back = link("← All openings", openingUrl(), "review-link op-back");
    back.addEventListener("click", event => { event.preventDefault(); open(); });
    return back;
  }

  function focus(opening: Opening, only: boolean) {
    const { leak } = opening, weak = opening.verdict === "weak" || !!leak;
    const worked = workedOn(player, opening);
    const name = el("h2", opening.name);
    name.tabIndex = -1;
    const kicker = el("p", only ? "" : opening.verdict === "weak" ? worked?.known ? "You know the better move. Now use it" : "Work on this now"
      : worthFixing(leak) ? "One move to fix" : "No weak opening");
    kicker.className = "op-kicker";
    kicker.append(...only ? [backLink()] : [" · "], "as " + side(opening.color));
    const head = el("header", kicker, name, score(opening), verdict(opening));
    if (worked?.newGames && leak) head.append(message(since(worked)));
    const board = openingBoard(credentials, opening, worked, () => after.hidden = false);
    const after = el("p", "This page asks you again tomorrow.");
    after.className = "op-note";
    after.hidden = !(worked && !worked.days && !worked.known);
    if (worked?.due) after.textContent = "From here on, your next games tell.";
    const actions = el("div");
    actions.className = "op-actions";
    const nemesis = uiLinkButton("Play it against Nemesis", nemesisUrl(opening), "primary");
    nemesis.addEventListener("click", () => { if (leak && !workedOn(player, opening)) saveWorked(player, opening, false); });
    if (weak || opening.verdict !== "unlucky") actions.append(nemesis);
    // The board above is the practice of this one position. The moves on the way to it are the rest.
    if (opening.moves.length) actions.append(uiLinkButton("Learn its moves", learnUrl(opening.moves.map(m => m.uci), opening.color), "quiet"));
    if (opening.verdict === "unlucky" && !weak) {
      after.textContent = opening.leaves >= opening.usual - 5 ? "You come out of it as well as out of your other openings. Look at what happens after it."
        : "Nothing shows yet that the opening is to blame. Look at how you lost them.";
      after.hidden = false;
      void lastLoss(opening).then(loss => {
        actions.prepend(loss ? uiLinkButton("Review the last one you lost", gameUrl(loss.gameId), "primary") : nemesis);
      });
    }
    if (!only && !beside(opening)) {
      const all = link(opening.games === 1 ? "The game" : `The ${opening.games} games`, openingUrl(opening.id), "review-link");
      all.addEventListener("click", event => { event.preventDefault(); open(opening.id); });
      actions.append(all);
    }
    if (only && opening.family) {
      const all = link("All its lines", familyUrl(opening.family), "review-link");
      all.addEventListener("click", event => { if (plainClick(event)) { event.preventDefault(); history.pushState(null, "", familyUrl(opening.family!)); route(true); } });
      actions.append(all);
    }
    const right = el("div", board.panel, after, actions);
    if (beside(opening)) right.append(gameList(opening));
    const section = el("section", head, el("div", board.says, board.board, board.controls), right);
    section.className = "op-focus";
    section.setAttribute("aria-label", opening.name);
    // Seen once in this visit, the way there is known.
    queueMicrotask(() => board.open(!seen.has(opening.id) && !!seen.add(opening.id)));
    return section;
  }

  async function lastLoss(opening: Opening) {
    const ids = new Set(opening.gameIds);
    return (await games())?.games.filter(g => ids.has(g.gameId) && g.result === "loss").sort((a, b) => b.playedAt - a.playedAt)[0];
  }

  /** Without a position to work on there is room for the games beside the board. */
  const beside = (opening: Opening) => !opening.leak && opening.games <= 9;

  /** The games it comes from. The one the position is taken from opens right there. */
  function gameList(opening: Opening) {
    const list = el("div", loadingState());
    list.className = "op-list";
    const section = el("section", el("h3", opening.games === 1 ? "The game" : `The ${opening.games} games`), list);
    section.className = "op-games";
    void games().then(data => {
      const ids = new Set(opening.gameIds), rows = data?.games.filter(g => ids.has(g.gameId)).sort((a, b) => b.playedAt - a.playedAt) ?? [];
      if (!rows.length) { list.replaceChildren(message("These games couldn’t be loaded.")); return; }
      const nodes = rows.map(g => {
        const mark = resultMark(g.result), here = g.gameId === opening.leak?.gameId;
        mark.removeAttribute("aria-hidden");
        mark.setAttribute("role", "img");
        mark.setAttribute("aria-label", resultLabel[g.result]);
        const time = el("time", date.format(g.playedAt * 1000)), rating = g.opponentRating ? ` ${g.opponentRating}` : "";
        const row = link("", gameUrl(g.gameId, here ? opening.leak!.ply : undefined), "op-game");
        row.append(mark, el("span", el("b", g.opponent), rating, here ? " · the position above" : ""), time);
        return row;
      });
      list.replaceChildren(...nodes.slice(0, ROWS));
      if (nodes.length <= ROWS) return;
      const more = button(`Show all ${nodes.length}`, () => {
        list.append(...nodes.slice(ROWS));
        nodes[ROWS]!.focus();
        more.hidden = true;
      });
      section.append(more);
    });
    return section;
  }
  // Not waited for: any opening can be looked at before the player's own are there.
  if (alone() || new URLSearchParams(location.search).has("color")) route(false);
  await load();
  if (location.hash === "#all" && library.el.isConnected && !alone()) toLibrary();
}
const same = (a: string, b: string) => a.split(" ", 4).join(" ") === b.split(" ", 4).join(" ");

function since({ newGames, again, repeated }: { newGames: number; again: number; repeated: number }) {
  const games = `${newGames} new ${newGames === 1 ? "game" : "games"} since you worked on it. `;
  return games + (!again ? "You haven’t been in this position again yet."
    : repeated ? repeated === 1 ? "The old move came back once." : `The old move came back ${repeated} times.`
    : again === 1 ? "You got here again and played something else." : `You got here ${again} times and never played the old move.`);
}
function message(text: string) {
  const node = el("p", text);
  node.className = "op-note";
  return node;
}

/** The place of the board is kept, so nothing jumps when the opening arrives. */
function waiting(label: string, progress?: { checked: number; total: number }) {
  const node = el("div", loadingState({ label, board: !progress }));
  node.className = "op-wait";
  if (progress?.total) {
    const bar = el("progress");
    bar.max = progress.total;
    bar.value = progress.checked;
    bar.setAttribute("aria-label", "Games checked");
    node.firstElementChild!.append(bar, message(`${progress.checked} of ${progress.total} games. You can leave this page, it goes on.`));
  }
  return node;
}

import { Chess, type Move } from "chess.js";
import type { OpeningPosition } from "../../domain/opening.ts";
import type { Color } from "../../domain/types.ts";
import { Stage, type MoveRef } from "../analysis/shared/stage.ts";
import type { Credentials } from "../games/api.ts";
import { button, el, link } from "../games/dom.ts";
import { moveCaption } from "../moveCaption.ts";
import { learnUrl } from "../puzzles/line-lesson.ts";
import { boardFrame } from "../ui/board-frame.ts";
import { uiButton, uiLinkButton } from "../ui/button.ts";
import { errorState, loadingState } from "../ui/state.ts";
import { branches, openingBook, positionKeys, shortName, type FamilyBook, type FamilyStart } from "./book.ts";
import { arrowKey } from "./focus.ts";
import { branchList, familyIndex, familyList, type Pick } from "./index-list.ts";
import { score, verdict } from "./rows.ts";
import { familyUrl, missedOnly, moveNumber, openingUrl, playUrl, positionUrl, risk, riskWords, shareWords, side as sideName, standing, type Opening } from "./words.ts";
import "./library.css";

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const levelKey = "chess-rivet:openings-level";
const START = new Chess().fen();
/** Moves in one address, as many as the server takes. */
const LONGEST = 60;
/** This close to the best move is good too. Stricter than for the engine's own three moves: these were looked at for less time. */
const NEARLY = 2;
const plain = (fen: string) => fen.split(" ", 4).join(" ");

/** The moves of an address, up to the first one that cannot be played. */
function legal(moves: readonly string[]) {
  const board = new Chess(), played: Move[] = [];
  try { for (const uci of moves.slice(0, LONGEST)) played.push(board.move(uci)); } catch { /* Show what can be played. */ }
  return played;
}

export interface LibraryOptions {
  /** The player's own openings, once they are there. */
  readonly report: () => readonly Opening[];
  /** Positions the player still has to solve on this page: the answer is not told here either. */
  readonly secret: (fen: string) => boolean;
  /** The player's rating, to start with the answers of people like the ones they meet. */
  readonly rating: () => Promise<number | null | undefined>;
  readonly named: (name: string) => void;
  /** Another opening was chosen: give it its own address. */
  readonly open: (url: string) => void;
}

/** Any opening, by playing its moves or by name. The board decides what the page shows: its name, what comes next, and the lines ahead. */
export function openingLibrary(credentials: Credentials, options: LibraryOptions) {
  const book = openingBook(credentials);
  let families: FamilyStart[] = [], lines: FamilyBook | null = null, wanted = "";
  /** The whole path, and how much of it is on the board. */
  let path: Move[] = [], cursor = 0, color: Color = "white";
  let info: OpeningPosition | undefined, turn = 0, run = 0, playing = false, preview = 0, weighed = false, inList = false;
  let level = Number(localStorage.getItem(levelKey)) || 0;

  const node = el("section");
  node.className = "op-focus lib";
  const heading = el("h2");
  heading.tabIndex = -1;
  const top = el("div"), sub = el("p"), about = el("p"), records = el("div"), head = el("header", top, heading, sub, about, records);
  top.className = "lib-top";
  sub.className = "lib-line";
  about.className = "lib-about";
  records.className = "lib-records";

  const says = el("p");
  says.className = "op-say";
  says.setAttribute("aria-live", "polite");
  const place = el("div");
  let stage: Stage, frame: ReturnType<typeof boardFrame>;
  const back = button("‹", () => step(-1)), next = button("›", () => step(1)), strip = el("div");
  back.setAttribute("aria-label", "Previous move");
  next.setAttribute("aria-label", "Next move");
  strip.className = "op-strip";
  strip.setAttribute("role", "group");
  strip.setAttribute("aria-label", "Moves");
  strip.addEventListener("scroll", () => strip.toggleAttribute("data-more", strip.scrollLeft > 4), { passive: true });
  const controls = el("div", back, next, strip);
  controls.className = "op-controls";

  const right = el("div"), below = el("div");
  below.className = "lib-below";
  node.append(head, el("div", says, place, controls), right);
  const whole = el("div", node, below);
  whole.className = "lib-page";

  const uci = (upTo = cursor) => path.slice(0, upTo).map(move => move.lan);
  const fen = () => path[cursor - 1]?.after ?? START;
  const yours = () => (cursor % 2 ? "black" : "white") === color;

  function turnBoard(to: Color) {
    color = to;
    stage = new Stage(color, { coords: true });
    frame = boardFrame(stage.el, { className: "op-board", evaluation: color });
    place.replaceChildren(frame.el);
    weighed = false;
    stage.set(fen());
  }

  /** What the page can say without waiting: the last named position on the way here. */
  function named() {
    const keys = positionKeys(uci());
    for (let i = keys.length - 1; i >= 0; i--) {
      const family = families.find(f => f.keys.at(-1) === keys[i]) ?? null;
      const line = lines?.lines.find(l => l.keys.at(-1) === keys[i]);
      // An opening has its own name where it begins, even when the book calls that position something else.
      if (family && line?.name !== family.name && (!line || lines!.family.id !== family.id)) return { family, name: family.name, at: i + 1 };
      if (line) return { family: families.find(f => f.id === lines!.family.id) ?? lines!.family, name: line.name, at: i + 1 };
    }
    return null;
  }
  /** The server knows every line, the page only the ones it has loaded. */
  function name() {
    const here = named();
    if (!info?.name || here?.at === cursor) return here;
    const family = families.find(f => f.id === info!.family) ?? here?.family;
    return family ? { family, name: info.name, at: here?.name === info.name ? here.at : null } : here;
  }

  /** Take the position on the board as it is now and tell everything about it. */
  function look() {
    const mine = ++turn, key = uci().join(".");
    info = book.known(key);
    draw();
    if (info) { settle(); return; }
    // Somebody who steps quickly does not wait for every position on the way.
    void pause(cursor === path.length ? 0 : 140).then(() => mine === turn ? book.at(key) : undefined).then(reply => {
      if (mine !== turn || !reply) return;
      info = reply;
      draw();
      settle();
    }).catch(error => {
      if (mine !== turn) return;
      frame.evaluate(null);
      const failed = errorState(error, look);
      failed.classList.add("lib-wait");
      if (cursor) right.replaceChildren(panelOf(failed), actions());
      says.textContent = caption();
    });
  }
  /** The lines of an opening come after its position. */
  function settle() {
    const id = name()?.family.id;
    if (!id || lines?.family.id === id) return;
    wanted = id;
    void book.family(id).then(found => {
      if (wanted !== id || playing) return;
      lines = found;
      draw();
    }, () => { if (wanted === id) { below.replaceChildren(retry("Its lines couldn’t be loaded.", settle)); delete below.dataset.of; } });
  }

  const caption = () => {
    const move = path[cursor - 1];
    return move ? moveCaption(move, color === "white" ? "w" : "b") : "Or play moves here to see their name.";
  };

  /** The good moves on your turn, the expected ones on theirs. The other kind is only in the list. */
  function moves() {
    const human = info?.human.find(h => h.level === level)?.moves ?? info?.human[0]?.moves ?? [], secret = options.secret(fen());
    const best = secret ? [] : info?.best ?? [];
    const rows = new Map<string, { uci: string; san: string; good: boolean; share: number; eval?: number | null }>();
    const good = best.map(b => ({ uci: b.uci, san: b.san, good: true, share: human.find(h => h.uci === b.uci)?.share ?? 0, eval: b.eval }));
    // The engine names three moves at most. Another one that is worth as much is as good.
    const top = info?.eval ?? null, near = (white: number | null) => !secret && top !== null && white !== null && Math.abs(top - white) <= NEARLY;
    const expected = human.map(h => ({ ...h, good: good.some(b => b.uci === h.uci) || near(h.eval) }));
    // What they should play is worth a line only when it is not among what they will play.
    for (const row of yours() ? [...good, ...expected] : [...expected.slice(0, 4), ...expected.slice(0, 4).some(e => e.good) ? [] : good.slice(0, 1), ...expected]) if (!rows.has(row.uci)) rows.set(row.uci, row);
    return { rows: [...rows.values()].slice(0, 5), secret, human: !!human.length };
  }

  /** The marks and the moves on the board, and the sentence above it. */
  function drawBoard() {
    const known = info?.eval ?? null, atStart = !cursor;
    stage.clear();
    const last = path[cursor - 1];
    if (last) stage.wash(last.from, last.to);
    if (last?.san.includes("+") || last?.san.includes("#")) mateOrCheck();
    const board = new Chess(fen()), { rows } = moves(), square = stage.el.querySelector<HTMLElement>(".an-key:focus-visible")?.dataset.square;
    stage.playable(board.isGameOver() || cursor >= LONGEST ? null : { color: board.turn(), onMove: made });
    // Whoever moves with the keys stays on the square they moved to.
    if (square) { stage.rove(square); stage.el.querySelector<HTMLElement>(`.an-key[data-square="${square}"]`)?.focus({ preventScroll: true }); }
    if (!atStart && info) {
      const shown = rows.filter(row => yours() ? row.good : row.share >= 10).slice(0, 3);
      for (const row of [...shown].reverse()) stage.arrow(row.uci.slice(0, 2), row.uci.slice(2, 4), yours() ? "good" : "played", { thin: row !== shown[0] });
    }
    says.textContent = [caption(), atStart || !info ? "" : board.isGameOver() ? "" : yours() ? rows.some(r => r.good) ? "Your turn: green is good." : "Your turn." : rows.some(r => r.share >= 10) ? "Their turn: grey is what to expect." : "Their turn."].filter(Boolean).join(" ");
    // While the next position is worked out the last value stays, dimmed.
    frame.evaluate(info ? known : weighed ? "pending" : null);
    weighed ||= known !== null;
  }

  function draw() {
    const here = name(), known = info?.eval ?? null, atStart = !cursor;
    if (!playing) drawBoard();
    heading.textContent = here?.family.name ?? (atStart ? "Every opening" : families.length ? "An opening without a name" : "Opening");
    node.setAttribute("aria-label", heading.textContent);
    options.named(heading.textContent);
    const line = here && here.name !== here.family.name ? shortName(here.name, here.family.name) : "";
    sub.textContent = line;
    sub.hidden = !line;
    const start = here && families.find(f => f.id === here.family.id)?.moves.join(".") === uci().join(".");
    about.textContent = atStart ? color === "white" ? "Pick one and stay with it." : "Pick one against 1. e4 and one against 1. d4, and stay with them." : verdictLine(here, known, !!start);
    about.hidden = !about.textContent;
    node.toggleAttribute("data-start", atStart);
    drawTop(atStart);
    const own = here ? options.report().filter(o => o.family === here.family.id && o.games > 0).slice(0, 2) : [];
    records.replaceChildren(...own.map(record));
    records.hidden = !own.length;
    drawStrip();
    if (playing) return;
    // With the keys a move in the list leads to the next list, also when that one takes a moment.
    const active = document.activeElement;
    inList = right.contains(active) && !!active?.classList.contains("lib-move") || inList && active === document.body;
    if (atStart) drawIndex();
    else right.replaceChildren(panel(), actions());
    if (inList && info) {
      inList = false;
      right.querySelector<HTMLElement>(".lib-move")?.focus({ preventScroll: true });
    }
    drawBelow(here);
  }

  let index: { of: Color; node: HTMLElement } | undefined, missing: unknown;
  /** Built once per side: names that were unfolded stay unfolded. */
  function drawIndex() {
    if (families.length && index?.of !== color) index = { of: color, node: familyIndex(families, pick) };
    if (right.firstChild === index?.node && index) return;
    right.replaceChildren(index?.node ?? (missing ? errorState(missing, () => { missing = undefined; drawIndex(); void start(); }) : loadingState()));
  }

  function mateOrCheck() {
    const board = new Chess(fen()), king = board.board().flat().find(p => p?.type === "k" && p.color === board.turn());
    if (king) stage.check(king.square);
  }

  function verdictLine(here: ReturnType<typeof name>, white: number | null, start: boolean) {
    const board = new Chess(fen());
    if (board.isGameOver()) return board.isCheckmate() ? "Checkmate." : "A draw.";
    if (white === null) return "";
    if (start && here) return `${riskWords[risk(white, here.family.color)!]} ${standing(white, color)}`;
    // A named line belongs to the side that played its last move.
    const kind = here?.at === cursor ? risk(white, cursor % 2 ? "white" : "black") : null;
    if (kind === "risky" || kind === "bad") return `${riskWords[kind]} ${standing(white, color)}`;
    // Only said when the position before it was looked at too.
    const before = cursor ? book.known(uci(cursor - 1).join("."))?.eval : null;
    const lost = before === null || before === undefined ? 0 : cursor % 2 ? before - white : white - before;
    const missed = lost >= 8 && missedOnly(before!, white, cursor % 2 ? "white" : "black");
    return (lost >= 8 ? `${yours() ? "Their" : "Your"} last move ${missed ? "missed a chance" : lost >= 15 ? "was a mistake" : "gave something away"}. ` : "") + standing(white, color);
  }

  function drawTop(atStart: boolean) {
    const sides = el("div", ...(["white", "black"] as const).map(of => {
      const choice = button(sideName(of), () => {
        if (of === color) return;
        halt();
        turnBoard(of);
        address();
        look();
        top.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
      });
      choice.className = "";
      choice.setAttribute("aria-pressed", String(of === color));
      return choice;
    }));
    sides.className = "an-tabs lib-side";
    sides.setAttribute("role", "group");
    sides.setAttribute("aria-label", "You play");
    const role = el("div", el("span", "You play"), sides);
    role.className = "lib-role";
    if (top.querySelector(`[aria-pressed="true"]`)?.textContent !== sideName(color)) top.querySelector(".lib-role")?.remove();
    if (!top.querySelector(".lib-side")) top.append(role);
    top.querySelector(".op-back")?.remove();
    if (!atStart) {
      const all = link("← All openings", openingUrl() + "#all", "review-link op-back");
      all.addEventListener("click", event => { if (plainClick(event)) { event.preventDefault(); options.open(openingUrl() + "#all"); } });
      top.prepend(all);
    }
  }

  function record(opening: Opening) {
    const row = link("", openingUrl(opening.id), "lib-record");
    row.append(el("span", `Your games as ${sideName(opening.color)}`), score(opening), verdict(opening));
    row.addEventListener("click", event => { if (plainClick(event)) { event.preventDefault(); options.open(row.getAttribute("href")!); } });
    return row;
  }

  function drawStrip() {
    if (strip.childElementCount !== path.length || !path.every((move, i) => (strip.children[i] as HTMLElement).dataset.fen === move.after)) {
      strip.replaceChildren(...path.map((move, i) => {
        const chip = button((i % 2 ? "" : moveNumber(i) + " ") + move.san, () => { halt(); go(i + 1); });
        chip.className = "mk-step";
        chip.dataset.fen = move.after;
        return chip;
      }));
    }
    for (const [i, chip] of [...strip.children].entries()) {
      if (i === cursor - 1) chip.setAttribute("aria-current", "step"); else chip.removeAttribute("aria-current");
      chip.toggleAttribute("data-later", i >= cursor);
    }
    const current = strip.querySelector<HTMLElement>("[aria-current]");
    strip.scrollTo({ left: current ? current.offsetLeft + current.offsetWidth / 2 - strip.clientWidth / 2 : 0, behavior: reduced() || playing ? "auto" : "smooth" });
    back.disabled = !cursor;
    next.disabled = cursor >= path.length;
    controls.hidden = !path.length;
  }

  function panelOf(...nodes: Node[]) {
    const box = el("div", ...nodes);
    box.className = "op-panel lib-panel";
    return box;
  }
  function panel() {
    const board = new Chess(fen());
    if (board.isGameOver()) return panelOf(el("p", board.isCheckmate() ? "The game is over." : "Nobody can win this any more."));
    if (!info) {
      const wait = loadingState({ label: "Working out what comes next" });
      wait.classList.add("lib-wait");
      const box = panelOf(wait);
      // As high as it was, so the page does not jump at every step.
      box.style.minHeight = (right.querySelector<HTMLElement>(".lib-panel")?.offsetHeight ?? 300) + "px";
      return box;
    }
    const { rows, secret, human } = moves();
    const title = el("h3", yours() ? "Your move" : "Their move");
    const list = el("div", ...rows.map(row => {
      const path = [...uci(), row.uci], key = positionKeys(path).at(-1)!, line = lines?.lines.find(l => l.keys.at(-1) === key);
      const now = name()?.name ?? "\n", next = families.find(f => f.keys.at(-1) === key)?.name;
      const to = next ?? (line && line.name !== now ? shortName(line.name, line.name.startsWith(now) ? now : lines!.family.name) : "");
      const item = button("", () => { halt(); made({ from: row.uci.slice(0, 2), to: row.uci.slice(2, 4), ...(row.uci[4] && { promotion: row.uci[4] }) }); });
      item.className = "lib-move";
      const bar = el("i"), slip = !row.good && info!.eval !== null && typeof row.eval === "number" && (cursor % 2 ? row.eval - info!.eval : info!.eval - row.eval) >= 10;
      bar.style.setProperty("--share", String(Math.min(1, row.share / 60)));
      const often = el("span", ...row.share ? [bar, shareWords(row.share)] : human ? ["rare"] : []);
      often.className = "lib-often";
      const about = el("span", ...row.good ? [good()] : slip ? [bad(missedOnly(info!.eval!, row.eval!, cursor % 2 ? "black" : "white"))] : [], to);
      about.className = "lib-to";
      item.append(arrowKey(row.good && yours() ? "good" : "played"), el("b", row.san), about, often);
      return item;
    }));
    list.className = "lib-moves";
    const levels = el("select", ...info.human.map(h => new Option(`around ${h.level}`, String(h.level), false, h.level === level)));
    levels.className = "lib-level";
    levels.setAttribute("aria-label", "Players");
    levels.onchange = () => {
      level = Number(levels.value);
      try { localStorage.setItem(levelKey, levels.value); } catch { /* Only for this visit. */ }
      draw();
      right.querySelector<HTMLElement>(".lib-level")?.focus({ preventScroll: true });
    };
    const guess = el("p", "What a model expects of players ", levels);
    guess.className = "lib-guess";
    const demo = uiButton("▶ Show how it goes on", () => void demonstrate(), "quiet");
    demo.classList.add("lib-demo");
    return panelOf(title, ...human ? [guess] : [], list,
      ...secret ? [el("p", "This is the position you are working on. Find the better move there first.")] : info.best[0] && info.best[0].line.length > 1 ? [demo] : []);
  }
  const good = () => { const word = el("em", "good"); word.dataset.kind = "good"; return word; };
  const bad = (missed: boolean) => { const word = el("em", missed ? "misses a chance" : "a mistake"); word.dataset.kind = missed ? "missed" : "bad"; return word; };

  function actions() {
    const row = el("div");
    row.className = "op-actions";
    if (cursor) row.append(uiLinkButton("Learn its moves", learnUrl(uci(), color), "primary"));
    // As long as a game against Nemesis may start.
    if (cursor && !new Chess(fen()).isGameOver() && cursor <= 40) row.append(uiLinkButton("Play it against Nemesis", playUrl(uci(), color), "quiet"));
    const family = name()?.family;
    if (family) row.append(uiLinkButton("Puzzles from it", `/drills?opening=${family.id}${color === family.color ? "" : "&color=" + color}`, "quiet"));
    return row;
  }

  function drawBelow(here: ReturnType<typeof name>) {
    const key = positionKeys(uci()).at(-1) ?? "", known = here && lines?.family.id === here.family.id ? lines : null;
    // The same lists stay as they are, with what was unfolded in them.
    const now = [uci().join("."), color, here?.name, !!known, families.length].join("|");
    if (below.dataset.of === now) return;
    below.dataset.of = now;
    if (!cursor) { below.replaceChildren(); return; }
    const own = known ? branchList(known, branches(known, key, here!.name, here!.at === cursor), here!, uci(), pick) : null;
    const others = familyList(families, key, uci(), here?.family.id, pick);
    // On the way to many openings their names say more than the lines of the one it is called now.
    const blocks = [own, others].filter(block => block !== null);
    below.replaceChildren(...others && Number(others.dataset.count) > 4 ? blocks.reverse() : blocks);
  }

  const pick: Pick = {
    open: url => options.open(url),
    side: () => color,
    look(moves) {
      window.clearTimeout(preview);
      if (playing) return;
      preview = window.setTimeout(() => {
        if (!moves) { stage.set(fen()); drawBoard(); return; }
        const shown = legal(moves), last = shown.at(-1);
        stage.set(last?.after ?? START);
        if (last) stage.wash(last.from, last.to);
      }, moves ? 90 : 160);
    },
  };

  /** A move by hand: on the board or from the list. */
  function made(ref: MoveRef) {
    halt();
    window.clearTimeout(preview);
    const move = new Chess(fen()).move({ from: ref.from, to: ref.to, promotion: ref.promotion ?? "q" });
    if (path[cursor]?.lan !== move.lan) path = [...path.slice(0, cursor), move];
    if (plain(stage.fen) !== plain(move.before)) stage.set(move.before);
    cursor++;
    stage.clear();
    void stage.play(move);
    address();
    look();
  }

  function go(to: number) {
    if (to === cursor || to < 0 || to > path.length) return;
    const undo = to < cursor, move = path[undo ? to : to - 1]!;
    stage.clear();
    stage.step(move, undo);
    cursor = to;
    address();
    look();
  }
  function step(direction: number) {
    halt();
    go(cursor + direction);
  }
  /** Stop what plays by itself. */
  function halt() {
    run++;
    playing = false;
    node.removeAttribute("data-playing");
  }

  /** The address follows the board, so it can be kept or sent. It adds no steps to the way back. */
  function address() {
    if (!whole.isConnected) return;
    const moves = uci(), family = families.find(f => f.moves.join(".") === moves.join("."));
    const usual = family ? family.color : "white";
    history.replaceState(null, "", !moves.length ? openingUrl() + (color === "black" ? "&color=black" : "") + (location.hash || "") : family && color === usual ? familyUrl(family.id) : positionUrl(moves, color));
  }

  /** Both sides play well for a few moves: what the opening is about, seen rather than told. */
  async function demonstrate() {
    const line = info?.best[0]?.line ?? [], board = new Chess(fen()), added: Move[] = [];
    try { for (const san of line) added.push(board.move(san)); } catch { /* As far as it goes. */ }
    path = [...path.slice(0, cursor), ...added];
    await playOn(added.length, 1500, 420);
  }
  async function playOn(count: number, each: number, slide: number, arriving = false) {
    halt();
    const mine = run;
    playing = true;
    node.toggleAttribute("data-playing", true);
    turn++;
    info = undefined;
    stage.playable(null);
    if (right.querySelector(".lib-panel")) right.querySelector(".lib-demo")?.replaceWith(Object.assign(uiButton("Stop", () => { halt(); look(); }, "quiet")));
    for (let i = 0; i < count; i++) {
      const move = path[cursor];
      if (!move) break;
      cursor++;
      stage.clear();
      says.textContent = caption();
      if (arriving) drawStrip(); else draw();
      await stage.play(move, true, slide);
      await pause(reduced() ? each : each - slide);
      if (mine !== run || !stage.el.isConnected) return;
    }
    halt();
    address();
    look();
  }

  /** Show an address. Moves that go on from the board are played, everything else starts from the first move. */
  function show(moves: readonly string[], as: Color, animated: boolean) {
    halt();
    window.clearTimeout(preview);
    const played = legal(moves), before = uci(), goesOn = before.length > 0 && before.length < played.length && before.every((m, i) => played[i]!.lan === m);
    path = played;
    if (!goesOn) cursor = 0;
    if (as !== color || !stage) turnBoard(as);
    if (!animated || reduced() || !played.length) {
      cursor = played.length;
      stage.set(fen());
      look();
      return;
    }
    if (!goesOn) stage.set(START);
    // The page says at once where this goes; only the board takes its time.
    const from = cursor;
    playing = true;
    info = undefined;
    cursor = played.length;
    draw();
    right.replaceChildren(panel(), actions());
    below.replaceChildren();
    delete below.dataset.of;
    cursor = from;
    // Ask now, so the answer is there when the pieces are.
    void book.at(played.map(m => m.lan).join(".")).catch(() => {});
    const count = played.length - cursor, each = Math.max(170, Math.min(480, 3000 / count));
    void playOn(count, each, Math.min(300, each * .8), true);
  }

  const retry = (text: string, again: () => void) => { const failed = errorState(text, again); failed.classList.add("lib-wait"); return failed; };

  async function start() {
    try {
      families = await book.families();
    } catch (error) {
      missing = error;
      if (!cursor) drawIndex();
      return;
    }
    if (!playing && !cursor) look(); else if (!playing) draw();
    settle();
  }

  turnBoard("white");
  void start();
  if (!level) void options.rating().then(rating => {
    if (level) return;
    level = rating ? [1100, 1500, 1900].reduce((near, l) => Math.abs(l - rating) < Math.abs(near - rating) ? l : near) : 1100;
    if (info && !playing) draw();
  });

  const keys = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" || event.altKey || event.metaKey || event.ctrlKey || !whole.isConnected) return;
    const target = event.target as Element;
    // With the player's own opening above it, this board only takes the keys that are meant for it.
    if (target.closest?.("select, input, .an-key") || !whole.contains(target) && document.querySelector(".op-focus:not(.lib)")) return;
    event.preventDefault();
    step(event.key === "ArrowLeft" ? -1 : 1);
  };
  addEventListener("keydown", keys);

  return {
    el: whole, heading, show,
    /** The moves of an opening from its address. */
    async family(id: string) { return (await book.families()).find(f => f.id === id) ?? null; },
    /** The player's own numbers have arrived. */
    refresh() { if (!playing) draw(); },
    get moves() { return uci(); },
    get side() { return color; },
  };
}

export const plainClick = (event: MouseEvent) => !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);

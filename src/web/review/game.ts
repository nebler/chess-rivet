import { gameNotes } from "../games/Report.ts";
import { readStory } from "../games/story.ts";
import { gameUrl, readPly, withList } from "../games/routes.ts";
import { gradedMistakeLabel, mistakeCounter, vocab } from "../vocab.ts";
import { Chess } from "chess.js";
import type { Color, GameRecord } from "../../domain/types.ts";
import type { GameReviewResult, ReviewedMove } from "../../server/analysis/review-types.ts";
import { gradeBadge, Stage } from "../analysis/shared/stage.ts";
import { boardFrame } from "../ui/board-frame.ts";
import { button, el, link, moveNumberText } from "../games/dom.ts";
import { explorer } from "./explore.ts";
import type { Credentials, GameReview } from "../games/api.ts";
import { uiButton, uiLinkButton } from "../ui/button.ts";
import { isTrainableMoment, teaches } from "../../puzzles/eligibility.ts";
import { namesBestMove, practiceAt } from "../practice.ts";
import { resultLabel } from "../games/copy.ts";
import { advantage } from "./graphs.ts";
import { accuracy, block, gradeName, marked, ratingHelp, title } from "./ui.ts";
import { openingBook } from "../openings/book.ts";
import { positionUrl } from "../openings/words.ts";
import { firstPly, thrownAway } from "./first.ts";
import { explain, teaser, threat, type Explained } from "./why.ts";
import { mistakeStory, quietStory, type Beat } from "../marks/story.ts";
import { takeTurn } from "../rematch/studies.ts";
import { levelOf } from "../../domain/level.ts";
import { storyPlayer } from "../marks/player.ts";

type Move = Pick<ReviewedMove, "moveNumber" | "from" | "to" | "color" | "san" | "fenBefore" | "fenAfter">;
type Player = { name: string; rating: number | null };

function replay(game: GameRecord) {
  const chess = new Chess();
  chess.loadPgn(game.pgn);
  const headers = chess.getHeaders();
  const player = (color: Color): Player => ({
    name: (color === "white" ? headers.White : headers.Black) || (color === game.color ? "You" : game.opponent),
    rating: (color === game.color ? game.myRating : game.opponentRating) || null,
  });
  const moves = chess.history({ verbose: true }).map((move): Move => ({
    moveNumber: Number(move.before.split(" ")[5]), from: move.from, to: move.to, san: move.san,
    color: move.color === "w" ? "white" : "black", fenBefore: move.before, fenAfter: move.after,
  }));
  return { ...game, white: player("white"), black: player("black"), ownerColor: game.color, moves };
}

function playerRow(player: Player, color: Color, owner: Color) {
  const square = el("i");
  square.dataset.color = color;
  square.setAttribute("role", "img");
  square.setAttribute("aria-label", title(color));
  const label = el("b", player.name);
  label.title = player.name;
  const meta = [player.rating, owner === color && player.name !== "You" ? "You" : ""].filter(Boolean).join(" · ");
  const score = el("strong", "—");
  const estimate = el("strong", "—");
  const rated = block("metric", el("small", "Game rating · est."), estimate);
  const row = block("name", square, block("identity", label, el("small", meta)),
    block("metric", el("small", "Accuracy"), score), rated);
  return {
    row,
    update(result: GameReviewResult) {
      const side = result[color];
      // Somebody who left before the first move did not play with 0% accuracy.
      score.textContent = accuracy(Object.values(side.counts).some(Boolean) ? side.accuracy : null);
      if (side.gameRating != null && result.gameRatingFit) {
        estimate.replaceChildren(String(side.gameRating), el("span", " ±" + result.gameRatingFit.range));
      }
      // An empty number says nothing. The note under the board tells when there will be one.
      rated.hidden = side.gameRating == null;
    },
  };
}

function ending(result: GameReviewResult["result"], termination: string) {
  const reasons: Record<string, string> = {
    resigned: "resignation", checkmated: "checkmate", checkmate: "checkmate", agreed: "agreement",
    repetition: "repetition", insufficient: "insufficient material", "50move": "the 50-move rule",
    stalemate: "stalemate", abandoned: "abandonment",
  };
  const outcome = result === "win" ? "You won" : result === "loss" ? "You lost" : "Draw";
  if (termination === "timeout") return outcome + " on time";
  if (termination === "timevsinsufficient") return outcome + ". Time ran out, but the other side had too few pieces left to win";
  // Chess.com has more words than these. One nobody knows says nothing.
  return reasons[termination] ? outcome + " by " + reasons[termination] : outcome;
}

/** What went wrong, per side. How many moves were fine is what the accuracy says. */
function counts(side: GameReviewResult[Color]) {
  const plurals = { blunder: "Blunders", mistake: "Mistakes", inaccuracy: "Inaccuracies", "missed-win": "Missed wins" };
  return block("counts", ...(["blunder", "missed-win", "mistake", "inaccuracy"] as const).flatMap(grade => {
    const n = side.counts[grade];
    if (!n) return [];
    const badge = gradeBadge(grade);
    badge.setAttribute("aria-hidden", "true");
    return [el("span", badge, el("b", String(n)), n === 1 ? gradeName(grade) : plurals[grade])];
  }));
}

function guide() {
  const grades = block("key");
  for (const grade of ["blunder", "mistake", "missed-win", "inaccuracy", "best", "good", "book", "forced"] as const) {
    grades.append(el("span", gradeBadge(grade), gradeName(grade)));
  }
  const details = el("details", el("summary", "Grades and controls"), block("help", grades,
    el("p", "Win chance is the engine’s estimate of how likely you are to win. Accuracy measures how well your moves kept that chance."),
    el("p", "The number by the board counts in pawns. Plus means White is ahead, minus means Black is. M3 means White can force mate in 3, -M3 means Black can."),
    el("p", "“Show why” replays a mistake: your move, what it allowed, then the better move. While a position still waits for practice, the better move stays hidden. Green marks are yours, red ones theirs. A tilted piece is loose, a bar guards, and a broken bar no longer does. Drag a piece or tap two squares to try another move."),
    el("p", "The graph numbers your mistakes in game order. A square marks the biggest drop. The mistake buttons skip inaccuracies, and mistakes that are too hard to see to learn from."),
    el("p", "Select a move on the graph or use ← and → to step, Home and End to jump, M for your next mistake and Shift + M for the previous one.")));
  details.className = "rv-guide";
  details.name = "review-help";
  return details;
}

function forcedReason(move: ReviewedMove) {
  return new Chess(move.fenBefore).moves().length === 1
    ? "No other move is legal."
    : "Any other move drops this side’s win chance to 20% or less.";
}

function gradeTitle(move: ReviewedMove) {
  const name = gradeName(move.grade);
  return move.grade === "forced" ? name + " · " + forcedReason(move) : name;
}

function caption(move: Move | undefined, info: ReviewedMove | undefined, owner: Color, counter: string, said: Explained | null, cause?: string, lost?: string) {
  const heading = lost ? el("h2", lost) : move ? el("h2", el("span", moveNumberText(move.moveNumber, move.color)), " ", move.san) : el("h2", "Starting position");
  const line = block("caption", heading);
  const progress = el("small", counter);
  if (!info) {
    line.append(progress);
    return line;
  }
  const badge = gradeBadge(info.grade);
  badge.setAttribute("aria-hidden", "true");
  const grade = el("span", gradeName(info.grade));
  grade.dataset.grade = info.grade;
  const forced = info.grade === "forced" ? forcedReason(info) : null;
  if (forced) grade.title = forced;
  if (!lost) {
    line.dataset.grade = info.grade;
    heading.append(badge, grade);
  }
  const chance = (white: number) => (owner === "white" ? white : 100 - white) + "%";
  const before = chance(info.whiteBefore), after = chance(info.whiteAfter);
  const sentence = said?.text || forced || (info.grade === "book" ? "This move follows a known opening."
    : `Your win chance ${before === after ? "stayed at " + after : "went from " + before + " to " + after}.`);

  const mine = info.color === owner;
  // Say whose move it was and whose chance the number is. A mistake by the opponent raises yours.
  const context = lost ? "" : [mine ? "" : "Their move", said ? "" : cause,
    said ? `${mine ? vocab.winChance : "your " + vocab.winChance.toLowerCase()} ${before} → ${after}` : mine && !cause && "Your move"].filter(Boolean).join(" · ");
  line.append(...(lost ? [] : [block("swing", el("span", context), progress)]), el("p", sentence));
  if ((mine || lost) && said?.habit) {
    const next = el("p", el("b", "Next game: "), said.habit[0]!.toLowerCase() + said.habit.slice(1));
    next.className = "rv-habit";
    line.append(next);
  }
  return line;
}

export function gameView(body: HTMLElement, data: GameRecord | GameReviewResult, credentials: Credentials) {
  const game = "pgn" in data ? replay(data) : data;
  const { ownerColor, moves } = game;
  if (!moves.length) throw new Error("This game has no moves to review.");
  let report: GameReviewResult | undefined;
  let saved: GameReview | null = null;
  /** The game was lost off the board: said on its last position, where the review then opens. */
  let thrown: ReturnType<typeof thrownAway> = null;
  let chart: ReturnType<typeof advantage> | undefined;
  let notes: ReturnType<typeof gameNotes> | undefined;
  /** The mistakes the buttons step through. */
  let moments: readonly number[] = [];
  /** Mistakes without a reason a player could have seen: shown for what they are, but no lesson and no exercise. */
  let hard: ReadonlySet<number> = new Set();
  /** How much is explained, and how far a line goes, follows how good the player was in this game. */
  let level = levelOf("pgn" in data ? data.myRating : data[ownerColor].rating);
  const params = new URLSearchParams(location.search);
  const target = readPly(params.get("ply"));
  const requested = target !== undefined && target < moves.length ? target : undefined;
  const start = params.get("position") === "start" && requested === undefined;
  let current = requested ?? -1;
  let navigated = false;
  let played = false;
  const revealed = new Set<number>();
  /** The better move is a practice answer that has not been shown yet. */
  let conceal = false;
  let visible: ReviewedMove | undefined;

  // The opponent's best reply can be the very next puzzle. Earlier variations
  // and neighbouring notes can name the same solution too. Filter once, before
  // creating any labels, arrows, autoplay timers or variation controls.
  const protectedMoves = new Map<number, { best: string | null; threat?: string | undefined }>();
  function hiddenAnswers() {
    return [...protectedMoves].filter(([ply]) => !revealed.has(ply));
  }
  function withoutAnswers(move: ReviewedMove): ReviewedMove {
    const hidden = hiddenAnswers();
    if (!hidden.length) return move;
    const leaks = (text: string) => hidden.some(([, m]) => namesBestMove(text, m.best) || namesBestMove(text, m.threat));
    const beforePuzzle = hidden.some(([ply]) => ply === move.ply + 1);
    // Keep a harmless prefix playable, especially after an explicit reveal.
    const safeLine = (line: readonly string[]) => {
      const stop = line.findIndex((san, i) => !(i === 0 && revealed.has(move.ply)) && leaks(san));
      return stop < 0 ? line : line.slice(0, stop);
    };
    const hideBest = !conceal && !revealed.has(move.ply) && move.best && leaks(move.best.san);
    // What the move allowed may be shown before the practice. Unless seeing that threat is the exercise.
    const threatened = conceal && (!move.best || protectedMoves.get(move.ply)?.threat);
    const hideReply = threatened || beforePuzzle || (move.reply && !revealed.has(move.ply) && leaks(move.reply.san));
    return {
      ...move,
      note: threatened || beforePuzzle || move.note && leaks(move.note) && !conceal ? null : move.note,
      best: conceal || hideBest ? null : move.best,
      bestLine: conceal || hideBest ? [] : safeLine(move.bestLine),
      reply: hideReply ? null : move.reply,
      replyLine: hideReply ? [] : safeLine(move.replyLine),
    };
  }
  let playback: number | undefined;
  /** The player's own mistake as a replay. Without the better move while that is still a practice answer. */
  let story: Beat[] | null = null;
  let resume: (() => void) | undefined;

  const back = link("← Games", withList("/games", params), "review-link");
  const opening = el("span", game.opening && game.opening !== "Unknown opening" ? game.opening : vocab.review);
  opening.title = opening.textContent!;
  const top = block("top", back, opening, el("strong", resultLabel[game.result] + (game.termination === "timeout" && game.result !== "draw" ? " on time" : "")));
  const help = block("info", el("span", "Drag a piece to explore"), guide());
  const opponent = ownerColor === "white" ? "black" : "white";
  const above = playerRow(game[opponent], opponent, ownerColor);
  const below = playerRow(game[ownerColor], ownerColor, ownerColor);
  const stage = new Stage(ownerColor, { coords: true });
  stage.set(moves[0]!.fenBefore);
  const { el: board, evaluate: meter } = boardFrame(stage.el, { className: "rv-board", evaluation: ownerColor });
  const text = block("text");
  text.setAttribute("aria-live", "polite");
  const graph = block("advantage");
  const list = block("moves");
  // The list itself represents the starting position. Only one element
  // in the group participates in the tab order at any time.
  list.setAttribute("role", "group");
  const moveButtons = moves.map((move, i) => {
    if (move.color === "white" || i === 0) list.append(el("span", move.moveNumber + "."));
    const step = button(move.san, () => {
      go(i);
      revealBoard();
    });
    step.tabIndex = -1;
    step.dataset.color = move.color;
    step.setAttribute("aria-label", `${move.moveNumber} ${move.color} ${move.san}`);
    list.append(step);
    return step;
  });
  const labels = block("labels", el("div", "White"), el("div", "Black"));
  const moveTable = block("table", labels, list);
  const position = el("strong");
  position.setAttribute("aria-live", "polite");
  const before = button("Before", () => present(undefined, false));
  const after = button("Played", () => present(undefined, true));
  const switcher = block("tabs", before, after);
  switcher.setAttribute("role", "group");
  switcher.setAttribute("aria-label", "Board position");
  const state = block("position", position, switcher);
  const play = button("", () => {
    if (story) player.toggle(); else playLine(played);
    revealBoard();
  });
  const variation = block("variation");
  const player = storyPlayer({
    stage, play, steps: variation,
    say(sentence) {
      // While the replay runs, its sentence gets the room.
      switcher.hidden = player.running;
      position.textContent = sentence;
    },
    onStep(step) {
      const info = report!.moves[current]!;
      const white = step.better ? info.whiteBefore : info.whiteAfter;
      const score = step.better ? report!.moves[current - 1]?.evalAfter : info.evalAfter;
      if (score) meter(ownerColor === "white" ? white : 100 - white, score.replace("M0", "#"));
      explore.enable();
    },
    onStop(ended) {
      rest();
      if (!ended || !conceal) return;
      // They have seen what it cost. Now it is their turn: back to the position, with the answer one tap away.
      clearTimeout(playback);
      playback = window.setTimeout(() => {
        if (!conceal || player.running || !stage.el.isConnected) return;
        const steps = [...variation.childNodes];
        showBoard();
        play.textContent = "▶ Show again";
        position.textContent = "What would you play instead?";
        variation.replaceChildren(...steps);
        variation.querySelector("[aria-current]")?.removeAttribute("aria-current");
      }, 400);
    },
  });
  const alternative = block("matched");
  const previous = button("‹", () => step(-1));
  const next = button("›", () => step(1));
  const explore = explorer(credentials, stage, ownerColor, meter, text, previous, next, fen => {
    // Replaying the game in Explore can reach the same unanswered exercise.
    const placement = fen.split(" ", 4).join(" ");
    const matches = (position?: string) => position?.split(" ", 4).join(" ") === placement;
    return hiddenAnswers().some(([ply, answer]) => matches(moves[ply]?.fenBefore) ||
      (!!answer.threat && matches(moves[ply]?.fenAfter)));
  }, label => {
    position.textContent = label;
    switcher.hidden = true;
    navigated = true;
    clearTimeout(playback);
    player.stop();
    resume = undefined;
    variation.replaceChildren();
  }, () => {
    explore.stop();
    present(undefined, played);
  });

  const tryMove = uiButton("Explore", () => {
    explore.open();
    revealBoard();
  }, "quiet");

  function step(direction: number) {
    if (explore.active) explore.step(direction);
    else go(current + direction);
  }
  const earlier = uiButton("Previous mistake", () => jump(-1));
  const later = uiButton("Next mistake", () => jump(1));
  const controls = block("controls", previous, next, earlier, later);
  for (const [control, name, key] of [
    [earlier, "Previous mistake", "Shift+M"], [previous, "Previous move", "ArrowLeft"],
    [next, "Next move", "ArrowRight"], [later, "Next mistake", "M"],
  ] as const) {
    control.title = `${name} (${key})`;
    control.setAttribute("aria-label", name);
    control.setAttribute("aria-keyshortcuts", key);
  }
  body.replaceChildren(block("game", top, above.row, state, board, controls, below.row, block("side", text, graph, moveTable), help));

  function revealBoard() {
    if (matchMedia("(max-width: 860px)").matches && board.getBoundingClientRect().top < 0) {
      above.row.scrollIntoView({ block: "start" });
    }
  }

  function jump(direction: number) {
    if (!moments.length) return;
    const target = direction > 0
      ? moments.find(ply => ply > current) ?? moments[0]!
      : moments.findLast(ply => ply < current) ?? moments.at(-1)!;
    go(target, false);
    revealBoard();
  }

  function go(index: number, actual = true) {
    navigated = true;
    if (index < -1 || index >= moves.length || (actual && current === index && !explore.active && !variation.childElementCount && stage.fen === moves[index]?.fenAfter)) return;
    const old = moveButtons[current] ?? list;
    old.removeAttribute("aria-current");
    old.tabIndex = -1;
    const reverse = played && current === index + 1 && !explore.active ? moves[current] : undefined;
    explore.stop();
    current = index;
    present(reverse, actual);
  }

  function playLine(preview = false) {
    clearTimeout(playback);
    if (resume) {
      resume();
      return;
    }
    if (variation.childElementCount) {
      showBoard();
      return;
    }
    const info = visible;
    if (!info || conceal || !(played ? info.reply : info.best)) return;
    const line = played ? info.replyLine : info.bestLine;
    const chess = new Chess(played ? info.fenAfter : info.fenBefore);
    if (!line.length) return;
    const steps = line.map(san => chess.move(san));
    const labels = steps.map((step, i) => {
      const number = step.before.split(" ")[5];
      return el("span", (step.color === "w" ? number + ". " : i === 0 ? number + "… " : "") + step.san);
    });
    variation.replaceChildren(...labels);
    play.textContent = "Stop line";
    function advance(i: number) {
      labels[i - 1]?.removeAttribute("aria-current");
      const label = labels[i]!;
      label.setAttribute("aria-current", "step");
      if (label.offsetLeft + label.offsetWidth > variation.scrollLeft + variation.clientWidth) {
        variation.scrollLeft = label.offsetLeft + label.offsetWidth - variation.clientWidth;
      }
      stage.clear();
      stage.step(steps[i]!);
      position.textContent = "Engine line · " + label.textContent;
      explore.enable();
      explore.evaluate();
      const next = steps[i + 1];
      if (!next) play.textContent = "Back to position";
      else if (preview && i === 1) {
        stage.arrow(next.from, next.to, (next.color === "w") === (ownerColor === "white") ? "good" : "threat");
        play.textContent = "▶ Continue reply";
        resume = () => {
          resume = undefined;
          play.textContent = "Stop line";
          advance(i + 1);
        };
      } else playback = window.setTimeout(() => advance(i + 1), 1100);
    }
    advance(0);
  }

  /** The way back to the game's own position. */
  function rest() {
    switcher.hidden = false;
    before.setAttribute("aria-pressed", "false");
    after.setAttribute("aria-pressed", "false");
  }

  function showBoard(reverse?: Move) {
    clearTimeout(playback);
    resume = undefined;
    const move = moves[current];
    const info = visible;
    const compare = !!move && !played;
    switcher.hidden = !move;
    before.setAttribute("aria-pressed", String(compare));
    after.setAttribute("aria-pressed", String(!compare));
    position.textContent = !move ? "Starting position" : compare
      ? (move.color === ownerColor ? "Before your move" : "Before their move") + " · " + title(move.color) + " to play"
      : "Played: " + moveNumberText(move.moveNumber, move.color) + move.san;
    if (report || navigated) {
      const route = withList(move ? gameUrl(game.gameId, current, played) : gameUrl(game.gameId) + "&position=start", params);
      if (location.pathname + location.search !== route) history.replaceState(history.state, "", route);
    }
    chart?.show(current, compare);
    stage.clear();
    if (compare) {
      if (stage.fen === move.fenAfter) stage.step(new Chess(move.fenBefore).move(move.san), true);
      else stage.set(move.fenBefore);
      stage.arrow(move.from, move.to, "played", { thin: true });
      if (!conceal && info?.best) stage.arrow(info.best.from, info.best.to, "good");
    } else {
      if (reverse) stage.step(new Chess(reverse.fenBefore).move(reverse.san), true);
      else if (move && stage.fen !== move.fenAfter) stage.step(new Chess(move.fenBefore).move(move.san));
      else if (!move) stage.set(moves[0]!.fenBefore);
      if (move) stage.wash(move.from, move.to);
    }
    explore.enable();
    if (info) stage.badge(info.to, info.grade);
    if (!conceal && played && info?.reply) stage.arrow(info.reply.from, info.reply.to, info.color === ownerColor ? "threat" : "good");
    const suggestion = conceal ? null : played ? info?.reply : info?.best;
    const mistake = info && report && info.color === ownerColor && marked(info.grade);
    const raw = report?.moves[current];
    // What is hidden is cut from the lines, so only the choice between the two halves needs the whole move.
    const told = mistake ? mistakeStory(conceal ? raw! : info) : null;
    // Before the practice only the first half is told: your move and what it allowed.
    const quiet = mistake && !told ? quietStory(info, threat(info, "your"), level > 1) : null;
    story = conceal ? told && told.length > 1 && info?.reply ? told.filter(beat => !beat.better).slice(0, info.replyLine.length + 1) : null
      : told ?? quiet;
    if (story && story.length < 2) story = null;
    player.load(story, told || conceal ? "▶ Show why" : level > 1 ? "▶ Show both lines" : "▶ Show better move");
    alternative.hidden = !!story || !played || conceal || !info?.best;
    alternative.textContent = !alternative.hidden && info?.best ? "Best move · " + info.best.san : "";
    play.hidden = !suggestion && !story;
    // The first half has its own look: it is their move, and no answer.
    play.className = "control " + (conceal ? "rv-cause" : "rv-play");
    play.dataset.reply = String(played && !story && info?.color === ownerColor);
    if (!story) play.textContent = suggestion ? (played ? "▶ Best reply · " : "▶ Best move · ") + suggestion.san : "";
    const white = info ? (compare ? info.whiteBefore : info.whiteAfter) : report?.moves[0]?.whiteBefore;
    const score = compare ? report?.moves[current - 1]?.evalAfter : info?.evalAfter;
    if (white === undefined || !score) explore.evaluate();
    else meter(ownerColor === "white" ? white : 100 - white, score.replace("M0", "#"));
  }

  function present(reverse?: Move, actual = false) {
    const raw = report?.moves[current];
    const exercise = raw?.color === ownerColor && saved
      ? practiceAt(saved.practiceMoments ?? saved.moments, raw.ply, raw.fenBefore, raw.uci) : undefined;
    conceal = !revealed.has(current) && protectedMoves.has(current);
    const info = visible = raw && withoutAnswers(raw);
    // Worked out from what may be shown, so the words cannot tell more than the board does.
    const lost = current === moves.length - 1 && !conceal ? thrown : null;
    let said: Explained | null = !info ? null : lost ?? (conceal ? teaser(raw!, info, ownerColor, level) : explain(info, ownerColor, level));
    played = actual || !moves[current];
    showBoard(reverse);
    // The next exercise can cut the reply short. What the replay may show can also be said.
    if (!said && conceal && story) said = { text: story.at(-1)!.say };
    const summary = report?.summary;
    const rank = moments.indexOf(current);
    const savedMove = exercise?.moment;
    const cause = savedMove && info && marked(info.grade) ? gradedMistakeLabel(savedMove.kind, info.grade).split(" · ")[1] : undefined;
    const biggest = summary && summary.moves.length > 1 && current === summary.biggest;
    // The button passes over the hard ones, so the line above it names the one it really goes to.
    const mistakes = summary?.moves ?? [], counted = mistakes.some(m => m.ply === current);
    const ahead = mistakes.findIndex(m => m.ply > current && moments.includes(m.ply));
    const counter = !summary ? "Checking moves…" : counted || ahead < 0
      ? mistakeCounter(counted ? mistakes : mistakes.filter(m => m.ply <= current), current) + (biggest ? ", the biggest" : "")
      : `Next mistake ${ahead + 1} of ${mistakes.length} · Move ${mistakes[ahead]!.moveNumber}`;
    const description = caption(moves[current], info, ownerColor, counter, said, cause, lost?.title);
    // A terminal draw note already explains how the game ended.
    const drawExplained = !conceal && game.result === "draw" && said && !info?.reply;
    if (current === moves.length - 1 && !drawExplained && !lost) {
      const result = ending(game.result, game.termination) + ".";
      const note = description.querySelector("p");
      if (note) note.append(note.textContent ? " " : "", result);
      else description.append(el("p", result));
    }
    const drill = block("drill"), more = block("actions");
    if (!hard.has(current) && (rank >= 0 || exercise?.moment || (!saved && raw?.lesson))) {
      const action = exercise?.action ?? button("Retry loading practice positions", () => location.reload());
      if (action instanceof HTMLAnchorElement) {
        const url = new URL(action.href);
        url.searchParams.set("game", game.gameId);
        url.searchParams.set("ply", String(current));
        if (played) url.searchParams.set("position", "played");
        const next = moments.find(ply => ply > current) ?? moments[0];
        if (next !== undefined && next !== current) url.searchParams.set("nextPly", String(next));
        action.href = withList(url.pathname + url.search, params);
      }
      // Why a position is not for practice helps nobody here.
      if (action.matches("a, button")) drill.append(action);
    }
    if (lost) {
      const target = summary?.ranked.find(ply => moments.includes(ply));
      if (target !== undefined) drill.append(uiButton("See your biggest mistake", () => {
        go(target, false);
        revealBoard();
      }, "primary"));
    } else if (story || info?.best) {
      if (played) description.append(alternative);
      drill.append(play);
    } else if (info && raw?.best === null && !conceal) {
      description.append(block("matched", "Best move · " + info.san));
    }
    if (drill.childElementCount) description.append(drill, variation);
    if (conceal && raw?.best) {
      more.append(uiButton("Show better move", () => {
        const first = !!story;
        revealed.add(current);
        notes?.update(revealed);
        present();
        play.focus({ preventScroll: true });
        revealBoard();
        if (!story) return;
        if (first) void player.show(story.findIndex(beat => beat.better));
        else player.toggle();
      }, "quiet"));
    }
    if (!new Chess(stage.fen).isGameOver()) more.append(tryMove);
    // The answer is known: now hold the position against somebody.
    if (saved && rank >= 0 && !conceal) more.append(takeTurn(credentials, { gameId: game.gameId, pgnHash: saved.game.pgnHash, ply: current }, "Play Nemesis from here"));
    // Nothing left to look at: the next thing is a game.
    if (report && !conceal && !lost && !moments.some(ply => ply > current)) more.append(uiLinkButton("New game vs Nemesis", "/rematch", "quiet"));
    if (more.childElementCount) description.append(more);
    text.replaceChildren(description);
    previous.disabled = current === -1;
    next.disabled = current === moves.length - 1;
    earlier.disabled = later.disabled = !moments.length || (moments.length === 1 && moments[0] === current);
    reveal();
  }

  function reveal() {
    const focusable = moveButtons[current] ?? list;
    list.setAttribute("aria-label", current < 0 ? "Moves, starting position" : "Moves");
    list.tabIndex = current < 0 ? 0 : -1;
    if (current >= 0) focusable.tabIndex = 0;
    if (list.contains(document.activeElement) && document.activeElement !== focusable) focusable.focus({ preventScroll: true });
    const step = moveButtons[current];
    if (step) {
      step.setAttribute("aria-current", "step");
      const top = step.offsetTop, bottom = top + step.offsetHeight;
      if (top < list.scrollTop || bottom > list.scrollTop + list.clientHeight || (!navigated && list.scrollTop === 0)) {
        list.scrollTop = top - Math.floor(list.clientHeight / step.offsetHeight / 2) * step.offsetHeight;
      }
    } else list.scrollTop = 0;
  }

  new ResizeObserver(() => {
    const height = moveButtons[0]!.offsetHeight;
    if (height) list.scrollTop = Math.round(list.scrollTop / height) * height;
    reveal();
  }).observe(list);
  window.addEventListener("keydown", event => {
    if (!body.contains(board) || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented ||
        (event.target instanceof Element && event.target.closest("input,select,textarea,[contenteditable]"))) return;
    switch (event.key.toLowerCase()) {
      case "arrowup":
      case "arrowdown":
        if (!list.contains(document.activeElement)) return;
        if (current < 0 && event.key === "ArrowDown") go(0);
        else go(current + (event.key === "ArrowUp" ? -2 : 2));
        break;
      case "arrowleft": step(-1); break;
      case "arrowright": step(1); break;
      case "home": go(-1); revealBoard(); break;
      case "end": go(moves.length - 1); break;
      case "m": jump(event.shiftKey ? -1 : 1); break;
      default: return;
    }
    event.preventDefault();
  });
  let touch: PointerEvent | undefined;
  stage.el.onpointerdown = event => {
    if (event.defaultPrevented) {
      clearTimeout(playback);
      if (player.running) player.toggle();
    }
    else if (event.pointerType === "touch" && event.isPrimary && !document.documentElement.hasAttribute("data-drawing")) touch = event;
  };
  stage.el.onpointerup = event => {
    if (touch?.pointerId !== event.pointerId) return;
    const dx = event.clientX - touch.clientX, dy = event.clientY - touch.clientY;
    touch = undefined;
    if (Math.abs(dx) > Math.max(32, Math.abs(dy))) step(dx < 0 ? 1 : -1);
  };
  stage.el.onpointercancel = () => { touch = undefined; };

  // Keep the position if the owner started stepping while the review ran.
  if ("pgn" in data) present(undefined, params.get("position") === "played");
  let sample: { time: number; done: number } | undefined;
  return {
    graph,
    progress(done: number, total: number) {
      const row = el("progress");
      row.setAttribute("aria-label", "Moves checked");
      row.max = total || moves.length;
      row.value = done;
      // Measure only progress observed here. Opening a half-reviewed game
      // or retrying one must not count work finished before this visit.
      const now = performance.now();
      if (!sample || done < sample.done) sample = { time: now, done };
      const elapsed = (now - sample.time) / 1000;
      const completed = done - sample.done;
      const pending = block("pending", `Checking moves · ${done} of ${row.max}`, row);
      if (completed >= 3 && elapsed >= 2 && done < row.max) {
        const seconds = elapsed * (row.max - done) / completed;
        const estimate = seconds < 5 ? "A few seconds left" : seconds < 90
          ? `About ${Math.round(seconds / 5) * 5} seconds left`
          : `About ${Math.round(seconds / 60)} minutes left`;
        pending.append(el("small", estimate));
      }
      graph.replaceChildren(pending);
    },
    complete(result: GameReviewResult, review: GameReview | null) {
      saved = review?.game.gameId === result.gameId ? review : null;
      report = result;
      thrown = thrownAway(result);
      above.update(result);
      below.update(result);
      // What this opening is and what is good in it: on the position where the known moves end.
      const known = result.moves.findIndex(m => m.grade !== "book"), named = result.moves.slice(0, known < 0 ? 60 : Math.min(60, Math.max(6, known)));
const moved = named.map(m => m.uci);
      if (named.length > 1) {
        const name = (text: string) => { opening.title = text; opening.replaceChildren(link(text, positionUrl(moved, ownerColor))); };
        // A game against Nemesis has no name of its own. The book knows it, and it is the way back to that opening.
        if (result.opening) name(result.opening);
        else void openingBook(credentials).at(moved.join(".")).then(found => { if (found.name) name(found.name); }, () => {});
      }
      help.lastElementChild!.before(ratingHelp(result.gameRatingFit));
      level = levelOf(result[ownerColor].rating);
      const counted = result.summary.moves.map(m => m.ply), clear = counted.filter(ply => {
        const move = result.moves[ply]!, said = explain(move, ownerColor);
        return teaches(!said || !!said.hard, ownerColor === "white" ? move.whiteBefore : 100 - move.whiteBefore, move.loss, level);
      });
      hard = new Set(counted.filter(ply => !clear.includes(ply)));
      moments = clear.length ? clear : counted;
      if (saved) {
        for (const m of saved.practiceMoments ?? saved.moments) {
          const move = result.moves[m.ply];
          if (move?.fenBefore !== m.fen || move.uci !== m.playedUci ||
              saved.fixedPlies?.includes(m.ply) || hard.has(m.ply) || !isTrainableMoment(m)) continue;
          const story = readStory(m, ownerColor);
          protectedMoves.set(m.ply, { best: m.bestSan, threat: story?.guarded ? story.reply?.san : undefined });
        }
        notes = gameNotes(saved, ply => { go(ply, false); board.scrollIntoView({ block: "center" }); });
        notes.update(revealed);
        body.append(notes.section);
      } else {
        // A missing or stale practice response must not expose the solution.
        // Grades still identify the bank lessons and scan-only mistakes.
        for (const move of result.moves) {
          if (move.color !== ownerColor || hard.has(move.ply) || (!move.lesson && !moments.includes(move.ply))) continue;
          protectedMoves.set(move.ply, { best: move.best?.san ?? null, threat: move.reply?.san });
        }
      }
      labels.children[0]!.append(counts(result.white));
      labels.children[1]!.append(counts(result.black));
      chart = advantage(result, go, revealBoard, hard);
      graph.replaceChildren(block("legend", el("b", vocab.winChance), chart.readout), chart.area);
      result.moves.forEach((move, i) => {
        const step = moveButtons[i]!;
        step.tabIndex = -1;
        step.append(gradeBadge(move.grade));
        step.title = gradeTitle(move);
        step.setAttribute("aria-label", `${move.moveNumber} ${move.color} ${move.san}, ${step.title}`);
      });
      // Open where the game was lost: the clock, else the biggest mistake.
      const legacy = /^#moment-(\d+)$/.exec(location.hash);
      const oldMoment = legacy && saved ? (saved.practiceMoments ?? saved.moments)
        .toSorted((a, b) => a.ply - b.ply)[Number(legacy[1]) - 1]?.ply : undefined;
      const open = requested ?? oldMoment, first = firstPly(result, hard);
      // The end of the game, or something they did, is shown as it was played. Your own mistake is shown before it.
      const end = !start && open === undefined && (!!thrown || !result.summary.ranked.length);
      if (!navigated) current = start ? -1 : open ?? first;
      if (!explore.active) present(undefined, navigated ? played : end || params.get("position") === "played");
      else chart.show(current, !played);
    },
  };
}

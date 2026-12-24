import { resultLabel } from "../games/copy.ts";
import { vocab } from "../vocab.ts";
import type { GameReviewResult, ReviewIndexGame } from "../../server/analysis/review-types.ts";
import { el, link, moveNumberText } from "../games/dom.ts";
import { accuracy, block, date, delta, gradeName, reviewUrl } from "./ui.ts";

function plot() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 1000 100");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  return svg;
}

function path(parent: SVGSVGElement, name: string, d: string) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", "path");
  node.setAttribute("d", d);
  node.setAttribute("class", name);
  node.setAttribute("vector-effect", "non-scaling-stroke");
  parent.append(node);
  return node;
}

function wash(svg: SVGSVGElement, name: string, d: string, reverse = false) {
  const gradient = document.createElementNS(svg.namespaceURI!, "linearGradient");
  gradient.id = "rv-fill-" + name;
  gradient.setAttribute("x2", "0");
  gradient.setAttribute("y2", "100%");
  const opacity = reverse ? [0.06, 0.62] : [0.62, 0.06];
  opacity.forEach((value, i) => {
    const stop = document.createElementNS(svg.namespaceURI!, "stop");
    stop.setAttribute("offset", String(i));
    stop.setAttribute("stop-color", `var(--rv-${name})`);
    stop.setAttribute("stop-opacity", String(value));
    gradient.append(stop);
  });
  svg.append(gradient);
  path(svg, "rv-wash", d).setAttribute("fill", `url(#${gradient.id})`);
}

function position(node: HTMLElement, x: number, y: number) {
  node.style.left = x / 10 + "%";
  node.style.top = y + "%";
}

function nearest(event: PointerEvent, area: HTMLElement, last: number) {
  const box = area.getBoundingClientRect();
  return Math.max(0, Math.min(last, Math.round((event.clientX - box.left) / box.width * last)));
}

// Keep a vertical page scroll inert. Touch starts selecting only on a tap
// or after the gesture has committed to a horizontal scrub.
function scrub(surface: HTMLElement, select: (event: PointerEvent) => void, finish: (click: boolean) => void, hover = false) {
  let press: PointerEvent | undefined;
  let dragging = false;
  surface.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    press = event;
    dragging = false;
    surface.setPointerCapture(event.pointerId);
    if (event.pointerType !== "touch") select(event);
  };
  surface.onpointermove = event => {
    if (!press) {
      if (hover && event.pointerType === "mouse") select(event);
      return;
    }
    if (event.pointerId !== press.pointerId) return;
    if (!dragging && event.pointerType === "touch") {
      const dx = Math.abs(event.clientX - press.clientX), dy = Math.abs(event.clientY - press.clientY);
      if (Math.hypot(dx, dy) < 8) return;
      if (dx <= 1.25 * dy) {
        press = undefined;
        return;
      }
    }
    dragging = true;
    select(event);
  };
  surface.onpointerup = event => {
    if (event.pointerId !== press?.pointerId) return;
    const start = press;
    press = undefined;
    if (event.pointerType === "touch" && !dragging) {
      if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) >= 8) return;
      select(start); // Capture retargets pointerup away from the original badge.
    }
    finish(event.pointerType === "mouse" && !dragging);
  };
  surface.onpointercancel = () => { press = undefined; };
}

export function ratings(games: readonly ReviewIndexGame[]) {
  const chart = block("ratings");
  const year = (game: ReviewIndexGame) => new Date(game.playedAt * 1000).getUTCFullYear();
  const spansYears = year(games[0]!) !== year(games.at(-1)!);
  const gameDate = (game: ReviewIndexGame) => date.format(game.playedAt * 1000) + (spansYears ? " " + year(game) : "");
  const area = block("plot");
  const svg = plot();
  const values = games.map(g => g.myRating!);
  const min = Math.min(...values), max = Math.max(...values);
  const tick = [10, 25, 50, 100, 200, 500, 1000].find(n => n * 4 >= max - min) ?? 1000;
  const low = Math.floor(min / tick) * tick;
  const high = Math.max(low + tick * 2, Math.ceil(max / tick) * tick);
  const y = (rating: number) => 100 * (high - rating) / (high - low);
  // One slot per game keeps games played minutes apart individually selectable.
  const x = (i: number) => games.length > 1 ? i * 1000 / (games.length - 1) : 500;
  for (let value = low; value <= high; value += tick) {
    const rule = block("rule", el("span", String(value)));
    position(rule, 0, y(value));
    area.append(rule);
  }
  area.append(svg);
  const gaps = games.map((g, i) => i > 0 && g.playedAt - games[i - 1]!.playedAt > 30 * 86400);
  const trace = games.map((g, i) => `${!i || gaps[i] ? "M" : "L"}${x(i)},${y(g.myRating!)}`).join(" ");
  let start = 0;
  let fill = "";
  games.forEach((g, i) => {
    if (gaps[i]) start = i;
    fill += (i === start ? "M" : "L") + x(i) + "," + y(g.myRating!);
    if (gaps[i + 1] || i === games.length - 1) fill += "V100 H" + x(start) + "Z";
  });
  wash(svg, "rating", fill);
  path(svg, "rv-rating", trace);

  const dots = games.map((g, i) => {
    const dot = el("i");
    dot.className = "rv-dot " + delta(g.ratingDelta).className;
    position(dot, x(i), y(g.myRating!));
    area.append(dot);
    return dot;
  });

  const trend = plot();
  const curve = path(trend, "rv-accuracy", "");
  const track = block("trend", trend);
  for (const value of [100, 0]) {
    const rule = block("rule", el("span", value + "%"));
    position(rule, 0, 100 - value);
    track.append(rule);
  }
  const average = el("span");
  const legend = block("legend", el("span", gaps.includes(true) ? "Rating by game · breaks over 30 days" : "Rating by game · oldest to newest"));
  const value = el("span");
  const coverage = el("small");
  const rolling = block("rolling", block("legend", el("span", "Accuracy · 10-game average"), average), track, coverage);
  const cursor = el("i");
  cursor.className = "rv-cursor";
  const selection = el("i");
  selection.className = "rv-cursor";
  area.append(selection);
  track.append(cursor);
  let averages: (number | null)[] = [];
  let selected = -1;
  function showAccuracy() {
    value.textContent = games[selected]?.accuracy == null ? "" : accuracy(games[selected]!.accuracy) + " accuracy";
    average.textContent = accuracy(averages[selected] ?? null);
    cursor.hidden = averages[selected] == null;
    selection.style.left = cursor.style.left = x(selected) / 10 + "%";
  }

  function update(series: readonly ReviewIndexGame[]) {
    games = series;
    // Leave gaps until all ten scores in a window are available.
    let d = "", drawing = false;
    averages = games.map((_, i) => {
      const recent = games.slice(Math.max(0, i - 9), i + 1);
      const scores = recent.flatMap(g => g.accuracy ?? []);
      return scores.length === 10 ? scores.reduce((sum, score) => sum + score, 0) / 10 : null;
    });
    const first = averages.findIndex(n => n !== null);
    const last = averages.findLastIndex(n => n !== null);
    averages.forEach((mean, i) => {
      if (mean !== null) d += (drawing && !gaps[i] ? "L" : "M") + x(i) + "," + (100 - mean);
      drawing = mean !== null;
    });
    curve.setAttribute("d", d);
    rolling.hidden = !d.includes("L");
    const done = games.filter(g => g.accuracy !== null).length;
    if (!rolling.hidden) {
      const range = gameDate(games[first]!) + " – " + gameDate(games[last]!);
      coverage.textContent = done < games.length ? `${range} · ${done} of ${games.length} checked` : range;
    }
    showAccuracy();
  }
  // One keyboard stop for the whole series. The link opens the selected game on touch.
  const detail = link("", "", "rv-point");
  function select(index: number) {
    if (index === selected && detail.childElementCount) return;
    dots[selected]?.classList.remove("selected");
    selected = index;
    dots[index]!.classList.add("selected");
    const g = games[index]!;
    showAccuracy();
    detail.href = reviewUrl(g);
    detail.replaceChildren(
      el("strong", String(g.myRating), " ", delta(g.ratingDelta)),
      el("span", `${resultLabel[g.result]} vs ${g.opponent} · ${gameDate(g)}`),
      value,
      el("b", "→"),
    );
  }
  select(games.length - 1);
  update(games);
  for (const surface of [area, track]) {
    scrub(surface, event => {
      select(nearest(event, surface, games.length - 1));
    }, click => { if (click) detail.click(); }, true);
  }
  detail.title = "Use ← and → to select a game, Enter to open";
  detail.onkeydown = event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    select(Math.min(games.length - 1, Math.max(0, selected + (event.key === "ArrowLeft" ? -1 : 1))));
  };
  const labels = block("dates");
  for (let i = 0; i < Math.min(5, games.length); i++) {
    const index = Math.round(i * (games.length - 1) / Math.max(1, Math.min(4, games.length - 1)));
    labels.append(el("span", gameDate(games[index]!)));
  }
  chart.append(block("readout", detail, legend), area, labels, rolling);
  return { chart, update };
}

export function advantage(review: GameReviewResult, go: (index: number) => void, reveal: () => void, hard: ReadonlySet<number> = new Set()) {
  const { moves, ownerColor } = review;
  const svg = plot();
  const area = block("chance", svg);
  const ownerChance = (white: number) => ownerColor === "white" ? white : 100 - white;
  const cursor = el("i");
  cursor.className = "rv-cursor";
  const x = (index: number) => 1000 * (index + 1) / Math.max(1, moves.length);
  const y = (white: number) => 96 - 0.92 * ownerChance(white);
  if (moves.length) {
    // Split at exact crossings. Percentage CSS clips on a path can use
    // the trace's bounding box instead of the chart's 50% baseline.
    const points = [{ x: 0, y: y(moves[0]!.whiteBefore) }];
    moves.forEach((move, i) => {
      const prev = points.at(-1)!;
      const next = { x: x(i), y: y(move.whiteAfter) };
      if ((prev.y - 50) * (next.y - 50) < 0) {
        points.push({ x: prev.x + (next.x - prev.x) * (50 - prev.y) / (next.y - prev.y), y: 50 });
      }
      points.push(next);
    });
    const trace = (limit: (v: number) => number) => "M" + points.map(p => p.x + "," + limit(p.y)).join(" L");
    wash(svg, "above", trace(v => Math.min(v, 50)) + " V50 H0 Z");
    wash(svg, "below", trace(v => Math.max(v, 50)) + " V50 H0 Z", true);
    path(svg, "rv-trace", trace(v => v));
    path(svg, "rv-even", "M0,50 H1000");
    for (const move of moves) {
      if (move.color !== ownerColor || !["inaccuracy", "mistake", "blunder", "missed-win"].includes(move.grade)) continue;
      const { ply } = move;
      const rank = review.summary.moves.findIndex(m => m.ply === ply);
      const dot = el("i");
      dot.className = "rv-dot";
      dot.dataset.grade = move.grade;
      dot.dataset.ply = String(move.ply);
      if (rank >= 0) {
        dot.textContent = String(rank + 1);
        dot.classList.add("ranked");
      }
      const biggest = review.summary.biggest === ply;
      dot.classList.toggle("biggest", biggest);
      dot.title = (biggest ? "Biggest drop · " : "") + (rank >= 0 ? `Mistake ${rank + 1} · ` : "") + `${moveNumberText(move.moveNumber, move.color)} ${move.san} · ${gradeName(move.grade)}`;
      position(dot, x(move.ply), y(move.whiteAfter));
      if (rank >= 0) dot.style.left = `clamp(12px, ${dot.style.left}, 100% - 12px)`;
      area.append(dot);
    }
  }
  // Three lanes leave the rank labels readable even on consecutive turns.
  const ranked = Array.from(area.querySelectorAll<HTMLElement>(".ranked"))
    .sort((a, b) => Number(a.textContent) - Number(b.textContent));
  new ResizeObserver(() => {
    if (!area.clientHeight) return;
    const placed: { x: number; y: number }[] = [];
    for (const dot of ranked) {
      dot.hidden = false;
      const px = dot.offsetLeft, py = parseFloat(dot.style.top) * area.clientHeight / 100;
      const lanes = [12, area.clientHeight / 2, area.clientHeight - 12];
      const lane = lanes.sort((a, b) => Math.abs(py - a) - Math.abs(py - b))
        .find(level => !placed.some(p => Math.abs(p.x - px) < 26 && Math.abs(p.y - level) < 24));
      // A mistake too hard to see is on the graph, but it asks for no attention.
      if (lane === undefined || hard.has(Number(dot.dataset.ply))) {
        // Dense endgames can run out of lanes. Keep the point and its tooltip.
        dot.classList.add("compact");
        dot.style.setProperty("--shift", "0px");
        continue;
      }
      dot.classList.remove("compact");
      dot.style.setProperty("--shift", (lane - py) + "px");
      placed.push({ x: px, y: lane });
    }
  }).observe(area);
  area.append(cursor);
  area.setAttribute("role", "slider");
  area.tabIndex = 0;
  area.setAttribute("aria-label", vocab.winChance + " by move");
  area.setAttribute("aria-valuemin", "0");
  area.setAttribute("aria-valuemax", String(moves.length));
  // Revealing the board can put another control under the finger. Suppress
  // the synthetic click that some touch browsers dispatch there after a tap.
  area.addEventListener("touchend", event => {
    if (event.cancelable) event.preventDefault();
  }, { passive: false });
  const at = (event: PointerEvent) => {
    const ply = event.target instanceof HTMLElement ? event.target.dataset.ply : undefined;
    return ply === undefined ? nearest(event, area, moves.length) - 1 : Number(ply);
  };
  const readout = el("strong");
  readout.title = "Your win chance · evaluation from White’s side";
  // The graph plots the owner's win chance, so that number comes first.
  const score = (move?: (typeof moves)[number]) => move ? ` · ${ownerChance(move.whiteAfter)}% · ${move.evalAfter.replace(/^-?M0$/, "Checkmate")}` : "";
  const preview = el("i");
  preview.className = "rv-preview";
  preview.hidden = true;
  area.append(preview);
  let current = -1;
  let beforeMove: number | undefined;
  function describe(index: number) {
    if (index === current && beforeMove !== undefined) {
      const move = moves[beforeMove]!;
      readout.textContent = "Before " + moveNumberText(move.moveNumber, move.color) + move.san + score(moves[index]);
      return;
    }
    const m = moves[index];
    readout.textContent = m ? `After ${moveNumberText(m.moveNumber, m.color)} ${m.san}${score(m)}` : "Start";
  }
  area.addEventListener("pointermove", event => {
    if (event.pointerType !== "mouse" || event.buttons) return;
    const index = at(event);
    preview.hidden = index === current;
    preview.style.left = x(index) / 10 + "%";
    describe(index);
  });
  area.onpointerleave = () => {
    preview.hidden = true;
    describe(current);
  };
  scrub(area, event => {
    preview.hidden = true;
    const index = at(event);
    describe(index);
    go(index);
  }, reveal);
  return {
    area, readout,
    show(selected: number, before = false) {
      const index = before ? selected - 1 : selected;
      current = index;
      beforeMove = before ? selected : undefined;
      preview.hidden = true;
      describe(index);
      for (const dot of ranked) dot.classList.toggle("current", Number(dot.dataset.ply) === selected);
      cursor.style.left = x(index) / 10 + "%";
      const move = moves[index];
      area.setAttribute("aria-valuenow", String(index + 1));
      area.setAttribute("aria-valuetext", move ? `${move.color}, ${move.san}, ${vocab.winChance} ${ownerChance(move.whiteAfter)}%` : "Starting position");
    },
  };
}

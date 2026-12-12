import { readFileSync } from "node:fs";
import { Chess } from "chess.js";
import type { Client } from "rivetkit";
import type { Color, GameRecord, MomentRecord, TimelineRecord } from "../../domain/types.ts";
import type { NemesisStyle, NemesisWeaknesses } from "../../actors/nemesis/update.ts";
import { behaviors, exploitFor, momentExploit, type Exploit, type OpeningTarget } from "../../bot/strategy.ts";
import { insightLabel, momentLabel } from "../../web/games/copy.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import { planSymbol } from "../../web/symbols.ts";
import type { ChessRegistry } from "../../registry.ts";

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

// The app's theme tokens, inlined so this view paints in the same palette as the page around it.
const themeCss = readFileSync(new URL("../../web/themes.css", import.meta.url), "utf8");

function page(title: string, player: string, body: string, head?: string): string {
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
${themeCss}
@font-face{font-family:"Figtree";src:url("/drills/fonts/figtree-var-latin.woff2") format("woff2");font-weight:300 900;font-display:swap}
:root{--r:2px;--font:"Figtree","Helvetica Neue",Arial,system-ui,sans-serif;--ease-out:cubic-bezier(.23,1,.32,1);--s-paper:var(--page)}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;background:var(--page)}
body{margin:0;background:var(--page);color:var(--ink);font:400 17px/1.6 var(--font);font-variant-numeric:tabular-nums lining-nums;-webkit-font-smoothing:antialiased}
main{width:100%;margin:auto;padding:0 0 24px;overflow-wrap:anywhere}
h1,h2,h3,p,dl,dd{margin:0} ul,ol{margin:0;padding:0;list-style:none}
b,strong{font-weight:650}
code,time{font-variant-numeric:tabular-nums}
:focus-visible{outline:2px solid var(--ink);outline-offset:3px}
.meta,time{color:var(--ink-3);font-size:14px}
.context{color:var(--ink-3);font-size:15px}
.sym{display:block;flex:none;width:32px;height:32px;overflow:visible}
/* The hero panel: text tokens follow the panel. */
.hero{--ink:var(--panel-ink);--ink-2:var(--panel-ink-2);--ink-3:var(--panel-ink-2);--rule:var(--panel-rule);--hair:var(--panel-rule);
--mistake:var(--mistake-on-panel);--s-paper:var(--panel);--s-mate:var(--s-mate-on-panel);background:var(--panel);color:var(--panel-ink);border-radius:var(--r);padding:48px}
.view-head h1{font-size:clamp(40px,6vw,64px);font-weight:600;line-height:1;letter-spacing:-.045em;margin-top:10px;text-wrap:balance}
.view-head .context{margin-top:0}
.ledger{margin-top:96px}
.ledger-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:6px 32px;border-top:1px solid var(--rule);padding-top:18px}
.ledger-head h2{font-size:26px;font-weight:550;letter-spacing:-.02em;line-height:1.2}
.ledger-head p{color:var(--ink-2);font-size:15px}
.empty{color:var(--ink-2);margin-top:16px}
.nem-head{display:grid;--board-size:clamp(12rem,28vw,21rem);grid-template-columns:minmax(0,1fr) var(--board-size);gap:32px;align-items:center;padding:clamp(20px,4vw,48px)}
.nem-head h1{font-size:clamp(30px,4.4vw,54px);line-height:1.04;letter-spacing:-.04em;text-wrap:balance;max-width:18ch;margin:12px 0}
.nem-board{display:block;width:min(100%,var(--board-size,10rem));color:inherit;text-decoration:none}
.nem-board .board{position:relative;width:100%}
.nem-board .square{position:relative}
.nem-board .square small{position:absolute;font-size:clamp(9px,1vw,12px);font-weight:750;line-height:1;bottom:2px;right:2px;color:var(--board-dark)}
.nem-board .square .rank{top:2px;left:2px;bottom:auto;right:auto}
.nem-board .dark small{color:var(--board-light)}
.nem-board svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;color:var(--mistake)}
.nem-board .meta{display:block;margin-top:8px;line-height:1.3}
.nem-head:not(:has(.nem-board)){grid-template-columns:minmax(0,1fr)}
.nem-plans{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,23rem),1fr));gap:16px;margin-top:18px}
.nem-plans li{display:grid;align-content:start;grid-template-columns:minmax(0,1fr) min(42%,10rem);align-items:center;gap:12px;padding:18px;border:1px solid var(--hair);border-radius:var(--r)}
.nem-plans li:not(:has(.nem-board)){grid-template-columns:minmax(0,1fr)}
.nem-plans h2{font-size:19px;line-height:1.25;font-weight:600}
.nem-counter{font-size:16px;line-height:1.4;color:var(--ink-2)}
.nem-actions{display:flex;align-items:center;gap:0 20px;flex-wrap:wrap;font-size:15px}
.nem-actions a{display:inline-flex;align-items:center;min-height:44px;color:inherit;font-weight:600;text-underline-offset:4px}
.nem-head .nem-actions{margin-top:8px}
.nem-plans .nem-counter,.nem-plans .nem-actions{grid-column:1/-1}
.nem-extra{margin-top:24px;border-top:1px solid var(--rule)}
.nem-extra h2{margin-top:16px;font-size:18px}
.nem-updates li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 12px;padding:10px 0;border-bottom:1px solid var(--hair)}
.nem-updates time{white-space:nowrap}
.nem-updates .meta{grid-column:1/-1}
@media(max-width:580px){.nem-head{grid-template-columns:minmax(0,1fr);gap:18px;--board-size:17rem}.nem-plans li{padding:12px}.nem-plans h2{font-size:17px}}
summary{cursor:pointer;min-height:44px;display:flex;align-items:center;gap:10px;color:var(--ink-2);font-weight:550;list-style:none}
summary::-webkit-details-marker{display:none}
summary::before{content:"";width:7px;height:7px;flex:none;border-right:1.6px solid currentColor;border-bottom:1.6px solid currentColor;transform:rotate(-45deg);transition:transform 250ms var(--ease-out)}
details[open]>summary::before{transform:rotate(45deg)}
details.proof{margin-top:96px;border-top:1px solid var(--rule);padding-top:6px;color:var(--ink-2)}
details.proof h2{margin:16px 0 8px;font-size:15px;color:var(--ink)}
details.proof ul li,details.proof .timeline li{padding:.35rem 0;border-bottom:1px solid var(--hair)}
.block{margin-top:56px}
section.block>h2{font-size:26px;font-weight:550;letter-spacing:-.02em;border-top:1px solid var(--rule);padding-top:18px;margin-bottom:14px}
p+p{margin-top:.65rem}
.position{display:flex;flex-wrap:wrap;gap:24px 40px;align-items:center}
.board{flex:none;display:grid;grid-template-columns:repeat(8,1fr);width:min(100%,20rem);border-radius:var(--r);overflow:hidden;box-shadow:0 4px 0 var(--board-frame)}
.square{aspect-ratio:1;display:grid;place-items:center;background:var(--board-light)}
.square img{width:90%;height:90%}
.dark{background:var(--board-dark)}.move{box-shadow:inset 0 0 0 999px color-mix(in srgb,var(--board-last) 62%,transparent)}
.takeaways li{padding:.6rem 0;border-top:1px solid var(--hair)} .takeaways li:first-child{border-top:0}
@media(max-width:860px){.view-head.hero{padding:24px 16px}.ledger{margin-top:64px}.ledger-head{display:block}}
</style>
<main>${head ?? `<header class="view-head hero"><p class="context">${escapeHtml(player)}</p><h1>${title}</h1></header>`}${body}</main></html>`;
}

function board(moment: MomentRecord, color: Color): string {
  let ranks: ReturnType<Chess["board"]>;
  try { ranks = new Chess(moment.fen).board(); }
  catch { return "<p>This position is unavailable.</p>"; }
  const oriented = color === "black" ? ranks.reverse().map((rank) => rank.reverse()) : ranks;
  const moveSquares = [moment.playedUci.slice(0, 2), moment.playedUci.slice(2, 4)];
  return `<div class="position"><div class="board" role="img" aria-label="Position before the move, ${color} at the bottom">${oriented.flatMap((rank, row) =>
    rank.map((piece, column) => {
      const file = color === "white" ? column : 7 - column;
      const number = color === "white" ? 8 - row : row + 1;
      const square = `${"abcdefgh"[file]}${number}`;
      const classes = ["square", (row + column) % 2 ? "dark" : "", moveSquares.includes(square) ? "move" : ""];
      return `<span aria-hidden="true" class="${classes.join(" ")}">${piece ? `<img alt="" src="/drills/pieces/${piece.color}${piece.type.toUpperCase()}.svg">` : ""}</span>`;
    })
  ).join("")}</div><p><span class="context">${escapeHtml(momentLabel(moment.kind))}</span><br><strong>Played ${escapeHtml(moment.playedSan)}</strong><br>
Estimated win chance ${Math.round(moment.beforeWin)}% → ${Math.round(moment.afterWin)}%
${moment.bestSan ? `<br>Engine's choice: ${escapeHtml(moment.bestSan)}` : ""}</p></div>`;
}

const labels = {
  poll: "Archive poll recorded",
  reviewCommitted: "Review committed",
  nemesisCommit: "Nemesis commit recorded",
};

function timelineRow(row: TimelineRecord): string {
  const date = new Date(row.at).toISOString();
  const hash = row.step === "nemesisCommit" && row.ref
    ? ` <code title="${escapeHtml(row.ref)}">${escapeHtml(row.ref.slice(0, 8))}</code>` : "";
  return `<li><strong>${labels[row.step]}</strong> <time datetime="${date}">${date.slice(11, 23)} UTC</time>${hash}</li>`;
}

function emptyIfActorMissing(error: unknown): null {
  if (typeof error === "object" && error !== null &&
      "group" in error && error.group === "actor" &&
      "code" in error && error.code === "not_found") {
    return null;
  }
  throw error;
}

export async function renderTimeline(client: Client<ChessRegistry>, player: string, gameId?: string) {
  const bank = client.mistakeBank.get([player]);
  const selected = gameId ?? (await bank.listGames({ limit: 1 }).catch(emptyIfActorMissing))?.games[0]?.gameId;
  const review = selected ? await bank.getReview({ gameId: selected }).catch(emptyIfActorMissing) : null;
  if (!review) return page("Game review", player, "<p>No imported game found. Once Chess Rivet imports a game, its review will appear here.</p>");

  const recent = await bank.getTimeline({ limit: 500 });
  // Poll rows are account-wide. Match the first import timestamp exactly.
  const poll = recent.find((row) => row.step === "poll" && row.at === review.game.importedAt);
  const moment = review.moments.reduce<MomentRecord | undefined>(
    (best, item) => !best || item.drop > best.drop ? item : best, undefined);
  const rows = [...(poll ? [poll] : []), ...review.timeline];
  const completed = review.review?.phase === "completed" || review.review?.phase === "nemesis_pending";
  const when = `${review.game.opponent ? `vs ${escapeHtml(review.game.opponent)} · ` : ""}${new Date(review.game.playedAt * 1000).toISOString().slice(0, 10)}`;
  return page("Game review", player, `
    ${review.insights?.length ? `<section class="block"><h2>Takeaways</h2><ul class="takeaways">${review.insights.map((insight) =>
      `<li><strong>${escapeHtml(insightLabel[insight.kind] ?? "Takeaway")}</strong> · ${escapeHtml(insight.explanation)}</li>`
    ).join("")}</ul></section>` : ""}
    <section class="block"><h2>${moment ? "Turning point" : completed ? "No mistakes recorded" : "Review pending"}</h2>
    ${moment ? board(moment, review.game.color) : completed ? "<p>The review found no moments to save from this game.</p>"
      : "<p>Chess Rivet is still reviewing this game.</p>"}</section>
    ${moment?.evidence?.explanation?.map((sentence) => `<p>${escapeHtml(sentence)}</p>`).join("") ?? ""}
    <details class="proof"><summary>Import and review timeline</summary>
      <p class="meta"><code>${escapeHtml(review.game.gameId)}</code></p>
      ${review.game.nemesisCommit ? `<p class="meta">Opponent profile <code title="${escapeHtml(review.game.nemesisCommit)}">${escapeHtml(review.game.nemesisCommit.slice(0, 8))}</code></p>` : ""}
      ${rows.length ? `<ol class="timeline">${rows.map(timelineRow).join("")}</ol>` : "<p>No events recorded yet.</p>"}
      ${poll ? "" : "<p class='meta'>Matching archive poll row unavailable.</p>"}
    </details>`, `<header class="view-head hero"><p class="context">${escapeHtml(player)} · ${when}</p><h1>Game review</h1></header>`);
}

const planCopy: Record<Exploit, string> = {
  blunder: "It gives checks and looks for pieces you leave unguarded.",
  "missed-threat": "It gives checks and threatens to take your pieces.",
  "hung-material": "It takes pieces you leave unguarded.",
  "allowed-mate": "It gives checks that can lead to checkmate.",
  "thrown-win": "It looks for chances to trade pieces.",
  fork: "It attacks two of your pieces at once.",
  hangingPiece: "It takes pieces you leave unguarded.",
  discoveredAttack: "It moves one piece aside to attack with another.",
  doubleCheck: "It looks for ways to check your king with two pieces at once.",
  promotion: "It tries to get a pawn to the last rank.",
  rookEndgame: "It trades down to positions with rooks and pawns.",
  pawnEndgame: "It trades down to positions with only kings and pawns.",
  queenEndgame: "It trades down to positions with queens and pawns.",
  bishopEndgame: "It trades down to positions with bishops and pawns.",
  knightEndgame: "It trades down to positions with knights and pawns.",
  queenRookEndgame: "It trades down to positions with a queen facing a rook.",
  "missed-fork": "It gives you chances to attack two pieces at once, betting you won’t see them.",
  "missed-capture": "It leaves pieces you could take, betting you won’t see them.",
  "time-pressure": "It looks for checks and capture threats because you rushed moves in past games.",
};

const counters: Record<Exploit, string> = {
  blunder: "Before you move, look for the strongest check or capture in reply.",
  "missed-threat": "Ask what the last move attacks and whether you can defend it.",
  "hung-material": "Check what your piece stops defending when it moves.",
  "allowed-mate": "Find a safe escape square for your king before the next check.",
  "thrown-win": "Before a trade, count the material that would remain.",
  fork: "Look for a square where one piece could attack two of yours. Guard it or move a target.",
  hangingPiece: "Check what your piece stops defending when it moves.",
  discoveredAttack: "Look past the piece that moved. Did it uncover a line to your king or queen?",
  doubleCheck: "Keep an escape square open. Only a king move can answer double check.",
  promotion: "Try to block the passed pawn before it reaches the seventh rank.",
  rookEndgame: "Look for a way to put your rook behind a passed pawn.",
  pawnEndgame: "Count the moves each side needs to promote before trading your last piece.",
  queenEndgame: "Check for perpetual checks before pushing a passed pawn.",
  bishopEndgame: "Look for pawns on the colour your bishop can attack.",
  knightEndgame: "Check for knight forks before advancing your king.",
  queenRookEndgame: "Look for checks that attack the rook at the same time.",
  "missed-fork": "Start with checks. Can the checking piece attack another target too?",
  "missed-capture": "Scan for loose pieces and count the recaptures before you take.",
  "time-pressure": "Even with seconds left, check what the last move threatens.",
};

const playLink = '<a class="nem-play" href="/rematch" target="_top">Play Nemesis</a>';

function practiceLink(moment: MomentRecord) {
  return moment.momentId && isTrainableMoment(moment)
    ? `<a href="/drills?moment=${encodeURIComponent(moment.momentId)}" target="_top">Practise this position</a>` : "";
}

function parseFile<T>(content: string | null): T | null {
  try { return content ? JSON.parse(content) as T : null; }
  catch { return null; }
}

const shortDay = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });
type Example = { chess: Chess; color: Color; gameId: string; ply?: number; hash?: string; opponent?: string; moveNumber: number; arrow?: string };

function analysisLink(gameId: string, ply?: number, hash?: string): string {
  return `/analysis?game=${encodeURIComponent(gameId)}&amp;view=moment${ply == null ? "" : `&amp;ply=${ply}`}${hash ? `&amp;hash=${encodeURIComponent(hash)}` : ""}`;
}

function exampleBoard({ chess, color, gameId, opponent, moveNumber, arrow, ply, hash }: Example): string {
  const ranks = chess.board();
  if (color === "black") ranks.reverse().forEach((rank) => rank.reverse());
  const point = (square: string): [number, number] => {
    const file = square.charCodeAt(0) - 97;
    const rank = Number(square[1]) - 1;
    return color === "white" ? [file + .5, 7.5 - rank] : [7.5 - file, rank + .5];
  };
  let mark = "";
  if (arrow) {
    const [x, y] = point(arrow.slice(0, 2));
    const [endX, endY] = point(arrow.slice(2, 4));
    const angle = Math.atan2(endY - y, endX - x) * 180 / Math.PI;
    const distance = Math.hypot(endX - x, endY - y);
    const tip = distance - .16;
    mark = `<svg viewBox="0 0 8 8" aria-hidden="true"><path transform="translate(${x} ${y}) rotate(${angle})" fill="currentColor" d="M.12 -.075 H${tip - .32} V-.2 L${tip} 0 L${tip - .32} .2 V.075 H.12 Z"/></svg>`;
  }
  const caption = opponent ? `vs ${opponent} · Move ${moveNumber}` : `Review move ${moveNumber}`;
  return `<a class="nem-board" href="${analysisLink(gameId, ply, hash)}" target="_top">
    <div class="board" role="img" aria-label="Game position, ${color} at the bottom${arrow ? `, arrow from ${arrow.slice(0, 2)} to ${arrow.slice(2, 4)}` : ""}">
      ${ranks.flatMap((rank, row) => rank.map((piece, column) => {
        const file = "abcdefgh"[color === "white" ? column : 7 - column];
        const rankNumber = color === "white" ? 8 - row : row + 1;
        return `<span class="square${(row + column) % 2 ? " dark" : ""}">${piece ? `<img alt="" src="/drills/pieces/${piece.color}${piece.type.toUpperCase()}.svg">` : ""}${row === 7 ? `<small>${file}</small>` : ""}${column === 0 ? `<small class="rank">${rankNumber}</small>` : ""}</span>`;
      })).join("")}${mark}
    </div><span class="meta">${escapeHtml(caption)} ↗</span></a>`;
}

function examplePosition(moment: MomentRecord, key: Exploit): Pick<Example, "chess" | "arrow"> | null {
  try {
    const chess = new Chess(moment.fen);
    const missedCapture = key === "missed-capture";
    const missedChance = missedCapture || key === "missed-fork";
    const capture = missedCapture || key === "hangingPiece" || key === "hung-material";
    if (!missedChance) chess.move(moment.playedUci);
    const arrow = missedChance ? moment.bestUci : moment.evidence?.punishLine?.[0]?.uci;
    const reply = arrow && chess.moves({ verbose: true }).find((move) => move.lan === arrow);
    if (capture && (!reply || !reply.captured || reply.isEnPassant())) return null;
    if (reply && (key === "hangingPiece" || key === "hung-material") && chess.isAttacked(reply.to, reply.color === "w" ? "b" : "w")) return null;
    if (key === "time-pressure" && (!reply || !(reply.captured || /[+#]$/.test(reply.san)))) return null;
    if (key === "allowed-mate" && (!reply || !reply.san.endsWith("#"))) return null;
    return reply ? { chess, arrow: reply.lan } : { chess };
  } catch { return null; }
}

function mistakeCopy(moment: MomentRecord, key: Exploit | undefined): string | undefined {
  if (moment.kind === "allowed-mate" || (moment.evidence?.mateAfter ?? 0) < 0) return "You missed their checkmate.";
  if (key === "hangingPiece" || key === "hung-material") return "You left a piece unguarded.";
  if (key === "missed-capture") return "You missed a capture you could make.";
  if (moment.kind === "missed-mate") return "You missed a chance to checkmate.";
  return undefined;
}

function openingPosition(game: GameRecord, opening: OpeningTarget): Example | null {
  try {
    const chess = new Chess();
    chess.loadPgn(game.pgn);
    const moves = chess.history({ verbose: true });
    const last = moves[opening.moves.length - 1];
    if (!last || !opening.moves.every((uci, index) => moves[index]?.lan === uci)) return null;
    const index = opening.moves.length - 1;
    const side = game.color === "white" ? "w" : "b";
    const ply = last.color === side ? index : moves[index + 1] ? index + 1 : index - 1;
    if (ply < 0) return null;
    return { chess: new Chess(last.after), ply, hash: game.pgnHash, color: game.color, gameId: game.gameId, opponent: game.opponent,
      moveNumber: Number(moves[ply]!.before.split(" ")[5]) };
  } catch { return null; }
}

export async function renderNemesis(client: Client<ChessRegistry>, player: string) {
  const nemesis = client.nemesis.get([player]);
  const history = await nemesis.log(5).catch(emptyIfActorMissing) ?? [];
  const tip = history[0];
  const title = "Nemesis profile";
  if (!tip) return page(title, player, "", `<header class="nem-head hero"><div><h1>${title}</h1>
    <p class="context">After your first game review, you’ll see what your nemesis learned.</p>
    <div class="nem-actions">${playLink}</div></div></header>`);

  const [weaknesses, style] = await Promise.all([
    nemesis.readFile("weaknesses.json", tip.oid).then(parseFile<NemesisWeaknesses>),
    nemesis.readFile("style.json", tip.oid).then(parseFile<NemesisStyle>),
  ]);
  const patterns = Object.values(weaknesses?.patterns ?? {});
  const reviews = new Map<string, ReturnType<ReturnType<typeof client.mistakeBank.get>["getReview"]>>();
  const reviewFor = (gameId: string) => {
    const review = reviews.get(gameId) ?? client.mistakeBank.get([player]).getReview({ gameId }).catch(emptyIfActorMissing);
    reviews.set(gameId, review);
    return review;
  };
  const plans = new Map<string, Exploit[]>();
  for (const target of style?.targetPatterns ?? []) {
    const key = target.exploit ?? (Object.hasOwn(planCopy, target.patternKey) ? target.patternKey as Exploit
      : exploitFor(target.kind, target.patternKey.split(":").at(-1)));
    if (!key || !Object.hasOwn(planCopy, key)) continue;
    const text = planCopy[key];
    plans.set(text, [...new Set([...(plans.get(text) ?? []), key])]);
  }

  // Keep the example pool aligned with the loss picker.
  const bank = plans.size || style?.openingTargets?.length ? client.mistakeBank.get([player]) : null;
  const listed = bank ? await bank.listGames({ limit: 300 }).catch(emptyIfActorMissing) : null;
  const analysisGames = new Set(listed?.games.filter((game) => game.result === "loss").map((game) => game.gameId));
  const entries = await Promise.all([...plans].map(async ([text, keys]) => {
    const plan = { text, counter: counters[keys[0]!], practice: "", board: "" };
    const candidates = new Set((weaknesses?.recentGames ?? []).filter((game) => game.exploits?.some(([key]) => keys.includes(key))).map((game) => game.gameId));
    for (const pattern of patterns) {
      const motif = pattern.patternKey.split(":").at(-1);
      if ([exploitFor(pattern.kind, motif), exploitFor(pattern.kind, motif, "attack")].some((key) => key && keys.includes(key))) {
        for (const example of [...pattern.recent].reverse()) candidates.add(example.gameId);
      }
    }
    for (const gameId of candidates) {
      if (!analysisGames.has(gameId)) continue;
      const review = await reviewFor(gameId);
      if (!review) continue;
      for (const moment of review.moments) {
        const key = keys.includes("time-pressure")
          ? review.insights?.some((insight) => insight.ply === moment.ply && (insight.kind === "time-pressure" || insight.kind === "too-fast")) ? "time-pressure" : undefined
          : momentExploit({ ...review.game, ...moment });
        if (!key || !keys.includes(key)) continue;
        if (key !== "allowed-mate" && key !== "time-pressure" && mistakeCopy(moment, key) === "You missed their checkmate.") continue;
        const position = examplePosition(moment, key);
        if (position) return { ...plan, practice: practiceLink(moment), board: exampleBoard({ ...position, gameId, ply: moment.ply, hash: review.game.pgnHash,
          color: review.game.color, opponent: review.game.opponent, moveNumber: moment.moveNumber }) };
      }
    }
    return plan;
  }));
  entries.push(...await Promise.all((style?.openingTargets ?? []).map(async (opening) => {
    const text = `It replays the early moves from your ${opening.name} games as ${opening.color}.`;
    const plan = { text, counter: "Before repeating the line, look for a way to develop a piece and protect your king.", practice: "", board: "" };
    for (const game of weaknesses?.recentGames ?? []) {
      const sample = game.opening;
      if (!analysisGames.has(game.gameId) || !sample || sample.color !== opening.color || !(sample.lost || sample.missedInOpening)
        || sample.moves.join(" ") !== opening.moves.join(" ")) continue;
      const review = await reviewFor(game.gameId);
      const position = review && openingPosition(review.game, opening);
      if (position) return { ...plan, board: exampleBoard(position) };
    }
    return plan;
  })));
  const [first, ...others] = entries;
  const firstKey = [...plans.values()][0]?.[0];
  const focus = firstKey ? behaviors[firstKey] : style?.openingTargets?.[0]?.behavior;
  const rows = await Promise.all(history.map(async (commit, index) => {
    const gameId = /^Nemesis-Game: (.+)$/m.exec(commit.message)?.[1]?.trim() || (index === 0 ? weaknesses?.lastGameId : null);
    if (!gameId) return "";
    const review = await reviewFor(gameId);
    if (!review) return "";
    const { game, moments } = review;
    const date = new Date(game.playedAt * 1000);
    const notes = [...new Set(moments.map((moment) => mistakeCopy(moment, momentExploit({ ...game, ...moment }))).filter(Boolean))].slice(0, 2);
    const name = game.opponent ? `vs ${escapeHtml(game.opponent)}` : "Reviewed game";
    const label = analysisGames.has(gameId) ? `<a href="${analysisLink(gameId)}" target="_top">${name}</a>` : `<span>${name}</span>`;
    return `<li>${label}
      <time datetime="${date.toISOString().slice(0, 10)}">${shortDay.format(date)}</time>
      <p class="meta">${notes.join(" ") || (moments.length ? "Recorded mistakes from this game." : "Added this game to its review history.")}</p></li>`;
  }));
  const list = (items: typeof entries) => `<ul class="nem-plans">${items.map(({ text, board, counter, practice }) =>
    `<li><h2>${escapeHtml(text)}</h2>${board}<p class="nem-counter">${escapeHtml(counter)}</p>
      ${practice ? `<div class="nem-actions">${practice}</div>` : ""}</li>`).join("")}</ul>`;
  const count = weaknesses?.gamesAnalyzed ?? 0;
  const recent = weaknesses?.recentGames?.length ?? 0;
  return page(title, player, `
    ${focus ? `<span data-nemesis-focus data-symbol="${planSymbol(firstKey ?? "opening", focus)}" hidden>${escapeHtml(focus)}</span>` : ""}
    ${others.length ? list(others.slice(0, 2)) : ""}
    ${others.length > 2 || rows.some(Boolean) ? `<details class="nem-extra">
      <summary>${others.length > 2 ? "More plans and recent games" : "What it learned from your last games"}</summary>
      ${others.length > 2 ? list(others.slice(2)) : ""}
      ${rows.some(Boolean) ? `<ul class="nem-updates">${rows.join("")}</ul>` : ""}
    </details>` : ""}`,
  `<header class="nem-head hero"><div><p class="context">${title}</p>
    <h1>${escapeHtml(first?.text ?? "Your nemesis is learning how you play.")}</h1>
    ${first ? `<p class="nem-counter">${escapeHtml(first.counter)}</p>` : ""}
    ${count ? `<p class="context">Learned from ${count.toLocaleString("en")} of your games${recent && recent < count ? ` · current plan based on the latest ${recent}` : ""}</p>` : ""}
    <div class="nem-actions">${playLink}${first?.practice ?? ""}</div></div>
    ${first?.board ?? ""}</header>`);
}

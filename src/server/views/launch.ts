import { focusName, type Focus } from "../../domain/study.ts";
import { practiceStyle, resolveMatchStyle } from "../../actors/match/style.ts";
import { readFileSync } from "node:fs";
import { Chess } from "chess.js";
import type { Client } from "rivetkit";
import type { Color, GameRecord, MomentRecord, TimelineRecord } from "../../domain/types.ts";
import type { NemesisStyle, NemesisWeaknesses } from "../../actors/nemesis/update.ts";
import { behaviors, exploitFor, momentExploit, type Exploit, type OpeningTarget } from "../../bot/strategy.ts";
import { buildArrow, pos } from "../../web/marks.ts";
import { gradeName, vocab } from "../../web/vocab.ts";
import { insightLabel, momentLabel, takeawayText } from "../../web/games/copy.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import { counters, openingCopy, planCopy, planOrigin } from "../../web/rematch/planCopy.ts";
import { planSymbol, symbolLabel, symbolSvg } from "../../web/symbols.ts";
import type { ChessRegistry } from "../../registry.ts";

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

// The app's theme tokens, inlined so this view paints in the same palette as the page around it.
const themeCss = readFileSync(new URL("../../web/themes.css", import.meta.url), "utf8");
// The size tokens (type, weight, radius, control height), so this view uses the same scale as the app.
const tokenCss = readFileSync(new URL("../../web/ui/tokens.css", import.meta.url), "utf8");

function page(title: string, player: string, body: string, head?: string): string {
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
${themeCss}
${tokenCss}
@font-face{font-family:"Figtree";src:url("/drills/fonts/figtree-var-latin.woff2") format("woff2");font-weight:300 900;font-display:swap}
:root{--font:"Figtree","Helvetica Neue",Arial,system-ui,sans-serif;--ease-out:cubic-bezier(.23,1,.32,1);--s-paper:var(--page)}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;background:var(--page)}
body{margin:0;background:var(--page);color:var(--ink);font:var(--w-regular) var(--t-body)/1.6 var(--font);font-variant-numeric:tabular-nums lining-nums;-webkit-font-smoothing:antialiased}
main{width:100%;margin:auto;padding:0 0 24px;overflow-wrap:anywhere}
h1,h2,h3,p,dl,dd{margin:0} ul,ol{margin:0;padding:0;list-style:none}
b,strong{font-weight:var(--w-bold)}
code,time{font-variant-numeric:tabular-nums}
:focus-visible{outline:2px solid var(--ink);outline-offset:3px}
.meta,time{color:var(--ink-3);font-size:var(--t-ui)}
.context{color:var(--ink-3);font-size:var(--t-ui)}
.sym{display:block;flex:none;width:32px;height:32px;overflow:visible}
/* The hero panel: text tokens follow the panel. */
.hero{--ink:var(--panel-ink);--ink-2:var(--panel-ink-2);--ink-3:var(--panel-ink-2);--rule:var(--panel-rule);--hair:var(--panel-rule);
--mistake:var(--mistake-on-panel);--s-paper:var(--panel);--s-mate:var(--s-mate-on-panel);background:var(--panel);color:var(--panel-ink);border-radius:var(--r);padding:48px}
.view-head h1{font-size:var(--t-title);font-weight:var(--w-bold);line-height:1;letter-spacing:-.045em;margin-top:10px;text-wrap:balance}
.view-head .context{margin-top:0}
.ledger{margin-top:96px}
.ledger-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:6px 32px;border-top:1px solid var(--rule);padding-top:18px}
.ledger-head h2{font-size:var(--t-title);font-weight:var(--w-medium);letter-spacing:-.02em;line-height:1.2}
.ledger-head p{color:var(--ink-2);font-size:var(--t-ui)}
.empty{color:var(--ink-2);margin-top:16px}
.nem-head{display:grid;--board-size:clamp(12rem,28vw,21rem);grid-template-columns:minmax(0,1fr) var(--board-size);gap:32px;align-items:center;padding:clamp(20px,4vw,48px)}
.nem-focus{display:flex;align-items:center;gap:10px;font-weight:var(--w-bold)}
.nem-head h1{font-size:var(--t-title);font-weight:var(--w-bold);line-height:1.04;letter-spacing:-.04em;text-wrap:balance;max-width:18ch;margin:12px 0}
.nem-board{display:block;width:min(100%,var(--board-size,10rem));color:inherit;text-decoration:none}
.nem-board .board{position:relative;width:100%}
.nem-board .square{position:relative;min-width:0}
/* Marks on the board use the board's own colours and an opaque ink outline, as in the app (themes.css). */
.nem-board .nem-target{box-shadow:inset 0 0 0 3px var(--board-bad),inset 0 0 0 5px var(--board-key)}
.nem-board .square small{position:absolute;font-size:clamp(9px,1vw,12px);font-weight:var(--w-bold);line-height:1;bottom:2px;right:2px;color:var(--board-ink)}
.nem-board .square .rank{top:2px;left:2px;bottom:auto;right:auto}
.nem-board svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;color:var(--board-bad)}
.nem-board svg path{stroke:var(--board-key);stroke-width:4px;vector-effect:non-scaling-stroke;stroke-linejoin:round;paint-order:stroke}
.nem-move,.nem-board .meta,.nem-caption{display:block;line-height:1.35}
.nem-move{font-size:var(--t-ui);color:var(--ink-2)}
.nem-move strong{color:var(--ink)}
.nem-caption{margin-top:12px;font-size:var(--t-ui);font-weight:var(--w-medium);text-wrap:balance}
.nem-board .meta{margin-bottom:8px;text-decoration:underline;text-underline-offset:3px}
.nem-example:has(.nem-answer:not([open])) svg{display:none}
.nem-example:has(.nem-answer[open]) svg{color:var(--board-good)}
.nem-answer{font-size:var(--t-ui)}
.nem-answer[open] .nem-show,.nem-answer:not([open]) .nem-hide{display:none}
.nem-head:not(:has(.nem-board)){grid-template-columns:minmax(0,1fr)}
.nem-plans{margin-top:12px}
.nem-plans li{display:grid;grid-template-columns:minmax(0,1fr) min(42%,10rem);align-items:center;gap:8px 24px;padding:20px 0;border-bottom:1px solid var(--hair)}
.nem-plans .nem-example{grid-column:2;grid-row:1/4}
.nem-plans li:not(:has(.nem-board)){grid-template-columns:minmax(0,1fr)}
.nem-plans h2{font-size:var(--t-head);line-height:1.25;font-weight:var(--w-bold)}
.nem-counter{font-size:var(--t-body);line-height:1.4;color:var(--ink-2);text-wrap:pretty}
.nem-head .nem-counter{font-size:var(--t-head);color:var(--ink);max-width:45ch}
.nem-head .nem-evidence{line-height:1.4;text-wrap:balance}
.nem-actions{display:flex;align-items:center;gap:4px 16px;flex-wrap:wrap;font-size:var(--t-ui)}
.nem-actions a{display:inline-flex;align-items:center;justify-content:center;min-height:44px;color:inherit;font-weight:var(--w-bold);text-underline-offset:4px}
.nem-head .nem-actions{margin-top:20px}
.nem-actions .nem-play{min-height:var(--control-h);padding:0 var(--space-5);border-radius:var(--r);background:var(--action);color:var(--action-ink);text-decoration:none;font-size:var(--t-ui);font-weight:var(--w-bold)}
/* Practice is the one filled action. Beside it, Play Nemesis is the outlined secondary button. */
.nem-actions .nem-practice{min-height:var(--control-h);padding:0 var(--space-5);border-radius:var(--r);background:var(--action);color:var(--action-ink);text-decoration:none;font-size:var(--t-ui);font-weight:var(--w-bold)}
.nem-actions:has(.nem-practice) .nem-play{padding:0 18px;background:none;color:var(--ink);box-shadow:inset 0 0 0 1px var(--ink);font-weight:var(--w-medium)}
@media(hover:hover){.nem-actions:not(:has(.nem-practice)) .nem-play:hover,.nem-actions .nem-practice:hover{background:color-mix(in srgb,var(--action),var(--ink) 12%)}}
@media(max-width:390px){.nem-actions{gap:0 12px}.nem-actions .nem-play{padding:0 14px;min-height:44px;font-size:var(--t-ui)}}
@media(max-width:320px){.nem-head .nem-actions a{width:100%}}
.nem-plans .nem-counter,.nem-plans .nem-actions{grid-column:1}
.nem-extra{margin-top:24px;border-top:1px solid var(--rule)}
.nem-extra summary{padding-inline:6px;min-height:48px}
.nem-extra :focus-visible{outline-offset:-2px}
.nem-extra a:focus-visible{outline-offset:0}
.nem-extra a,.nem-head a,.nem-extra summary,.nem-head summary{touch-action:manipulation}
.nem-head a:active,.nem-extra a:active{opacity:.8}
@media(hover:hover){
  .nem-board:hover .meta,.nem-actions a:not(.nem-play):hover,.nem-updates a:hover{text-decoration-thickness:2px}
  .nem-extra summary:hover,.nem-head summary:hover{color:var(--ink)}
}
@media(prefers-reduced-motion:reduce){.nem-head summary::before,.nem-extra summary::before{transition:none}}
.nem-updates li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 12px;padding:10px 0;border-bottom:1px solid var(--hair)}
.nem-updates a{color:var(--action-text);text-underline-offset:3px;line-height:44px}
.nem-updates li:has(a){padding-top:2px;row-gap:0}
.nem-updates a+time{align-self:center}
.nem-updates li>:first-child{max-width:min(100%,42ch);justify-self:start}
.nem-updates time{white-space:nowrap}
.nem-updates li>:first-child,.nem-board .meta{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.nem-updates .meta{grid-column:1/-1}
@media(max-width:580px){
  /* On a phone the head is one column in this order: board, Practice, then the plan in words. */
  .nem-head{grid-template-columns:minmax(0,1fr);gap:0;--board-size:100%}
  .nem-head>div,.nem-head .nem-example,.nem-head .nem-actions{display:contents}
  .nem-head .nem-board{order:1;margin-top:8px}
  .nem-head .nem-practice{order:2;margin-top:12px}
  .nem-head h1{order:3;margin:20px 0 8px}
  .nem-head :is(.nem-caption,.nem-answer){order:4;margin:0 0 8px}
  .nem-head .nem-counter{order:5}
  .nem-head .nem-evidence{order:6;margin-top:8px}
  .nem-head .nem-play{order:7;justify-self:start;margin-top:16px}
  .nem-plans li{column-gap:12px}.nem-plans h2{font-size:var(--t-body)}
}
@media(max-width:440px){
  .nem-plans li{grid-template-columns:minmax(0,1fr)}
  .nem-plans .nem-example{display:contents;--board-size:16rem}
  .nem-plans .nem-board{order:1;margin-top:8px}
  .nem-plans .nem-actions{order:2}
  .nem-plans :is(.nem-caption,.nem-answer){order:3}
  .nem-plans .nem-counter{order:4}
}
summary{cursor:pointer;min-height:44px;display:flex;align-items:center;gap:10px;color:var(--ink-2);font-weight:var(--w-medium);list-style:none}
summary::-webkit-details-marker{display:none}
summary::before{content:"";width:7px;height:7px;flex:none;border-right:1.6px solid currentColor;border-bottom:1.6px solid currentColor;transform:rotate(-45deg);transition:transform 250ms var(--ease-out)}
details[open]>summary::before{transform:rotate(45deg)}
details.proof{margin-top:96px;border-top:1px solid var(--rule);padding-top:6px;color:var(--ink-2)}
details.proof h2{margin:16px 0 8px;font-size:var(--t-ui);color:var(--ink)}
details.proof ul li,details.proof .timeline li{padding:.35rem 0;border-bottom:1px solid var(--hair)}
.block{margin-top:56px}
section.block>h2{font-size:var(--t-title);font-weight:var(--w-medium);letter-spacing:-.02em;border-top:1px solid var(--rule);padding-top:18px;margin-bottom:14px}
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
${vocab.winChance} ${Math.round(moment.beforeWin)}% → ${Math.round(moment.afterWin)}%
${moment.bestSan ? `<br>${gradeName.best} · ${escapeHtml(moment.bestSan)}` : ""}</p></div>`;
}

const labels = {
  poll: "Checked Chess.com",
  reviewCommitted: "Game checked",
  nemesisCommit: "Nemesis updated",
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
  if (!review) return page(vocab.mistakes, player, "<p>No imported game found. Your games will appear here after import.</p>");

  const recent = await bank.getTimeline({ limit: 500 });
  // Poll rows are account-wide. Match the first import timestamp exactly.
  const poll = recent.find((row) => row.step === "poll" && row.at === review.game.importedAt);
  const moment = review.moments.reduce<MomentRecord | undefined>(
    (best, item) => !best || item.drop > best.drop ? item : best, undefined);
  const rows = [...(poll ? [poll] : []), ...review.timeline];
  const completed = review.review?.phase === "completed" || review.review?.phase === "nemesis_pending";
  const when = `${review.game.opponent ? `vs ${escapeHtml(review.game.opponent)} · ` : ""}${new Date(review.game.playedAt * 1000).toISOString().slice(0, 10)}`;
  return page(vocab.mistakes, player, `
    ${review.insights?.length ? `<section class="block"><h2>Takeaways</h2><ul class="takeaways">${review.insights.map((insight) =>
      `<li><strong>${escapeHtml(insightLabel[insight.kind] ?? "Takeaway")}</strong> · ${escapeHtml(takeawayText(insight.explanation))}</li>`
    ).join("")}</ul></section>` : ""}
    <section class="block"><h2>${moment ? vocab.mistake : completed ? "No mistakes recorded" : "Waiting to check"}</h2>
    ${moment ? board(moment, review.game.color) : completed ? "<p>No mistakes found in this game.</p>"
      : "<p>Chess Sense is still checking this game.</p>"}</section>
    ${moment?.evidence?.explanation?.map((sentence) => `<p>${escapeHtml(sentence)}</p>`).join("") ?? ""}
    <details class="proof"><summary>Import history</summary>
      <p class="meta"><code>${escapeHtml(review.game.gameId)}</code></p>
      ${review.game.nemesisCommit ? `<p class="meta">Opponent profile <code title="${escapeHtml(review.game.nemesisCommit)}">${escapeHtml(review.game.nemesisCommit.slice(0, 8))}</code></p>` : ""}
      ${rows.length ? `<ol class="timeline">${rows.map(timelineRow).join("")}</ol>` : "<p>No events recorded yet.</p>"}
      ${poll ? "" : "<p class='meta'>Matching archive poll row unavailable.</p>"}
    </details>`, `<header class="view-head hero"><p class="context">${escapeHtml(player)} · ${when}</p><h1>${vocab.mistakes}</h1></header>`);
}

const playLink = '<a class="nem-play" href="/rematch" target="_top">Play Nemesis</a>';

function practiceLink(moment: MomentRecord) {
  return moment.momentId && isTrainableMoment(moment)
    ? `<a class="nem-practice" href="/drills?moment=${encodeURIComponent(moment.momentId)}" target="_top">${vocab.practiceThis} position</a>` : "";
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

const pieceName = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

// Describe only a legal reply from the saved review. A missed move belongs to the player
// and stays out of the rematch preview, where it could give away a practice answer.
function exampleReply(chess: Chess, threat: string) {
  const after = new Chess(chess.fen());
  const move = after.move(threat);
  if (after.isCheckmate()) return { caption: `${move.san} would be checkmate.` };
  // A fork can hit more than two pieces. Name the most valuable targets first.
  const priority = "kqrbnp";
  const [first, second] = after.board().flat().flatMap(piece => piece && piece.color !== move.color &&
    after.attackers(piece.square, move.color).includes(move.to) ? [piece] : [])
    .sort((a, b) => priority.indexOf(a.type) - priority.indexOf(b.type));
  const target = (piece: NonNullable<typeof first>) => `${pieceName[piece.type]} on ${piece.square}`;
  if (first && second && (!move.captured || priority.indexOf(first.type) <= priority.indexOf(move.captured))) {
    return { caption: `${move.san} would fork your ${target(first)} and ${target(second)}.`, targets: [first.square, second.square] };
  }
  if (move.captured) {
    const square = move.isEnPassant() ? move.to[0]! + move.from[1] : move.to;
    return { caption: `${move.san} would take your ${pieceName[move.captured]} on ${square}.` };
  }
  if (first) return { caption: `${move.san} would attack your ${target(first)}.` };
  if (after.inCheck()) return { caption: `${move.san} would give check.` };
  return { caption: `Possible reply · ${move.san}` };
}

function exampleBoard({ chess, color, gameId, opponent, moveNumber, arrow, ply, hash }: Example): string {
  const ranks = chess.board();
  if (color === "black") ranks.reverse().forEach((rank) => rank.reverse());
  const flipped = color === "black";
  const path = arrow && buildArrow(pos(arrow.slice(0, 2), flipped), pos(arrow.slice(2, 4), flipped), false, .16);
  const mark = path ? `<svg viewBox="0 0 8 8" aria-hidden="true"><path fill="currentColor" d="${path.d}"/></svg>` : "";
  const threat = chess.turn() !== color[0] ? arrow : undefined;
  const reply = threat ? exampleReply(chess, threat) : undefined;
  const played = chess.history({ verbose: true }).at(-1);
  const turn = chess.turn() === "w" ? "White" : "Black";
  // The opening diagram may be one ply beyond the player's linked analysis move.
  const context = played ? `Move ${moveNumber} · You played <strong>${escapeHtml(played.san)}</strong>`
    : `Move ${chess.moveNumber()} · ${turn} to play`;
  const label = opponent ? `${vocab.lesson} vs ${opponent}` : vocab.lesson;
  const arrowText = arrow ? `arrow from ${arrow.slice(0, 2)} to ${arrow.slice(2, 4)}` : "";
  let answer = "";
  if (arrow && !threat) {
    const move = new Chess(chess.fen()).move(arrow);
    const action = move.isEnPassant() ? "captures en passant on" : move.captured ? `takes the ${pieceName[move.captured]} on` : "moves to";
    answer = `<details class="nem-answer"><summary><span class="nem-show">Show best move</span><span class="nem-hide">Hide best move</span></summary>
      <strong title="${arrowText}">${move.san}</strong> · Your ${pieceName[move.piece]} from ${move.from} ${action} ${move.to}.</details>`;
  }
  return `<div class="nem-example"><a class="nem-board" data-fen="${escapeHtml(chess.fen())}" data-color="${color}" data-move="${moveNumber}" data-threat="${threat ?? ""}" href="${analysisLink(gameId, ply, hash)}" target="_top">
    <span class="nem-move">${context}</span><span class="meta">${escapeHtml(label)}</span>
    <div class="board" role="img" aria-label="Game position, ${color} at the bottom, ${turn} to play${threat ? ", " + arrowText : ""}">
      ${ranks.flatMap((rank, row) => rank.map((piece, column) => {
        const file = "abcdefgh"[color === "white" ? column : 7 - column];
        const rankNumber = color === "white" ? 8 - row : row + 1;
        const marked = piece && reply?.targets?.includes(piece.square);
        return `<span class="square${(row + column) % 2 ? " dark" : ""}${marked ? " nem-target" : ""}">${piece ? `<img alt="" src="/drills/pieces/${piece.color}${piece.type.toUpperCase()}.svg">` : ""}${row === 7 ? `<small>${file}</small>` : ""}${column === 0 ? `<small class="rank">${rankNumber}</small>` : ""}</span>`;
      })).join("")}${mark}
    </div></a>${reply ? `<span class="nem-caption">${escapeHtml(reply.caption)}</span>` : ""}${answer}</div>`;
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
  if (key === "fork") return "You allowed a fork.";
  if (key === "missed-fork") return "You missed a fork.";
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

export async function renderNemesis(client: Client<ChessRegistry>, player: string, training?: Focus) {
  const nemesis = client.nemesis.get([player]);
  const history = await nemesis.log(5).catch(emptyIfActorMissing) ?? [];
  const tip = history[0];
  const title = "Nemesis profile";
  const bank = client.mistakeBank.get([player]);
  const [weaknesses, committed, listed] = await Promise.all([
    tip ? nemesis.readFile("weaknesses.json", tip.oid).then(parseFile<NemesisWeaknesses>) : null,
    tip ? nemesis.readFile("style.json", tip.oid).then(parseFile<NemesisStyle>) : null,
    bank.listGames({ limit: 300 }).catch(emptyIfActorMissing),
  ]);
  const { style, openingSource, patternSource } = practiceStyle(resolveMatchStyle({
    style: committed, weaknesses, bankGames: listed?.games.slice(0, 60) ?? [],
  }), training);
  if (!tip && !training && !style.openingTargets?.length) return page(title, player, "", `<header class="nem-head hero"><div><h1>${title}</h1>
    <p class="context">After we check your first game, you’ll see what Nemesis learned.</p>
    <div class="nem-actions">${playLink}</div></div></header>`);

  const patterns = Object.values(weaknesses?.patterns ?? {});
  const reviews = new Map<string, ReturnType<ReturnType<typeof client.mistakeBank.get>["getReview"]>>();
  const reviewFor = (gameId: string) => {
    const review = reviews.get(gameId) ?? bank.getReview({ gameId }).catch(emptyIfActorMissing);
    reviews.set(gameId, review);
    return review;
  };
  const plans = new Map<string, Exploit[]>();
  for (const target of style.targetPatterns) {
    const key = target.exploit;
    if (!key || !Object.hasOwn(planCopy, key)) continue;
    const text = planCopy[key];
    plans.set(text, [...new Set([...(plans.get(text) ?? []), key])]);
  }

  // Keep the example pool aligned with the loss picker.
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
    const plan = { ...openingCopy(opening.behavior || `Replay the early moves from your ${opening.name} games as ${opening.color}`), practice: "", board: "" };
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
  const symbol = planSymbol(firstKey ?? "opening", focus);
  const label = training ? vocab.nemesisPlan + " · " + focusName[training]
    : first ? vocab.nemesisPlan + " · " + symbolLabel[symbol] : "Latest profile";
  const rows = await Promise.all(history.map(async (commit, index) => {
    const gameId = /^Nemesis-Game: (.+)$/m.exec(commit.message)?.[1]?.trim() || (index === 0 ? weaknesses?.lastGameId : null);
    if (!gameId) return "";
    const review = await reviewFor(gameId);
    if (!review) return "";
    const { game, moments } = review;
    const date = new Date(game.playedAt * 1000);
    const notes = new Map<string, MomentRecord>();
    for (const moment of moments) {
      const note = mistakeCopy(moment, momentExploit({ ...game, ...moment }));
      if (note && !notes.has(note)) notes.set(note, moment);
      if (notes.size === 2) break;
    }
    const firstMoment = notes.values().next().value;
    const detail = [...notes].map(([note, moment]) => `Move ${moment.moveNumber} · ${note}`).join(" ");
    const name = game.opponent ? `vs ${escapeHtml(game.opponent)}` : "Game";
    const label = analysisGames.has(gameId) ? `<a href="${analysisLink(gameId, firstMoment?.ply, game.pgnHash)}" target="_top">${name}</a>` : `<span>${name}</span>`;
    return `<li>${label}
      <time datetime="${date.toISOString().slice(0, 10)}">${shortDay.format(date)}</time>
      <p class="meta">${escapeHtml(detail) || (moments.length ? "Recorded mistakes from this game." : "Added this game to its history.")}</p></li>`;
  }));
  const list = (items: typeof entries) => `<ul class="nem-plans">${items.map(({ text, board, counter, practice }) =>
    `<li><h2>${escapeHtml(text)}</h2>${board}<p class="nem-counter">${escapeHtml(counter)}</p>
      ${practice ? `<div class="nem-actions">${practice}</div>` : ""}</li>`).join("")}</ul>`;
  const count = weaknesses?.gamesAnalyzed ?? 0;
  const recent = weaknesses?.recentGames ?? [];
  const evidence = firstKey ? style.targetPatterns.find(t => t.exploit === firstKey) : style.openingTargets?.[0];
  const source = firstKey ? patternSource : openingSource;
  const seen = evidence?.gamesSeen;
  const total = Number.isSafeInteger(count) && count > 0 ? `${count.toLocaleString("en")} ${count === 1 ? "game" : "games"} checked` : "";
  // Only name a denominator when the recorded pattern can be verified in that window.
  const comparable = firstKey && source === "commit" && seen && recent.length <= count &&
    recent.every(game => game.exploits) &&
    recent.filter(game => game.exploits?.some(([key]) => key === firstKey)).length === seen;
  const summary = comparable
    ? recent.length === count ? `Seen in ${seen} of ${count} games checked` : `${total} · Seen in ${seen} of the last ${recent.length}`
    : [planOrigin(seen, source), total].filter(Boolean).join(" · ");
  return page(title, player, `
    ${focus ? `<span data-nemesis-focus data-symbol="${symbol}" hidden>${escapeHtml(focus)}</span>` : ""}
    ${others.length || rows.some(Boolean) ? `<details class="nem-extra">
      <summary>${others.length ? "More plans and recent games" : "What it learned from your last games"}</summary>
      ${others.length ? list(others) : ""}
      ${rows.some(Boolean) ? `<ul class="nem-updates">${rows.join("")}</ul>` : ""}
    </details>` : ""}`,
  `<header class="nem-head hero"><div><p class="context nem-focus">${first ? symbolSvg(symbol) : ""}${escapeHtml(label)}</p>
    <h1>${escapeHtml(first?.text ?? "Your nemesis is learning how you play.")}</h1>
    ${first ? `<p class="nem-counter">${escapeHtml(first.counter)}</p>` : ""}
    ${summary ? `<p class="context nem-evidence">${escapeHtml(summary)}</p>` : ""}
    <div class="nem-actions">${first?.practice ?? ""}${playLink}</div></div>
    ${first?.board ?? ""}</header>`);
}

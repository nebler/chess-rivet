import type { Focus } from "../../domain/study.ts";
import { practiceStyle, resolveMatchStyle } from "../../actors/match/style.ts";
import { readFileSync } from "node:fs";
import { Chess } from "chess.js";
import type { Client } from "rivetkit";
import type { Color, GameRecord, MomentRecord, TimelineRecord } from "../../domain/types.ts";
import type { NemesisStyle, NemesisWeaknesses } from "../../actors/nemesis/update.ts";
import { behaviors, exploitFor, momentExploit, type Exploit, type OpeningTarget } from "../../bot/strategy.ts";
import { gradeName, vocab } from "../../web/vocab.ts";
import { insightLabel, momentLabel, takeawayText } from "../../web/games/copy.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import { counters, openingCopy, planCopy } from "../../web/rematch/planCopy.ts";
import { planSymbol } from "../../web/symbols.ts";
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
:root{--font:"Figtree","Helvetica Neue",Arial,system-ui,sans-serif;--ease-out:cubic-bezier(.23,1,.32,1)}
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
/* The hero panel: text tokens follow the panel. */
.hero{--ink:var(--panel-ink);--ink-2:var(--panel-ink-2);--ink-3:var(--panel-ink-2);--rule:var(--panel-rule);--hair:var(--panel-rule);
background:var(--panel);color:var(--panel-ink);border-radius:var(--r);padding:48px}
.view-head h1{font-size:var(--t-title);font-weight:var(--w-bold);line-height:1;letter-spacing:-.045em;margin-top:10px;text-wrap:balance}
.view-head .context{margin-top:0}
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
@media(max-width:860px){.view-head.hero{padding:24px 16px}}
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

function parseFile<T>(content: string | null): T | null {
  try { return content ? JSON.parse(content) as T : null; }
  catch { return null; }
}

type Example = { chess: Chess; color: Color; gameId: string; ply: number; hash: string; moveNumber: number; arrow?: string; caption?: string };

function analysisLink(gameId: string, ply: number, hash: string): string {
  return `/analysis?game=${encodeURIComponent(gameId)}&amp;view=moment&amp;ply=${ply}&amp;hash=${encodeURIComponent(hash)}`;
}

const pieceName = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

// Say what a legal reply from the saved review would do.
function replyText(chess: Chess, threat: string, key: Exploit) {
  const after = new Chess(chess.fen());
  const move = after.move(threat);
  if (after.isCheckmate()) return `${move.san} would be checkmate.`;
  // A fork can hit more than two pieces. Name the most valuable targets first.
  const priority = "kqrbnp";
  const [first, second] = after.board().flat().flatMap(piece => piece && piece.color !== move.color &&
    after.attackers(piece.square, move.color).includes(move.to) ? [piece] : [])
    .sort((a, b) => priority.indexOf(a.type) - priority.indexOf(b.type));
  const target = (piece: NonNullable<typeof first>) => `${pieceName[piece.type]} on ${piece.square}`;
  // Taking a loose piece is the point of its own plan, also when the capture attacks more.
  const loose = move.captured && (key === "hangingPiece" || key === "hung-material");
  if (first && second && !loose && (!move.captured || priority.indexOf(first.type) <= priority.indexOf(move.captured))) {
    return `${move.san} would fork your ${target(first)} and ${target(second)}.`;
  }
  if (move.captured) {
    const square = move.isEnPassant() ? move.to[0]! + move.from[1] : move.to;
    return `${move.san} would take your ${pieceName[move.captured]} on ${square}.`;
  }
  if (first) return `${move.san} would attack your ${target(first)}.`;
  if (after.inCheck()) return `${move.san} would give check.`;
  return `Possible reply · ${move.san}`;
}

// A missed move belongs to the player: ask for it, never show it.
const missedQuestion: Partial<Record<Exploit, string>> = {
  "missed-capture": "It was your move here. What could you take?",
  "missed-fork": "It was your move here. Where is the fork?",
};
const captionFor = ({ chess, color, arrow }: Pick<Example, "chess" | "arrow" | "color">, key: Exploit) =>
  arrow && chess.turn() !== color[0] ? replyText(chess, arrow, key) : missedQuestion[key] ?? "";

/** The position the Nemesis page shows before a game. It reads the data attributes and draws its own board. */
function exampleLink({ chess, color, gameId, moveNumber, arrow, ply, hash, caption = "" }: Example): string {
  return `<a data-nemesis-example data-fen="${escapeHtml(chess.fen())}" data-color="${color}" data-move="${moveNumber}" data-threat="${arrow && chess.turn() !== color[0] ? arrow : ""}" href="${analysisLink(gameId, ply, hash)}">${escapeHtml(caption)}</a>`;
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
    return { chess: new Chess(last.after), ply, hash: game.pgnHash, color: game.color, gameId: game.gameId,
      moveNumber: Number(moves[ply]!.before.split(" ")[5]) };
  } catch { return null; }
}

/** What Nemesis plans to do next, read by the Nemesis page (src/web/nemesis.ts). */
export async function renderNemesis(client: Client<ChessRegistry>, player: string, training?: Focus) {
  const nemesis = client.nemesis.get([player]);
  const [tip] = await nemesis.log(1).catch(emptyIfActorMissing) ?? [];
  const bank = client.mistakeBank.get([player]);
  const [weaknesses, committed, listed] = await Promise.all([
    tip ? nemesis.readFile("weaknesses.json", tip.oid).then(parseFile<NemesisWeaknesses>) : null,
    tip ? nemesis.readFile("style.json", tip.oid).then(parseFile<NemesisStyle>) : null,
    bank.listGames({ limit: 300 }).catch(emptyIfActorMissing),
  ]);
  const { style } = practiceStyle(resolveMatchStyle({
    style: committed, weaknesses, bankGames: listed?.games.slice(0, 60) ?? [],
  }), training);

  // Lessons open losses only.
  const losses = new Set(listed?.games.filter((game) => game.result === "loss").map((game) => game.gameId));
  const known = style.targetPatterns.flatMap(({ exploit }) => exploit && Object.hasOwn(planCopy, exploit) ? [exploit] : []);
  const [first] = known;
  if (first) {
    const text = planCopy[first];
    // Two weaknesses can lead to the same plan. Either can give the example.
    const keys = known.filter((key) => planCopy[key] === text);
    return planPage(planSymbol(first, behaviors[first]), text, counters[first], await patternExample(keys));
  }
  const opening = style.openingTargets?.[0];
  if (!opening) return document("<p>No plan yet. It comes with your first checked game.</p>");
  const { text, counter } = openingCopy(opening.behavior || `Replay the early moves from your ${opening.name} games as ${opening.color}`);
  return planPage(planSymbol("opening", opening.behavior), text, counter, await openingExample(opening));

  // The app draws the plan itself, so this page is only its words and data.
  function document(body: string) {
    return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Nemesis plan</title><main>${body}</main></html>`;
  }
  function planPage(symbol: string, plan: string, counter: string, example: Example | null) {
    return document(`<p data-nemesis-plan data-symbol="${symbol}">${escapeHtml(plan)}</p>
      <p data-nemesis-counter>${escapeHtml(counter)}</p>${example ? exampleLink(example) : ""}`);
  }

  async function patternExample(keys: Exploit[]): Promise<Example | null> {
    const candidates = new Set((weaknesses?.recentGames ?? []).filter((game) => game.exploits?.some(([key]) => keys.includes(key))).map((game) => game.gameId));
    for (const pattern of Object.values(weaknesses?.patterns ?? {})) {
      const motif = pattern.patternKey.split(":").at(-1);
      if ([exploitFor(pattern.kind, motif), exploitFor(pattern.kind, motif, "attack")].some((key) => key && keys.includes(key))) {
        for (const example of [...pattern.recent].reverse()) candidates.add(example.gameId);
      }
    }
    let fallback: Example | null = null;
    let looked = 0;
    for (const gameId of candidates) {
      if (!losses.has(gameId)) continue;
      if (fallback && looked >= 8) break;
      looked++;
      const review = await bank.getReview({ gameId }).catch(emptyIfActorMissing);
      if (!review) continue;
      for (const moment of review.moments) {
        const key = keys.includes("time-pressure")
          ? review.insights?.some((insight) => insight.ply === moment.ply && (insight.kind === "time-pressure" || insight.kind === "too-fast")) ? "time-pressure" : undefined
          : momentExploit({ ...review.game, ...moment });
        if (!key || !keys.includes(key)) continue;
        // A move that let them checkmate teaches that first, not this plan.
        if (key !== "allowed-mate" && key !== "time-pressure" &&
          (moment.kind === "allowed-mate" || (moment.evidence?.mateAfter ?? 0) < 0)) continue;
        const position = examplePosition(moment, key);
        if (!position) continue;
        const example = { ...position, gameId, ply: moment.ply, hash: review.game.pgnHash, color: review.game.color,
          moveNumber: moment.moveNumber, caption: captionFor({ ...position, color: review.game.color }, key) };
        // The best example is one its lesson can practice: there the mistake really cost something.
        if (isTrainableMoment(moment)) return example;
        fallback ??= example;
      }
    }
    return fallback;
  }

  async function openingExample(target: OpeningTarget): Promise<Example | null> {
    for (const { gameId, opening: sample } of weaknesses?.recentGames ?? []) {
      if (!losses.has(gameId) || !sample || sample.color !== target.color || !(sample.lost || sample.missedInOpening)
        || sample.moves.join(" ") !== target.moves.join(" ")) continue;
      const review = await bank.getReview({ gameId }).catch(emptyIfActorMissing);
      const position = review && openingPosition(review.game, target);
      if (position) return position;
    }
    return null;
  }
}

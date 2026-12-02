import { Chess } from "chess.js";
import type { Client } from "rivetkit";
import type { Color, MomentRecord, TimelineRecord } from "../../domain/types.ts";
import type { NemesisOpenings, NemesisStyle, NemesisWeaknesses, PatternStats } from "../../actors/nemesis/update.ts";
import { insightLabel } from "../../web/games/copy.ts";
import type { ChessRegistry } from "../../registry.ts";

const profileFiles = ["weaknesses.json", "openings.json", "style.json", "README.md"];

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

function page(title: string, player: string, body: string): string {
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
:root{color-scheme:dark;--ground:#1c1c19;--text:#f5f2e9;--muted:#bbb8ae;--line:#464640;--accent:#f5d875;--code:#141412}
@media(prefers-color-scheme:light){:root{color-scheme:light;--ground:#fffdfa;--text:#25231e;--muted:#60594e;--line:#ded8ce;--accent:#83470b;--code:#f7f5ef}}
*{box-sizing:border-box}
body{margin:0;background:var(--ground);color:var(--text);font:15px/1.5 "Avenir Next","Segoe UI",sans-serif}
main{width:min(100%,54rem);margin:auto;padding:clamp(1rem,4vw,2rem);overflow-wrap:anywhere}
h1,h2,h3,p{margin:0} h1{font:700 clamp(1.55rem,4vw,2rem)/1.16 Georgia,serif;margin:3px 0 16px}
h2{font-size:1.13rem} h3{font-size:1rem} p+p{margin-top:.65rem}
section,details.proof{border-top:1px solid var(--line);margin-top:16px;padding-top:16px}
section>h2{margin-bottom:8px} main>.strategy{margin-top:19px;padding:14px 0 0} .strategy li p{margin:2px 0 0} ol,ul{padding-left:1.3rem;margin-block:.6rem} li+li{margin-top:.5rem}
pre{max-height:14rem;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--code);padding:.8rem;border:1px solid var(--line);border-radius:6px}
code,time{font-variant-numeric:tabular-nums} summary{cursor:pointer;min-height:32px}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.meta,time{color:var(--muted);font-size:.875rem}
.timeline li{padding:.35rem 0;border-bottom:1px solid var(--line)}
.position{display:flex;flex-wrap:wrap;gap:1rem;align-items:center;margin-bottom:1rem}
.board{flex:none;display:grid;grid-template-columns:repeat(8,1fr);width:min(100%,18rem);border-radius:6px;overflow:hidden}
.square{aspect-ratio:1;display:grid;place-items:center;background:#ead6b6}
.square{color:#151411;font:clamp(1rem,5vw,1.8rem)/1 Georgia,serif}
.dark{background:#ac805b}.move{box-shadow:inset 0 0 0 3px #8a460c}
.proof details{margin-top:.65rem}
</style>
<main><div class="meta">${escapeHtml(player)}</div><h1>${title}</h1>${body}</main></html>`;
}

function board(moment: MomentRecord, color: Color): string {
  let ranks: ReturnType<Chess["board"]>;
  try { ranks = new Chess(moment.fen).board(); }
  catch { return "<p>This position is unavailable.</p>"; }
  const oriented = color === "black" ? ranks.reverse().map((rank) => rank.reverse()) : ranks;
  const pieces = { p: "♟", n: "♞", b: "♝", r: "♜", q: "♛", k: "♚" };
  const whitePieces = { p: "♙", n: "♘", b: "♗", r: "♖", q: "♕", k: "♔" };
  const moveSquares = [moment.playedUci.slice(0, 2), moment.playedUci.slice(2, 4)];
  return `<div class="position"><div class="board" role="img" aria-label="Position before the move, ${color} at the bottom">${oriented.flatMap((rank, row) =>
    rank.map((piece, column) => {
      const file = color === "white" ? column : 7 - column;
      const number = color === "white" ? 8 - row : row + 1;
      const square = `${"abcdefgh"[file]}${number}`;
      const classes = ["square", (row + column) % 2 ? "dark" : "", moveSquares.includes(square) ? "move" : ""];
      return `<span aria-hidden="true" class="${classes.join(" ")}">${piece ? (piece.color === "w" ? whitePieces : pieces)[piece.type] : ""}</span>`;
    })
  ).join("")}</div><p><strong>Played ${escapeHtml(moment.playedSan)}</strong><br>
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
  return page("Game review", player,
    `<p class="meta">${review.game.opponent ? `vs ${escapeHtml(review.game.opponent)} · ` : ""}${new Date(review.game.playedAt * 1000).toISOString().slice(0, 10)}</p>
    ${review.insights?.length ? `<section><h2>Takeaways</h2><ul>${review.insights.map((insight) =>
      `<li><strong>${escapeHtml(insightLabel[insight.kind] ?? "Takeaway")}</strong> · ${escapeHtml(insight.explanation)}</li>`
    ).join("")}</ul></section>` : ""}
    <section><h2>${moment ? "Turning point" : completed ? "No mistakes recorded" : "Review pending"}</h2>
    ${moment ? board(moment, review.game.color) : completed ? "<p>The review found no moments to save from this game.</p>"
      : "<p>Chess Rivet is still reviewing this game.</p>"}</section>
    ${moment?.evidence?.explanation?.map((sentence) => `<p>${escapeHtml(sentence)}</p>`).join("") ?? ""}
    <details class="proof"><summary>Import and review timeline</summary>
      <p class="meta"><code>${escapeHtml(review.game.gameId)}</code></p>
      ${review.game.nemesisCommit ? `<p class="meta">Opponent profile <code title="${escapeHtml(review.game.nemesisCommit)}">${escapeHtml(review.game.nemesisCommit.slice(0, 8))}</code></p>` : ""}
      ${rows.length ? `<ol class="timeline">${rows.map(timelineRow).join("")}</ol>` : "<p>No events recorded yet.</p>"}
      ${poll ? "" : "<p class='meta'>Matching archive poll row unavailable.</p>"}
    </details>`);
}

const patternNames: Readonly<Record<string, string>> = {
  "missed-threat": "Missed threats", "thrown-win": "Lost winning positions", "blunder": "Blunders",
  "hung-material": "Hanging pieces", "allowed-mate": "Allowed mates", "missed-mate": "Missed mates",
};

function patternName(pattern: Pick<PatternStats, "patternKey" | "kind">): string {
  const motif = pattern.patternKey.split(":").at(-1) ?? pattern.kind;
  return patternNames[motif] ?? motif.replace(/([a-z])([A-Z0-9])/g, "$1 $2")
    .replace(/[-_]/g, " ").replace(/^./, (c) => c.toUpperCase());
}

function parseFile<T>(content: string | null | undefined): T | null {
  try { return content ? JSON.parse(content) as T : null; }
  catch { return null; }
}

function preview(content: string | null): string {
  const limit = 12_000;
  if (content === null) return "<pre>(absent)</pre>";
  return `<pre tabindex="0">${escapeHtml(content.slice(0, limit))}</pre>${content.length > limit
    ? `<p class="meta">Showing ${limit.toLocaleString("en")} of ${content.length.toLocaleString("en")} characters. The full file is in the Git repository.</p>` : ""}`;
}


export async function renderNemesis(client: Client<ChessRegistry>, player: string) {
  const nemesis = client.nemesis.get([player]);
  const history = await nemesis.log(8).catch(emptyIfActorMissing) ?? [];
  const tip = history[0];
  const title = "How your nemesis changed";
  if (!tip) return page(title, player, "<p>No profile commits yet. After your first game review, you’ll see what your nemesis learned.</p>");
  const parent = tip.parents[0];
  const [files, changes] = await Promise.all([
    Promise.all(profileFiles.map(async (path) => ({ path, content: await nemesis.readFile(path, tip.oid) }))),
    parent ? nemesis.diff(parent, tip.oid) : Promise.resolve([]),
  ]);
  const prior = new Map(await Promise.all(changes.filter(({ path }) => profileFiles.includes(path))
    .map(async ({ path, status }) => [path, status === "added" ? null : await nemesis.readFile(path, parent)] as const)));
  const current = new Map(files.map(({ path, content }) => [path, content]));
  const before = (path: string) => parent ? (prior.has(path) ? prior.get(path) : current.get(path)) : null;
  const weaknesses = parseFile<NemesisWeaknesses>(current.get("weaknesses.json"));
  const gameId = /^Nemesis-Game: (.+)$/m.exec(tip.message)?.[1]?.trim() || weaknesses?.lastGameId;
  const oldWeaknesses = parseFile<NemesisWeaknesses>(before("weaknesses.json"));
  const style = parseFile<NemesisStyle>(current.get("style.json"));
  const oldStyle = parseFile<NemesisStyle>(before("style.json"));
  const openings = parseFile<NemesisOpenings>(current.get("openings.json"));
  const oldOpenings = parseFile<NemesisOpenings>(before("openings.json"));
  const updatedPatterns = Object.entries(weaknesses?.patterns ?? {}).map(([key, pattern]) => ({
    pattern,
    delta: pattern.count - (oldWeaknesses?.patterns?.[key]?.count ?? 0),
  })).filter(({ delta }) => delta !== 0).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  const updatedOpenings = (["white", "black"] as const).flatMap((color) =>
    Object.entries(openings?.[color] ?? {}).flatMap(([name, line]) =>
      name && name.toLowerCase() !== "unknown" && (line.games !== (oldOpenings?.[color]?.[name]?.games ?? 0)
        || line.moments !== (oldOpenings?.[color]?.[name]?.moments ?? 0))
        ? [{ color, name, line }] : []));
  const targets = style?.targetPatterns ?? [];
  const openingTargets = style?.openingTargets ?? [];
  const top = targets[0];
  const priorTargets = new Set(oldStyle?.targetPatterns?.map((pattern) => pattern.patternKey));
  const proof = parent ? `<ul>${changes.slice(0, 16).map(({ path, status }) =>
    `<li><code>${escapeHtml(path)}</code> · ${status}</li>`).join("")}</ul>
    ${changes.length > 16 ? `<p class="meta">${changes.length - 16} more changes in Git.</p>` : ""}` :
    "<p>First commit. The profile files were created here.</p>";
  return page(title, player, `
    <p class="meta">${weaknesses ? `${weaknesses.gamesAnalyzed.toLocaleString("en")} games reviewed` : "Nemesis profile"}
      ${style ? ` · Generation ${style.generation}` : ""}</p>
    <section class="strategy"><h2>How your nemesis will try to beat you</h2>
      ${top || openingTargets[0] ? `<span data-nemesis-focus hidden>${escapeHtml(top ? top.behavior ?? patternName(top) : openingTargets[0]!.behavior)}</span>` : ""}
      ${targets.length || openingTargets.length ? `<ul>${targets.slice(0, 5).map((target) =>
        `<li><strong>${escapeHtml(target.behavior ?? patternName(target))}</strong>
        <p class="meta">Seen in ${target.gamesSeen} recent ${target.gamesSeen === 1 ? "game" : "games"}${priorTargets.has(target.patternKey) ? "" : " · New target"}</p></li>`).join("")}
        ${openingTargets.slice(0, 3).map((target) =>
        `<li><strong>${escapeHtml(target.behavior)}</strong><p class="meta">Seen in ${target.gamesSeen} recent games</p></li>`).join("")}</ul>`
        : "<p>As you review more games, your recurring mistakes will shape what your nemesis plays for.</p>"}
    </section>
    <section><h2>Latest game</h2>
      ${updatedPatterns.length ? `<ul>${updatedPatterns.slice(0, 6).map(({ pattern, delta }) => {
        const example = gameId && delta > 0 ? pattern.recent.find((move) => move.gameId === gameId) : undefined;
        return `<li><strong>${escapeHtml(patternName(pattern))}</strong> · ${pattern.count} recorded (${delta > 0 ? "+" : ""}${delta})
        ${example ? ` · Move ${example.moveNumber}, ${escapeHtml(example.playedSan)}` : ""}</li>`;
      }).join("")}</ul>`
        : "<p>The latest profile update recorded no new mistake patterns.</p>"}
      ${updatedOpenings.length ? `<ul>${updatedOpenings.slice(0, 4).map(({ color, name, line }) => `<li>${escapeHtml(name)} as ${color}
        · ${line.wins} won, ${line.draws} drawn, ${line.losses} lost</li>`).join("")}</ul>` : ""}
    </section>
    <details class="proof"><summary>Git proof · <code title="${escapeHtml(tip.oid)}">${escapeHtml(tip.oid.slice(0, 8))}</code></summary>
      <h2>Latest diff</h2>${proof}
      <h2>Commit history</h2><pre tabindex="0">${history.slice(0, 8).map(({ oid, message }) =>
        escapeHtml(`${oid.slice(0, 8)} ${message.split("\n")[0]?.slice(0, 240) ?? ""}`)).join("\n")}</pre>
      ${files.map(({ path, content }) => `<details><summary>${path}</summary>
        ${prior.has(path) ? `<h3>Before</h3>${preview(prior.get(path) ?? null)}<h3>After</h3>` : ""}${preview(content)}</details>`).join("")}
    </details>`);
}

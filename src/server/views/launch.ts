import { Chess } from "chess.js";
import type { Client } from "rivetkit";
import type { Color, MomentRecord, TimelineRecord } from "../../domain/types.ts";
import type { ChessRegistry } from "../../registry.ts";

const profileFiles = ["weaknesses.json", "openings.json", "style.json", "README.md"];

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

function page(title: string, player: string, body: string): string {
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
*{box-sizing:border-box} body{margin:0;background:#f4efe5;color:#202720;font:17px/1.5 system-ui,sans-serif}
main{width:min(55rem,100%);margin:auto;padding:2rem clamp(1rem,5vw,3rem)}
h1{font:700 clamp(2.15rem,6vw,4rem)/1.04 Georgia,serif;margin:.3rem 0 1.4rem}
h2{font:700 1.4rem Georgia,serif} section{border-top:1px solid #bfb9aa;padding:.7rem 0}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#fffaf0;padding:1rem;border-radius:.35rem}
code,time{font-variant-numeric:tabular-nums} li{margin:.5rem 0;overflow-wrap:anywhere}
.position{display:flex;flex-wrap:wrap;gap:1.25rem;align-items:center;margin-bottom:1.5rem}
.board{display:grid;grid-template-columns:repeat(8,1fr);width:min(100%,19rem);border:2px solid #425746}
.square{aspect-ratio:1;display:grid;place-items:center;background:#e6d9bb;font:clamp(1rem,6vw,2rem)/1 Georgia,serif}
.dark{background:#839982}.move{box-shadow:inset 0 0 0 3px #aa501d}
summary{cursor:pointer} .meta{color:#4d5b50} .timeline li{padding:.35rem 0;border-bottom:1px solid #d5cfc0}
</style>
<main><div class="meta">${escapeHtml(player)}</div><h1>${title}</h1>${body}</main></html>`;
}

function board(moment: MomentRecord, color: Color): string {
  const ranks = new Chess(moment.fen).board();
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
Estimated win chance ${moment.beforeWin}% → ${moment.afterWin}%</p></div>`;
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
  if (!review) return page("Actor timeline", player, "<p>No imported game found.</p>");

  const recent = await bank.getTimeline({ limit: 500 });
  // Poll rows are account-wide. Match the first import timestamp exactly.
  const poll = recent.find((row) => row.step === "poll" && row.at === review.game.importedAt);
  const moment = review.moments.reduce<MomentRecord | undefined>(
    (best, item) => !best || item.drop > best.drop ? item : best, undefined);
  const rows = [...(poll ? [poll] : []), ...review.timeline];
  return page("Actor timeline", player,
    `<p class="meta">${escapeHtml(review.game.gameId)} · ${new Date(review.game.playedAt * 1000).toISOString().slice(0, 10)}</p>
    ${moment ? board(moment, review.game.color) : ""}
    <ol class="timeline">${rows.map(timelineRow).join("")}</ol>
    ${poll ? "" : "<p>Matching archive poll row unavailable.</p>"}
    ${review.review?.phase === "completed" ? "" : "<p>Review and publication may still be pending.</p>"}`);
}

export async function renderNemesis(client: Client<ChessRegistry>, player: string) {
  const nemesis = client.nemesis.get([player]);
  const history = await nemesis.log(8).catch(emptyIfActorMissing) ?? [];
  const tip = history[0];
  if (!tip) return page("What my nemesis knows", player, "<p>No profile commits yet.</p>");
  const parent = tip.parents[0];
  const [files, changes] = await Promise.all([
    Promise.all(profileFiles.map(async (path) => ({ path, content: await nemesis.readFile(path, tip.oid) }))),
    parent ? nemesis.diff(parent, tip.oid) : Promise.resolve([]),
  ]);
  const previous = await Promise.all(changes.filter(({ path }) => profileFiles.includes(path))
    .map(async ({ path, status }) => ({
      path, content: status === "added" ? null : await nemesis.readFile(path, parent),
    })));
  const diff = parent ? `<ul>${changes.map(({ path, status }) =>
    `<li><code>${escapeHtml(path)}</code> · ${status}</li>`).join("")}</ul>` :
    "<p>Initial commit. The profile files below are new.</p>";
  return page("What my nemesis knows", player, `
    <section><h2>Latest diff</h2>${diff}${previous.map(({ path, content }) =>
      `<details><summary>${escapeHtml(path)} before and after</summary>
      <pre>${escapeHtml(content ?? "(absent)")}</pre>
      <pre>${escapeHtml(files.find((file) => file.path === path)?.content ?? "(absent)")}</pre></details>`).join("")}</section>
    <section><h2>Commit history</h2><pre>${history.map(({ oid, message }) =>
      escapeHtml(`${oid.slice(0, 8)} ${message.split("\n")[0]}`)).join("\n")}</pre></section>
    ${files.map(({ path, content }) => `<section><h2>${path}</h2><pre>${escapeHtml(content ?? "(absent)")}</pre></section>`).join("")}`);
}

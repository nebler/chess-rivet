import type { OpeningsReply } from "../../domain/opening.ts";
import { ownerJson, type Credentials } from "../games/api.ts";
import { el, link } from "../games/dom.ts";
import { openingUrl, side } from "../openings/words.ts";
import { learnUrl } from "../puzzles/line-lesson.ts";
import { readTimeControl } from "../time-control.ts";

export interface Played { name: string; color: "white" | "black"; games: number; url: string }

/** What the player opens with most: the first of each colour comes before the second of either. */
export function mostPlayed(reply: OpeningsReply | null, count = 3): Played[] {
  if (!reply || "pending" in reply) return [];
  const turn = { white: 0, black: 0 };
  // Played once is no opening of theirs.
  return reply.openings.filter(one => one.games > 1).sort((a, b) => b.games - a.games)
    .map(one => ({ one, turn: turn[one.color]++ })).sort((a, b) => a.turn - b.turn || b.one.games - a.one.games).slice(0, count)
    .map(({ one: { name, color, games, moves } }) => ({ name, color, games, url: learnUrl(moves.map(move => move.uci), color) }));
}

/** The guide to the openings of this player, whatever they are. Before the first games it leads to all of them. */
export function openingsTrack(credentials: Credentials) {
  const shelf = el("div"), note = el("h3", "Learn the first moves of any opening");
  shelf.className = "cs-shelf";
  const row = (piece: string, title: string, small: string, href: string) => {
    const icon = el("img"), node = link("", href);
    icon.alt = "";
    icon.src = "/drills/pieces/" + piece + ".svg";
    node.className = "cs-book";
    node.append(icon, el("div", el("strong", title), el("small", small)));
    return node;
  };
  const all = row("wP", "All openings", "Choose one and learn its moves", openingUrl());
  shelf.append(all);
  const kicker = el("div", "Openings");
  kicker.className = "cs-kicker";
  const copy = el("div", kicker, note), node = el("article", copy, shelf);
  copy.className = "cs-track-copy";
  node.className = "cs-theme-track cs-openings";
  void (async () => {
    let reply: OpeningsReply | null;
    // A long history is read in small steps.
    do { reply = await ownerJson<OpeningsReply>(credentials, "openings?selection=" + readTimeControl(credentials.player)).catch(() => null); }
    while (reply && "pending" in reply && document.contains(node));
    const played = mostPlayed(reply);
    if (!played.length) return;
    note.textContent = "Know the first moves of what you play";
    all.before(...played.map(({ name, color, games, url }) =>
      row((color === "white" ? "w" : "b") + "N", name, `As ${side(color)} · ${games} ${games === 1 ? "game" : "games"} · Learn the moves`, url)));
  })();
  return node;
}

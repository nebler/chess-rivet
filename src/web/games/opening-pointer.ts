import type { OpeningsReply } from "../../domain/opening.ts";
import { workedOn } from "../openings/memory.ts";
import { openingUrl } from "../openings/words.ts";
import { readTimeControl } from "../time-control.ts";
import { ownerJson, type Credentials } from "./api.ts";
import { el, link } from "./dom.ts";

/** One line under the games, and only when one opening is clearly weak: what it costs and where to look at it. */
export async function openingPointer(after: HTMLElement, credentials: Credentials) {
  // While games are still being read the answer is not final, and a list of games can do without it.
  const reply = await ownerJson<OpeningsReply>(credentials, "openings?selection=" + readTimeControl(credentials.player)).catch(() => null);
  if (!reply || "pending" in reply || !after.isConnected) return;
  const weak = reply.openings.filter(o => o.verdict === "weak" && o.leak), state = (o: typeof weak[number]) => workedOn(credentials.player, o);
  const due = weak.find(o => state(o)?.due), one = due ?? weak.find(o => !state(o));
  if (!one) return;
  const text = due ? `Still know the move in the ${one.name}?` : `See where the ${one.name} goes wrong`;
  const line = el("p", link(text, openingUrl(one.id), "review-link"));
  line.className = "opening-pointer";
  after.after(line);
}

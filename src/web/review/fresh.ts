import { ownerJson, type Credentials } from "../games/api.ts";

const key = "chess-rivet:asked:";
let asked: { readonly at: number; readonly answer: Promise<boolean> } | undefined;

/**
 * The server asks Chess.com every five minutes. Somebody who has just lost opens the app at once and would
 * find an older game here, so a visit asks too, at most once a minute. True when there is something new.
 */
export function askForNewGames(credentials: Credentials): Promise<boolean> {
  const name = key + credentials.player, now = Date.now();
  // The app asks when it opens and the list of games waits for the same answer.
  if (asked && now - asked.at < 60_000) return asked.answer;
  try {
    if (now - Number(sessionStorage.getItem(name) ?? 0) < 60_000) return Promise.resolve(false);
    sessionStorage.setItem(name, String(now));
  } catch { /* Storage is off: ask, the server lets only one request through at a time. */ }
  const answer = ownerJson<{ imported?: number; revised?: number }>(credentials, "poll", "POST")
    .then(found => !!(found.imported || found.revised), () => false);
  asked = { at: now, answer };
  return answer;
}

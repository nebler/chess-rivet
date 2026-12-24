import { Effect, Layer, SubscriptionRef } from "effect";
import { BrowserHost } from "effect/ui/html";
import type { Credentials } from "../games/api.ts";
import { openNemesis, type ProfilePreview } from "../nemesis.ts";
import { errorState } from "../ui/state.ts";
import { rematchApp } from "./App.ts";
import { openStudy, recentStudies } from "./studies.ts";

/** Nemesis: the practice game first, then what the nemesis has learned about you, on one page. */
export function openRematch(mount: HTMLElement, credentials: Credentials) {
  const preview = Effect.runSync(SubscriptionRef.make<ProfilePreview>({ weakness: "", symbol: "mistake" }));
  const query = new URLSearchParams(location.search);
  const study = query.get("study");
  if (study) {
    document.querySelector("h1")!.textContent = "Take my turn";
    void openStudy(credentials, mount, study, Number(query.get("line")), (game, matchId, update) => {
      Layer.launch(BrowserHost.mount(rematchApp(credentials, preview, { matchId, update }), {}, game)).pipe(Effect.runFork);
    }).catch(error => {
      mount.replaceChildren(errorState(error), recentStudies(credentials));
    });
    return;
  }
  const game = document.createElement("div");
  const profile = document.createElement("section");
  profile.className = "nemesis-profile";
  profile.id = "profile";
  profile.setAttribute("aria-label", "Nemesis profile");
  // A plan that fails to load says so here, above the game it belongs to; the game still works.
  const notice = document.createElement("div");
  mount.replaceChildren(notice, game, recentStudies(credentials), profile);
  Layer.launch(BrowserHost.mount(rematchApp(credentials, preview), {}, game)).pipe(Effect.runFork);
  // In a session the player has just solved these positions. Then the board only waits for the game.
  const session = !!document.querySelector(".today-bar");
  openNemesis(credentials, profile, value => Effect.runFork(SubscriptionRef.set(preview,
    { ...value, example: session ? null : value.example ?? null, ready: true })), notice);
}

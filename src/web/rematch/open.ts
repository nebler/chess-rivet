import { Effect, Layer, SubscriptionRef } from "effect";
import { BrowserHost } from "effect/ui/html";
import type { Credentials } from "../games/api.ts";
import { watchPlan, type PlanPreview } from "../nemesis.ts";
import { errorState } from "../ui/state.ts";
import { rematchApp } from "./App.ts";
import { badOpening, readOpening } from "./opening.ts";
import { openStudy } from "./studies.ts";

/** Nemesis: one practice game against your own weak spots. */
export function openRematch(mount: HTMLElement, credentials: Credentials) {
  const preview = Effect.runSync(SubscriptionRef.make<PlanPreview>({ weakness: "", symbol: "mistake" }));
  const query = new URLSearchParams(location.search);
  const study = query.get("study");
  if (study) {
    document.querySelector("h1")!.textContent = "Take my turn";
    void openStudy(credentials, mount, study, Number(query.get("line")), (game, matchId, update) => {
      Layer.launch(BrowserHost.mount(rematchApp(credentials, preview, { matchId, update }), {}, game)).pipe(Effect.runFork);
    }).catch(error => {
      mount.replaceChildren(errorState(error));
    });
    return;
  }
  if (query.has("opening")) {
    const chosen = readOpening(query);
    if (!chosen) return mount.replaceChildren(badOpening());
    const game = document.createElement("div");
    mount.replaceChildren(game);
    Layer.launch(BrowserHost.mount(rematchApp(credentials, preview, undefined, chosen), {}, game)).pipe(Effect.runFork);
    return;
  }
  const game = document.createElement("div");
  // A plan that fails to load says so here, above the game it belongs to; the game still works.
  const notice = document.createElement("div");
  mount.replaceChildren(notice, game);
  Layer.launch(BrowserHost.mount(rematchApp(credentials, preview), {}, game)).pipe(Effect.runFork);
  // In a session the player has just solved these positions. Then the board only waits for the game.
  const session = !!document.querySelector(".today-bar");
  watchPlan(credentials, notice, value => Effect.runFork(SubscriptionRef.set(preview,
    { ...value, example: session ? null : value.example ?? null, ready: true })));
}

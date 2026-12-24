import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import type { PlayerProgress } from "../../progress/query.ts";
import { ownerJson, type Credentials } from "../games/api.ts";
import { puzzlesApp } from "./App.ts";

export function openPuzzles(mount: HTMLElement, credentials: Credentials) {
  mount.replaceChildren();
  // Which board is next after a position that was opened on its own. A cold index is read in small steps.
  const queue = async () => {
    let progress;
    do { progress = await ownerJson<PlayerProgress>(credentials, "progress?games=1&weeks=1").catch(() => null); }
    while (progress?.practicePending && mount.isConnected);
    return progress?.ownPractice;
  };
  Layer.launch(BrowserHost.mount(puzzlesApp(credentials, queue), {}, mount)).pipe(Effect.runFork);
}

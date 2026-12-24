import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import type { Credentials } from "../games/api.ts";
import { practiceHeader } from "../practice.ts";
import { puzzlesApp } from "./App.ts";

export function openPuzzles(mount: HTMLElement, credentials: Credentials) {
  mount.replaceChildren();
  Layer.launch(BrowserHost.mount(puzzlesApp(credentials, practiceHeader(credentials)), {}, mount)).pipe(Effect.runFork);
}

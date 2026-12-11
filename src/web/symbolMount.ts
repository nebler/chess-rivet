import { Component, Mount } from "@effect/ui";
import { Effect, Schema, Stream } from "effect";
import { symbolSvg, type SymbolKey } from "./symbols.ts";

/** Draws a pattern symbol into an @effect/ui element: `h.span.onMount(SymbolMount({ key }))`. */
export const SymbolMount = Mount.make("PatternSymbol", { args: { key: Schema.String } }, (node: HTMLElement, args, changes) => {
  node.innerHTML = symbolSvg(args.key as SymbolKey);
  return changes.pipe(
    Stream.runForEach((next) => Effect.sync(() => { node.innerHTML = symbolSvg(next.key as SymbolKey); })),
    Effect.as(Component.noop),
  );
});

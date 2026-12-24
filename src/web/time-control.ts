import { storeFor } from "./today/sync.ts";
import type { TimeControl } from "./today/record.ts";
export type { TimeControl };

export function readTimeControl(player: string): TimeControl {
  return storeFor(player)?.state.selection?.value ?? "blitz";
}

export function saveTimeControl(player: string, value: string) {
  if (value === "blitz" || value === "rapid") storeFor(player)?.save("selection", value);
}

/** Somebody who only plays rapid should not find empty blitz pages. A choice the player made stays. */
export function suggestTimeControl(player: string, value: TimeControl) {
  const store = storeFor(player);
  if (store && !store.state.selection && value !== readTimeControl(player)) store.save("selection", value);
}

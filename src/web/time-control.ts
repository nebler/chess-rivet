import { storeFor } from "./today/sync.ts";
import { isTimeControl, type TimeControl } from "./today/record.ts";
export type { TimeControl };

/** What the player chose, or what they play most if they never chose. Undefined until the first games are in. */
export function chosenTimeControl(player: string): TimeControl | undefined {
  return storeFor(player)?.state.selection?.value;
}
export function readTimeControl(player: string): TimeControl {
  return chosenTimeControl(player) ?? "blitz";
}

export function saveTimeControl(player: string, value: string) {
  if (isTimeControl(value) && value !== chosenTimeControl(player)) storeFor(player)?.save("selection", value);
}

/** Somebody who only plays rapid should not find empty blitz pages. A choice the player made stays. */
export function suggestTimeControl(player: string, value: TimeControl) {
  if (!chosenTimeControl(player)) saveTimeControl(player, value);
}

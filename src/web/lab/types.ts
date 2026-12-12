import type { Credentials } from "../games/api.ts";

export interface Exercise {
  owner: Credentials;
  board: HTMLElement;
  panel: HTMLElement;
  meta: HTMLElement;
}

// Actor registry. Builders A and B append their actors here (re-read before editing).
// See docs/BUILD-1.md for ownership.

import { setup } from "rivetkit";
import { createMistakeBankActor, type MistakeBankDeps } from "./actors/bank/index.ts";
import { createNemesisActor, type NemesisActorOptions } from "./actors/nemesis/index.ts";

export interface ChessRegistryOptions {
  readonly bank?: MistakeBankDeps;
  readonly nemesis?: NemesisActorOptions;
  readonly startEngine?: boolean;
  readonly startServices?: boolean;
  readonly engineHost?: string;
  readonly enginePort?: number;
  readonly endpoint?: string;
  readonly noWelcome?: boolean;
}

export function createChessRegistry(options: ChessRegistryOptions = {}) {
  const { bank, nemesis, ...rivetOpts } = options;
  return setup({
    ...rivetOpts,
    use: {
      mistakeBank: createMistakeBankActor(bank),
      nemesis: createNemesisActor(nemesis),
    },
  });
}

export type ChessRegistry = ReturnType<typeof createChessRegistry>;


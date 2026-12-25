// Actor registry. Builders A and B append their actors here (re-read before editing).
// See docs/BUILD-1.md for ownership.

import { randomBytes } from "node:crypto";
import { setup } from "rivetkit";
import { createMistakeBankActor, type MistakeBankDeps } from "./actors/bank/index.ts";
import { createNemesisActor, type NemesisActorOptions } from "./actors/nemesis/index.ts";

import { createMatchActor, type MatchDeps } from "./actors/match/actor.ts";

export interface ChessRegistryOptions {
  readonly match?: MatchDeps;
  readonly bank?: MistakeBankDeps;
  readonly nemesis?: NemesisActorOptions;
  readonly startEngine?: boolean;
  readonly startServices?: boolean;
  readonly engineHost?: string;
  readonly enginePort?: number;
  readonly endpoint?: string;
  /** Key of the Rivet engine. */
  readonly token?: string;
  readonly noWelcome?: boolean;
  readonly shutdown?: {
    readonly disableSignalHandlers?: boolean;
    readonly gracePeriodMs?: number;
  };
}

export function createChessRegistry(options: ChessRegistryOptions = {}) {
  const { bank, nemesis, match, ...rivetOpts } = options;

  // Wire a shared internal auth token between mistakeBank and nemesis so internal
  // actor-to-actor publication works without leaving nemesis mutations open.
  const envInternalToken = process.env.NEMESIS_INTERNAL_TOKEN?.trim() || undefined;
  const autoInternalToken =
    bank?.nemesisAuthToken === undefined &&
    nemesis?.internalToken === undefined &&
    envInternalToken === undefined
      ? randomBytes(32).toString("hex")
      : undefined;

  const bankAuthToken =
    bank?.nemesisAuthToken ?? nemesis?.internalToken ?? envInternalToken ?? autoInternalToken;
  const nemesisInternalToken =
    nemesis?.internalToken ?? bank?.nemesisAuthToken ?? envInternalToken ?? autoInternalToken;

  const effectiveBank: MistakeBankDeps = {
    ...bank,
    ...(bankAuthToken !== undefined ? { nemesisAuthToken: bankAuthToken } : {}),
  };
  const effectiveNemesis: NemesisActorOptions = {
    ...nemesis,
    ...(nemesisInternalToken !== undefined ? { internalToken: nemesisInternalToken } : {}),
  };

  return setup({
    ...rivetOpts,
    use: {
      mistakeBank: createMistakeBankActor(effectiveBank),
      nemesis: createNemesisActor(effectiveNemesis),
      match: createMatchActor({ ...match, ...(bankAuthToken ? { internalToken: bankAuthToken } : {}) }),
    },
  });
}

export type ChessRegistry = ReturnType<typeof createChessRegistry>;


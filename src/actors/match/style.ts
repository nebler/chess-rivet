import type { Focus } from "../../domain/study.ts";
import { openingSample } from "../../bot/openings.ts";
import { behaviors, deriveOpeningTargets, exploitFor, openingPreferences, type Exploit } from "../../bot/strategy.ts";
import type { BotMove, Color, ImportedGame, MatchState } from "../../domain/types.ts";
import { legacyStyleTargets, type NemesisStyle, type NemesisWeaknesses, type StyleTargetPattern } from "../nemesis/update.ts";

function targetId(target: StyleTargetPattern): Exploit | undefined {
  if (target.exploit && Object.hasOwn(behaviors, target.exploit)) return target.exploit;
  if (Object.hasOwn(behaviors, target.patternKey)) return target.patternKey as Exploit;
  return exploitFor(target.kind, target.patternKey.split(":").at(-1));
}

/** Resolve once at match creation. Both the selected targets and their sources are pinned. */
export function resolveMatchStyle({ style, weaknesses, bankGames }: {
  style: NemesisStyle | null;
  weaknesses: NemesisWeaknesses | null;
  bankGames: readonly Pick<ImportedGame, "provider" | "pgn" | "opening" | "color" | "result">[];
}) {
  const base = style ?? {
    version: 1, generation: 0, minGamesForStyleChange: 2, aggression: 0, targetPatterns: [],
  } satisfies NemesisStyle;
  const legacy = !base.generation && weaknesses?.patterns && !weaknesses.recentGames?.some(game => game.exploits)
    ? legacyStyleTargets(weaknesses) : [];
  const targetPatterns = (legacy.length ? legacy : base.targetPatterns ?? []).flatMap(target => {
    const exploit = targetId(target);
    return exploit ? [{ ...target, exploit }] : [];
  });
  // A recorded opening sample is evidence, not a committed opening plan.
  const useBank = style?.openingTargets == null;
  const openingTargets = useBank
    ? deriveOpeningTargets(bankGames.slice(0, 60).filter(game => game.provider === "chesscom").slice(0, 12)
      .flatMap(({ pgn, opening, color, result }) => openingSample(pgn, opening, color, result) ?? []))
    : style?.openingTargets ?? [];
  return {
    style: { ...base, targetPatterns, openingTargets },
    patternSource: legacy.length ? "legacy" : "commit",
    openingSource: useBank ? "bank" : "commit",
  } as const;
}

// Earlier saved games have the exact style but no reliable record of its source.
export type PinnedStyle = {
  style: NemesisStyle;
  patternSource?: "legacy" | "commit" | "practice";
  openingSource?: "bank" | "commit";
};

export function matchPlan(input: PinnedStyle, ownerColor: Color, move?: {
  planId: NonNullable<BotMove["planId"]>;
  history: readonly string[];
  uci: string;
}): NonNullable<MatchState["plan"]> | null {
  const prepared = !move && (input.style.openingTargets ?? []).filter(line => line.prepared && line.color === ownerColor);
  if (prepared && prepared.length) {
    // One game can hold several of these mistakes, so there is no honest number of games to show.
    return { id: "opening", behavior: prepared[0]!.behavior, source: "commit" };
  }
  const targets = input.style.targetPatterns ?? [];
  const matches = move ? targets.filter(target => targetId(target) === move.planId) : targets;
  const target = matches[0];
  const id = target && targetId(target);
  if (id && target) {
    // A move's scorer identifies the exploit only. Don't guess between equivalent legacy targets.
    if (move && matches.length !== 1) return null;
    return {
      id, behavior: target.behavior ?? behaviors[id], patternKey: target.patternKey,
      gamesSeen: target.gamesSeen, ...(input.patternSource && { source: input.patternSource }),
    };
  }
  if (move && move.planId !== "opening") return null;
  const openings = input.style.openingTargets ?? [];
  const opening = move ? openingPreferences(openings, ownerColor, move.history).get(move.uci)
    : openings.find(candidate => candidate.color === ownerColor);
  return opening ? {
    id: "opening", behavior: opening.behavior, gamesSeen: opening.gamesSeen,
    ...(input.openingSource && { source: input.openingSource }),
  } : null;
}

/** A deliberate training preference is separate from evidence of actual mistakes. */
export function practiceStyle<T extends PinnedStyle>(input: T, focus?: Focus): T {
  if (!focus) return input;
  const target: StyleTargetPattern = { exploit: focus, kind: "missed-threat", patternKey: "practice:" + focus,
    behavior: behaviors[focus], gamesSeen: 0, occurrences: 0, weight: 1 };
  return { ...input, patternSource: "practice", style: { ...input.style, targetPatterns: [target], openingTargets: [] } };
}

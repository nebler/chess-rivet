import { createHash } from "node:crypto";

export interface EngineProfile {
  readonly id: string;
  readonly engineName: string;
  readonly threads: number;
  readonly hashMb: number;
  readonly nodes?: number | undefined;
  readonly depth?: number | undefined;
  readonly multiPv: number;
  readonly resetHashPerEval: boolean;
  readonly scoreNormalization: "side-to-move-cp-v1";
  readonly profileVersion: string;
}

/**
 * Default pinned Stockfish profile per ARCHITECTURE.md:
 * Stockfish 19, 1 thread, 64 MiB hash, cold hash per evaluation, 100k node budget.
 */
export const DEFAULT_PINNED_PROFILE: EngineProfile = {
  id: "sf19-1t-64m-100k-v1",
  engineName: "Stockfish 19",
  threads: 1,
  hashMb: 64,
  nodes: 100_000,
  multiPv: 1,
  resetHashPerEval: true,
  scoreNormalization: "side-to-move-cp-v1",
  profileVersion: "v1",
};

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function computeProfileHash(profile: EngineProfile): string {
  return createHash("sha256").update(canonicalJson(profile)).digest("hex");
}

export const DEFAULT_PINNED_PROFILE_HASH = computeProfileHash(
  DEFAULT_PINNED_PROFILE,
);

export function resolveEffectiveProfile(
  base: EngineProfile,
  overrides: {
    readonly profile?: EngineProfile | undefined;
    readonly depth?: number | undefined;
    readonly nodes?: number | undefined;
  },
): EngineProfile {
  const target = overrides.profile ?? base;

  if (overrides.depth === undefined && overrides.nodes === undefined) {
    return target;
  }

  // If caller passed depth without nodes or an explicit profile (e.g. EngineEvalRequest),
  // search to that exact depth instead of clipping with base.nodes.
  if (
    overrides.profile === undefined &&
    overrides.depth !== undefined &&
    overrides.nodes === undefined
  ) {
    return {
      ...target,
      depth: overrides.depth,
      nodes: undefined,
    };
  }

  return {
    ...target,
    ...(overrides.depth !== undefined ? { depth: overrides.depth } : {}),
    ...(overrides.nodes !== undefined ? { nodes: overrides.nodes } : {}),
  };
}

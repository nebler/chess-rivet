import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants, realpathSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { EngineProvenanceError } from "./errors.ts";

export interface EngineProfile {
  readonly id: string;
  readonly engineName: string;
  /** Expected primary NNUE network advertised by UCI `EvalFile` default (if pinned). */
  readonly evalFile?: string | undefined;
  /** Expected small NNUE network advertised by UCI `EvalFileSmall` default (if pinned). */
  readonly evalFileSmall?: string | undefined;
  /** Optional explicit pinned binary path override. */
  readonly binaryPath?: string | undefined;
  readonly threads: number;
  readonly hashMb: number;
  readonly nodes?: number | undefined;
  readonly depth?: number | undefined;
  readonly multiPv: number;
  readonly resetHashPerEval: boolean;
  readonly scoreNormalization: "side-to-move-cp-v1";
  readonly profileVersion: string;
}

export interface EngineProvenance {
  readonly binaryPath: string;
  readonly engineName: string;
  readonly evalFile: string | null;
  readonly evalFileSmall?: string | null | undefined;
}

/**
 * Default pinned Stockfish profile per ARCHITECTURE.md:
 * Stockfish 19, embedded NNUE network nn-1a298aa575a0.nnue,
 * 1 thread, 64 MiB hash, cold hash per evaluation, 100k node budget.
 */
export const DEFAULT_PINNED_PROFILE: EngineProfile = {
  id: "sf19-1t-64m-100k-v1",
  engineName: "Stockfish 19",
  evalFile: "nn-1a298aa575a0.nnue",
  threads: 1,
  hashMb: 64,
  nodes: 100_000,
  multiPv: 1,
  resetHashPerEval: true,
  scoreNormalization: "side-to-move-cp-v1",
  profileVersion: "v1",
};

function isExecutableFile(candidate: string): boolean {
  try {
    accessSync(candidate, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve and pin the engine binary path to an absolute realpath once at startup,
 * eliminating silent PATH drift or symlink changes across worker spawns.
 */
export function resolvePinnedBinaryPath(explicitPath?: string): string {
  const requested = (
    explicitPath ??
    process.env.STOCKFISH_PATH ??
    "stockfish"
  ).trim();

  if (requested.length === 0) {
    throw new EngineProvenanceError("Engine binary path must be non-empty");
  }

  const hasPathSep =
    isAbsolute(requested) || requested.includes("/") || requested.includes("\\");

  if (hasPathSep) {
    if (!isExecutableFile(requested)) {
      throw new EngineProvenanceError(
        `Pinned engine binary is missing or not executable: ${requested}. Install Stockfish 19 or set STOCKFISH_PATH.`,
      );
    }
    try {
      return realpathSync(requested);
    } catch (error) {
      throw new EngineProvenanceError(
        `Failed to resolve realpath for engine binary ${requested}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, requested);
    if (isExecutableFile(candidate)) {
      try {
        return realpathSync(candidate);
      } catch {
        // Try next candidate.
      }
    }
  }

  throw new EngineProvenanceError(
    `Could not locate executable engine binary "${requested}" on PATH; set STOCKFISH_PATH to a pinned absolute path`,
  );
}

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

/**
 * Compute a deterministic fingerprint covering all effective search/UCI options
 * plus binary and NNUE provenance so resumed reviews detect any engine or option drift.
 */
export function computeProfileFingerprint(
  profile: EngineProfile,
  provenance?: Partial<EngineProvenance>,
): string {
  const effectivePayload = {
    id: profile.id,
    profileVersion: profile.profileVersion,
    engineName: provenance?.engineName ?? profile.engineName,
    evalFile: provenance?.evalFile ?? profile.evalFile ?? null,
    ...(provenance?.evalFileSmall !== undefined || profile.evalFileSmall !== undefined
      ? { evalFileSmall: provenance?.evalFileSmall ?? profile.evalFileSmall ?? null }
      : {}),
    ...(provenance?.binaryPath !== undefined || profile.binaryPath !== undefined
      ? { binaryPath: provenance?.binaryPath ?? profile.binaryPath }
      : {}),
    threads: profile.threads,
    hashMb: profile.hashMb,
    multiPv: profile.multiPv,
    resetHashPerEval: profile.resetHashPerEval,
    scoreNormalization: profile.scoreNormalization,
    ...(profile.depth !== undefined ? { depth: profile.depth } : {}),
    ...(profile.nodes !== undefined ? { nodes: profile.nodes } : {}),
  };
  return createHash("sha256")
    .update(canonicalJson(effectivePayload))
    .digest("hex");
}

export function assertProfileFingerprintMatch(
  expectedFingerprint: string,
  actualFingerprint: string,
  context = "review resume",
): void {
  if (expectedFingerprint !== actualFingerprint) {
    throw new EngineProvenanceError(
      `Engine profile fingerprint mismatch during ${context}: expected ${expectedFingerprint}, got ${actualFingerprint}`,
    );
  }
}

// Separate budgets under the same provenance pin. Review checkpoints version the
// scan algorithm when one of these budgets changes.
export const REVIEW_SCAN_NODES = 15_000;
export const REVIEW_CONFIRM_NODES = 300_000;

export const DEFAULT_PINNED_PROFILE_HASH = computeProfileHash(
  DEFAULT_PINNED_PROFILE,
);

export function resolveEffectiveProfile(
  base: EngineProfile,
  overrides: {
    readonly profile?: EngineProfile | undefined;
    readonly depth?: number | undefined;
    readonly nodes?: number | undefined;
    readonly multiPv?: number | undefined;
  },
): EngineProfile {
  const pinned = overrides.profile ?? base;
  const target = overrides.multiPv === undefined ? pinned : { ...pinned, multiPv: overrides.multiPv };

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

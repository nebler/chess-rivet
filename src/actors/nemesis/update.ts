// HAND-WRITTEN CORE: author to rewrite by hand; keep the tests
//
// Reviewer aggregation guidance (Build 1 review, P1-5):
// If PGN revisions or new analysis profiles replace prior contributions for an
// already-applied gameId, derive/update the aggregate files (weaknesses.json,
// openings.json, style.json) from per-game contributions rather than adding
// deltas on top of previous totals, so the same game does not inflate opening
// and weakness totals. Until the author replaces this placeholder rule, the
// nemesis actor explicitly skips re-aggregating revised PGNs for an already-
// applied (gameId, profileVersion) while recording a durable receipt in grove.

import type { ApplyGameMeta, Color, GameOutcome, MomentKind, MomentSummary } from "../../domain/types.ts";

export const NEMESIS_FILE_PATHS = [
  "weaknesses.json",
  "openings.json",
  "style.json",
  "README.md",
] as const;

export type NemesisFilePath = (typeof NEMESIS_FILE_PATHS)[number];

export interface RecentMomentExample {
  readonly gameId: string;
  readonly ply: number;
  readonly moveNumber: number;
  readonly fen: string;
  readonly playedSan: string;
  readonly bestSan: string | null;
  readonly drop: number;
  readonly playedAt: number;
}

export interface PatternStats {
  readonly patternKey: string;
  readonly kind: MomentKind;
  readonly count: number;
  readonly gameCount: number;
  readonly gameIds: ReadonlyArray<string>;
  readonly recent: ReadonlyArray<RecentMomentExample>;
}

export interface NemesisWeaknesses {
  readonly version: 1;
  readonly gamesAnalyzed: number;
  readonly lastGameId: string | null;
  readonly countsByKind: Readonly<Record<string, number>>;
  readonly patterns: Readonly<Record<string, PatternStats>>;
}

export interface OpeningStats {
  readonly games: number;
  readonly wins: number;
  readonly draws: number;
  readonly losses: number;
  readonly moments: number;
  readonly lastPlayedAt: number;
}

export interface NemesisOpenings {
  readonly version: 1;
  readonly white: Readonly<Record<string, OpeningStats>>;
  readonly black: Readonly<Record<string, OpeningStats>>;
}

export interface StyleTargetPattern {
  readonly patternKey: string;
  readonly kind: MomentKind;
  readonly gamesSeen: number;
  readonly occurrences: number;
  readonly weight: number;
}

export interface NemesisStyle {
  readonly version: 1;
  readonly generation: number;
  readonly minGamesForStyleChange: number;
  readonly aggression: number;
  readonly targetPatterns: ReadonlyArray<StyleTargetPattern>;
}

export interface CurrentNemesisFiles {
  readonly "weaknesses.json": string | null;
  readonly "openings.json": string | null;
  readonly "style.json": string | null;
  readonly "README.md": string | null;
}

export interface NextNemesisFiles {
  readonly "weaknesses.json": string;
  readonly "openings.json": string;
  readonly "style.json": string;
  readonly "README.md": string;
}

export interface NemesisUpdateInput {
  readonly playerId: string;
  readonly gameId: string;
  readonly profileVersion: string;
  readonly pgnHash?: string | undefined;
  readonly momentSummaries: ReadonlyArray<MomentSummary>;
  readonly gameMeta?: ApplyGameMeta | undefined;
  readonly current: CurrentNemesisFiles;
}

export interface NemesisUpdateResult {
  readonly files: NextNemesisFiles;
  readonly message: string;
  readonly styleChanged: boolean;
  readonly promotedPatterns: ReadonlyArray<string>;
  readonly weaknesses: NemesisWeaknesses;
  readonly openings: NemesisOpenings;
  readonly style: NemesisStyle;
}

export const MIN_GAMES_FOR_STYLE_CHANGE = 2;
const MAX_RECENT_EXAMPLES = 5;
const BASE_AGGRESSION = 0.5;
const MAX_AGGRESSION = 0.95;

function emptyWeaknesses(): NemesisWeaknesses {
  return {
    version: 1,
    gamesAnalyzed: 0,
    lastGameId: null,
    countsByKind: {},
    patterns: {},
  };
}

function emptyOpenings(): NemesisOpenings {
  return {
    version: 1,
    white: {},
    black: {},
  };
}

function emptyStyle(): NemesisStyle {
  return {
    version: 1,
    generation: 0,
    minGamesForStyleChange: MIN_GAMES_FOR_STYLE_CHANGE,
    aggression: BASE_AGGRESSION,
    targetPatterns: [],
  };
}

function parseJsonOr<T>(raw: string | null, fallback: () => T): T {
  if (raw === null || raw.trim() === "") return fallback();
  return JSON.parse(raw) as T;
}

function sortedRecord<T>(entries: Iterable<[string, T]>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [k, v] of [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    out[k] = v;
  }
  return out;
}

function patternKeyOf(m: MomentSummary): string {
  const trimmed = m.patternKey.trim();
  return trimmed.length > 0 ? trimmed : m.kind;
}

function roundWeight(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function deriveStyleTargets(patterns: Readonly<Record<string, PatternStats>>): StyleTargetPattern[] {
  const confirmed = Object.values(patterns)
    .filter((p) => p.gameCount >= MIN_GAMES_FOR_STYLE_CHANGE)
    .sort((a, b) => {
      if (b.gameCount !== a.gameCount) return b.gameCount - a.gameCount;
      if (b.count !== a.count) return b.count - a.count;
      return a.patternKey < b.patternKey ? -1 : a.patternKey > b.patternKey ? 1 : 0;
    });

  const totalGames = confirmed.reduce((sum, p) => sum + p.gameCount, 0);
  return confirmed.map((p) => ({
    patternKey: p.patternKey,
    kind: p.kind,
    gamesSeen: p.gameCount,
    occurrences: p.count,
    weight: totalGames > 0 ? roundWeight(p.gameCount / totalGames) : 0,
  }));
}

function styleContentEqual(a: NemesisStyle, b: Omit<NemesisStyle, "generation">): boolean {
  if (a.aggression !== b.aggression) return false;
  if (a.minGamesForStyleChange !== b.minGamesForStyleChange) return false;
  if (a.targetPatterns.length !== b.targetPatterns.length) return false;
  for (let i = 0; i < a.targetPatterns.length; i++) {
    const left = a.targetPatterns[i]!;
    const right = b.targetPatterns[i]!;
    if (
      left.patternKey !== right.patternKey ||
      left.kind !== right.kind ||
      left.gamesSeen !== right.gamesSeen ||
      left.occurrences !== right.occurrences ||
      left.weight !== right.weight
    ) {
      return false;
    }
  }
  return true;
}

function extractGameContext(
  momentSummaries: ReadonlyArray<MomentSummary>,
  gameMeta?: ApplyGameMeta,
): { opening: string; color: Color; result: GameOutcome; playedAt: number; opponent: string } | null {
  const first = momentSummaries[0];
  if (first) {
    return {
      opening: first.opening.trim() || "Unknown",
      color: first.color,
      result: first.result,
      playedAt: first.playedAt,
      opponent: first.opponent,
    };
  }
  if (gameMeta?.color && gameMeta.result) {
    return {
      opening: gameMeta.opening?.trim() || "Unknown",
      color: gameMeta.color,
      result: gameMeta.result,
      playedAt: gameMeta.playedAt ?? 0,
      opponent: gameMeta.opponent ?? "unknown",
    };
  }
  return null;
}

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}

function renderReadme(
  playerId: string,
  gameId: string,
  profileVersion: string,
  weaknesses: NemesisWeaknesses,
  openings: NemesisOpenings,
  style: NemesisStyle,
): string {
  const lines: string[] = [
    `# Nemesis Profile: ${playerId}`,
    "",
    `- Games analyzed: ${weaknesses.gamesAnalyzed}`,
    `- Style generation: ${style.generation}`,
    `- Last game: \`${gameId}\` (profile \`${profileVersion}\`)`,
    "",
    "## Moment counts by kind",
    "",
  ];

  const kindEntries = Object.entries(weaknesses.countsByKind);
  if (kindEntries.length === 0) {
    lines.push("- None recorded yet.");
  } else {
    for (const [kind, count] of kindEntries) {
      lines.push(`- \`${kind}\`: ${count}`);
    }
  }

  lines.push("", "## Active style targets (seen in >=2 games)", "");
  if (style.targetPatterns.length === 0) {
    lines.push("- No pattern confirmed in 2+ games yet (observing).");
  } else {
    lines.push(`- Aggression: ${style.aggression}`);
    for (const target of style.targetPatterns) {
      lines.push(
        `- \`${target.patternKey}\` (${target.kind}): ${target.gamesSeen} games, ${target.occurrences} occurrences, weight ${target.weight}`,
      );
    }
  }

  lines.push("", "## Openings", "");
  const whiteEntries = Object.entries(openings.white);
  const blackEntries = Object.entries(openings.black);
  if (whiteEntries.length === 0 && blackEntries.length === 0) {
    lines.push("- No opening data recorded yet.");
  } else {
    for (const [colorLabel, entries] of [
      ["White", whiteEntries],
      ["Black", blackEntries],
    ] as const) {
      for (const [name, stats] of entries) {
        lines.push(
          `- ${colorLabel} — ${name}: ${stats.games}g (${stats.wins}W-${stats.draws}D-${stats.losses}L, ${stats.moments} moments)`,
        );
      }
    }
  }

  lines.push("");
  return lines.join("\n");
}

/**
 * Pure update rule: given the current repository files and one game's moment summaries,
 * produces the next contents for weaknesses.json, openings.json, style.json, and README.md.
 */
export function computeNemesisUpdate(input: NemesisUpdateInput): NemesisUpdateResult {
  const prevWeaknesses = parseJsonOr(input.current["weaknesses.json"], emptyWeaknesses);
  const prevOpenings = parseJsonOr(input.current["openings.json"], emptyOpenings);
  const prevStyle = parseJsonOr(input.current["style.json"], emptyStyle);

  const countsByKind: Record<string, number> = { ...prevWeaknesses.countsByKind };
  const patterns: Record<string, PatternStats> = { ...prevWeaknesses.patterns };

  const observedPatternsInGame = new Set<string>();

  for (const moment of input.momentSummaries) {
    countsByKind[moment.kind] = (countsByKind[moment.kind] ?? 0) + 1;

    const key = patternKeyOf(moment);
    observedPatternsInGame.add(key);

    const existing = patterns[key];
    const prevGames = existing ? [...existing.gameIds] : [];
    const hasGame = prevGames.includes(input.gameId);
    const nextGameIds = hasGame ? prevGames : [...prevGames, input.gameId];

    const example: RecentMomentExample = {
      gameId: input.gameId,
      ply: moment.ply,
      moveNumber: moment.moveNumber,
      fen: moment.fen,
      playedSan: moment.playedSan,
      bestSan: moment.bestSan,
      drop: moment.drop,
      playedAt: moment.playedAt,
    };
    const nextRecent = [...(existing?.recent ?? []), example].slice(-MAX_RECENT_EXAMPLES);

    patterns[key] = {
      patternKey: key,
      kind: moment.kind,
      count: (existing?.count ?? 0) + 1,
      gameCount: nextGameIds.length,
      gameIds: nextGameIds,
      recent: nextRecent,
    };
  }

  const nextWeaknesses: NemesisWeaknesses = {
    version: 1,
    gamesAnalyzed: prevWeaknesses.gamesAnalyzed + 1,
    lastGameId: input.gameId,
    countsByKind: sortedRecord(Object.entries(countsByKind)),
    patterns: sortedRecord(Object.entries(patterns)),
  };

  // Openings update
  const white: Record<string, OpeningStats> = { ...prevOpenings.white };
  const black: Record<string, OpeningStats> = { ...prevOpenings.black };
  const ctx = extractGameContext(input.momentSummaries, input.gameMeta);
  if (ctx) {
    const bucket = ctx.color === "white" ? white : black;
    const prev = bucket[ctx.opening];
    bucket[ctx.opening] = {
      games: (prev?.games ?? 0) + 1,
      wins: (prev?.wins ?? 0) + (ctx.result === "win" ? 1 : 0),
      draws: (prev?.draws ?? 0) + (ctx.result === "draw" ? 1 : 0),
      losses: (prev?.losses ?? 0) + (ctx.result === "loss" ? 1 : 0),
      moments: (prev?.moments ?? 0) + input.momentSummaries.length,
      lastPlayedAt: Math.max(prev?.lastPlayedAt ?? 0, ctx.playedAt),
    };
  }

  const nextOpenings: NemesisOpenings = {
    version: 1,
    white: sortedRecord(Object.entries(white)),
    black: sortedRecord(Object.entries(black)),
  };

  // Style update: ONLY changes when a pattern has been seen in >= 2 distinct games.
  const nextTargets = deriveStyleTargets(nextWeaknesses.patterns);
  const nextAggression = roundWeight(
    Math.min(MAX_AGGRESSION, BASE_AGGRESSION + nextTargets.length * 0.05),
  );
  const candidateStyle = {
    version: 1 as const,
    minGamesForStyleChange: MIN_GAMES_FOR_STYLE_CHANGE,
    aggression: nextAggression,
    targetPatterns: nextTargets,
  };

  const prevTargetKeys = new Set(prevStyle.targetPatterns.map((t) => t.patternKey));
  const promotedPatterns = nextTargets
    .filter((t) => !prevTargetKeys.has(t.patternKey))
    .map((t) => t.patternKey);

  const styleChanged = !styleContentEqual(prevStyle, candidateStyle);
  const nextStyle: NemesisStyle = styleChanged
    ? { ...candidateStyle, generation: prevStyle.generation + 1 }
    : prevStyle;

  const momentCount = input.momentSummaries.length;
  const noteParts: string[] = [];
  if (momentCount === 0) {
    noteParts.push("clean game (0 moments)");
  } else {
    noteParts.push(`${momentCount} moment${momentCount === 1 ? "" : "s"}`);
    if (promotedPatterns.length > 0) {
      noteParts.push(`style updated: ${promotedPatterns.join(", ")}`);
    } else if (styleChanged) {
      noteParts.push(`style weights updated (gen ${nextStyle.generation})`);
    } else {
      const singletons = [...observedPatternsInGame].filter(
        (key) => (nextWeaknesses.patterns[key]?.gameCount ?? 0) < MIN_GAMES_FOR_STYLE_CHANGE,
      );
      if (singletons.length > 0) {
        noteParts.push(`observed once: ${singletons.sort().join(", ")}`);
      }
    }
  }

  const subject = `game ${input.gameId} (${input.profileVersion}): ${noteParts.join("; ")}`;
  const pgnTrailer = input.pgnHash ? `Nemesis-Pgn-Hash: ${input.pgnHash}\n` : "";
  const message = `${subject}\n\nNemesis-Game: ${input.gameId}\nNemesis-Profile: ${input.profileVersion}\n${pgnTrailer}`;

  const files: NextNemesisFiles = {
    "weaknesses.json": formatJson(nextWeaknesses),
    "openings.json": formatJson(nextOpenings),
    "style.json": formatJson(nextStyle),
    "README.md": renderReadme(
      input.playerId,
      input.gameId,
      input.profileVersion,
      nextWeaknesses,
      nextOpenings,
      nextStyle,
    ),
  };

  return {
    files,
    message,
    styleChanged,
    promotedPatterns,
    weaknesses: nextWeaknesses,
    openings: nextOpenings,
    style: nextStyle,
  };
}

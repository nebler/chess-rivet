import { openingSample } from "../../bot/openings.ts";
import {
  behaviors, deriveOpeningTargets, exploitFor, momentExploit,
  type Exploit, type OpeningSample, type OpeningTarget,
} from "../../bot/strategy.ts";
import { motifLabel } from "../../domain/motifs.ts";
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

interface RecentGame {
  readonly gameId: string;
  readonly playedAt: number;
  readonly exploits?: ReadonlyArray<readonly [Exploit, MomentKind, number]>;
  readonly opening?: OpeningSample;
}

export interface NemesisWeaknesses {
  readonly version: 1;
  readonly gamesAnalyzed: number;
  readonly appliedGameIds?: ReadonlyArray<string>;
  readonly lastGameId: string | null;
  readonly recentGames?: ReadonlyArray<RecentGame>;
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
  readonly exploit?: Exploit;
  readonly behavior?: string;
  readonly occurrences: number;
  readonly weight: number;
}

export interface NemesisStyle {
  readonly version: 1;
  readonly generation: number;
  readonly minGamesForStyleChange: number;
  readonly aggression: number;
  readonly targetPatterns: ReadonlyArray<StyleTargetPattern>;
  readonly openingTargets?: ReadonlyArray<OpeningTarget>;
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
  /** Set only after the actor has checked its durable per-game receipt before applying the update. */
  readonly durableGameReceipts?: boolean;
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
const STYLE_WINDOW = 12;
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
  return Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function patternKeyOf(m: MomentSummary): string {
  const trimmed = m.patternKey.trim();
  return trimmed.length > 0 ? trimmed : m.kind;
}

function patternLabel(key: string): string {
  const [kind, theme] = key.split(":");
  if (kind === "win-drop") return theme === "mistake" ? "missed a better move" : "blunder";
  if (theme) {
    const name = motifLabel(theme);
    if (kind === "missed-threat") return `missed ${name} threat`;
    if (kind === "thrown-win") return `let a winning ${name} slip`;
    return name;
  }
  if (key === "missed-threat") return "missed a capture threat";
  if (key === "thrown-win") return "let a winning endgame slip";
  return key.replaceAll("-", " ");
}

function roundWeight(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function recentProfileGames(weaknesses: NemesisWeaknesses): readonly RecentGame[] {
  return weaknesses.recentGames ?? [...new Map(Object.values(weaknesses.patterns)
    .flatMap(({ recent }) => recent)
    .map(({ gameId, playedAt }) => [gameId, { gameId, playedAt }])).values()]
    .sort((a, b) => b.playedAt - a.playedAt || a.gameId.localeCompare(b.gameId))
    .slice(0, STYLE_WINDOW);
}

export function legacyStyleTargets(weaknesses: NemesisWeaknesses): StyleTargetPattern[] {
  return deriveStyleTargets(weaknesses.patterns, recentProfileGames(weaknesses));
}

function deriveStyleTargets(
  patterns: Readonly<Record<string, PatternStats>>, recentGames: readonly RecentGame[],
): StyleTargetPattern[] {
  const historical = new Map<string, Array<readonly [Exploit, MomentKind, number]>>();
  const legacyIds = new Set(recentGames.filter((game) => !game.exploits).map(({ gameId }) => gameId));
  if (legacyIds.size) {
    for (const pattern of Object.values(patterns)) {
      const key = pattern.patternKey.split(":").at(-1);
      const exploit = exploitFor(pattern.kind, key);
      if (!exploit) continue;
      for (const gameId of pattern.gameIds) {
        if (!legacyIds.has(gameId)) continue;
        const entries = historical.get(gameId) ?? [];
        entries.push([exploit, pattern.kind, 1]);
        historical.set(gameId, entries);
      }
    }
  }

  const groups = new Map<Exploit, { kind: MomentKind; games: Set<string>; occurrences: number; score: number }>();
  recentGames.forEach(({ gameId, exploits }, index) => {
    for (const [exploit, kind, count] of exploits ?? historical.get(gameId) ?? []) {
      const group = groups.get(exploit) ?? { kind, games: new Set<string>(), occurrences: 0, score: 0 };
      if (!group.games.has(gameId)) group.score += STYLE_WINDOW - index;
      group.games.add(gameId);
      group.occurrences += count;
      groups.set(exploit, group);
    }
  });
  const targets = [...groups].flatMap(([exploit, { kind, games, occurrences, score }]) => games.size < MIN_GAMES_FOR_STYLE_CHANGE
    ? [] : [{
      patternKey: exploit, exploit, behavior: behaviors[exploit], kind,
      gamesSeen: games.size, occurrences, score,
    }]).sort((a, b) => b.score - a.score || a.patternKey.localeCompare(b.patternKey));
  const total = targets.reduce((sum, target) => sum + target.score, 0);
  return targets.map(({ score, ...target }) => ({ ...target, weight: roundWeight(score / total) }));
}

function styleContentEqual(a: NemesisStyle, b: Omit<NemesisStyle, "generation">): boolean {
  return a.aggression === b.aggression &&
    a.minGamesForStyleChange === b.minGamesForStyleChange &&
    JSON.stringify(a.targetPatterns) === JSON.stringify(b.targetPatterns) &&
    JSON.stringify(a.openingTargets ?? []) === JSON.stringify(b.openingTargets ?? []);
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

  lines.push("", "## How your nemesis will try to beat you", "");
  if (style.targetPatterns.length === 0 && !style.openingTargets?.length) {
    lines.push("- No pattern confirmed in 2+ games yet (observing).");
  } else {
    lines.push("Your nemesis looks for these opportunities among moves that pass its safety check.");
    for (const target of style.targetPatterns) {
      lines.push(
        `- ${target.behavior ?? target.patternKey}. Seen in ${target.gamesSeen} recent games.`,
      );
    }
    for (const target of style.openingTargets ?? []) {
      lines.push(`- ${target.behavior}. Seen in ${target.gamesSeen} recent games.`);
    }
  }

  lines.push("", "## Latest examples by pattern", "");
  for (const pattern of Object.values(weaknesses.patterns)) {
    const example = pattern.recent.at(-1);
    if (!example) continue;
    const defense = example.bestSan ? ` Instead, consider ${example.bestSan}.` : "";
    lines.push(`- ${patternLabel(pattern.patternKey)}. Move ${example.moveNumber} in \`${example.gameId}\` was ${example.playedSan}.${defense}`);
  }
  if (Object.keys(weaknesses.patterns).length === 0) lines.push("- None recorded yet.");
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

  const trailers = [
    `Nemesis-Game: ${input.gameId}`,
    `Nemesis-Profile: ${input.profileVersion}`,
    ...(input.pgnHash ? [`Nemesis-Pgn-Hash: ${input.pgnHash}`] : []),
  ].join("\n");
  const appliedGameIds = input.durableGameReceipts ? undefined : new Set(prevWeaknesses.appliedGameIds ?? [
    ...Object.values(prevWeaknesses.patterns).flatMap((pattern) => pattern.gameIds),
    ...(prevWeaknesses.lastGameId ? [prevWeaknesses.lastGameId] : []),
  ]);
  if (appliedGameIds?.has(input.gameId)) {
    return {
      files: {
        "weaknesses.json": input.current["weaknesses.json"] ?? formatJson(prevWeaknesses),
        "openings.json": input.current["openings.json"] ?? formatJson(prevOpenings),
        "style.json": input.current["style.json"] ?? formatJson(prevStyle),
        "README.md": input.current["README.md"] ?? renderReadme(
          input.playerId, input.gameId, input.profileVersion, prevWeaknesses, prevOpenings, prevStyle,
        ),
      },
      message: `game ${input.gameId} already recorded\n\n${trailers}\n`,
      styleChanged: false,
      promotedPatterns: [],
      weaknesses: prevWeaknesses,
      openings: prevOpenings,
      style: prevStyle,
    };
  }
  appliedGameIds?.add(input.gameId);

  const moments = [...new Map(input.momentSummaries.map((moment) => [moment.ply, moment])).values()];
  const countsByKind = new Map(Object.entries(prevWeaknesses.countsByKind));
  const patterns = new Map(Object.entries(prevWeaknesses.patterns));

  const observedPatternsInGame = new Set<string>();
  const exploits = new Map<Exploit, { kind: MomentKind; count: number }>();

  for (const moment of moments) {
    countsByKind.set(moment.kind, (countsByKind.get(moment.kind) ?? 0) + 1);

    const key = patternKeyOf(moment);
    const firstOccurrence = !observedPatternsInGame.has(key);
    observedPatternsInGame.add(key);
    const exploit = momentExploit(moment);
    if (exploit) {
      exploits.set(exploit, { kind: moment.kind === "mistake" ? "blunder" : moment.kind,
        count: (exploits.get(exploit)?.count ?? 0) + 1 });
    }

    const existing = patterns.get(key);
    const previousGameIds = existing?.gameIds ?? [];
    const nextGameIds = firstOccurrence ? [...previousGameIds, input.gameId] : previousGameIds;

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
    const nextRecent = [...(existing?.recent ?? []).filter(({ gameId }) => gameId !== input.gameId), example]
      .sort((a, b) => a.playedAt - b.playedAt).slice(-MAX_RECENT_EXAMPLES);

    patterns.set(key, {
      patternKey: key,
      kind: moment.kind,
      count: (existing?.count ?? 0) + 1,
      gameCount: (existing?.gameCount ?? 0) + Number(firstOccurrence),
      gameIds: nextGameIds,
      recent: nextRecent,
    });
  }

  const ctx = extractGameContext(moments, input.gameMeta);
  const knownGames = recentProfileGames(prevWeaknesses);
  const insights = input.gameMeta?.insights ?? [];
  if (insights.some(({ kind }) => kind === "time-pressure" || kind === "too-fast")) {
    exploits.set("time-pressure", { kind: "blunder", count: 1 });
  }
  const opening = ctx && !input.gameId.startsWith("rematch:") && input.gameMeta?.pgn
    ? openingSample(input.gameMeta.pgn, ctx.opening, ctx.color, ctx.result,
      moments.some(({ phase }) => phase === "opening") || insights.some(({ kind }) => kind === "opening-loss"))
    : undefined;
  const game: RecentGame = {
    gameId: input.gameId, playedAt: ctx?.playedAt ?? 0,
    exploits: [...exploits].map(([exploit, { kind, count }]) => [exploit, kind, count]),
    ...(opening && { opening }),
  };
  const gamesByTime = [...new Map([...knownGames, game].map((entry) => [entry.gameId, entry])).values()];
  const recentGames = gamesByTime.sort((a, b) => b.playedAt - a.playedAt || a.gameId.localeCompare(b.gameId)).slice(0, STYLE_WINDOW);
  if (input.durableGameReceipts) {
    const recentIds = new Set(recentGames.map(({ gameId }) => gameId));
    for (const [key, pattern] of patterns) {
      const gameIds = pattern.gameIds.filter((gameId) => recentIds.has(gameId));
      if (gameIds.length !== pattern.gameIds.length) patterns.set(key, { ...pattern, gameIds });
    }
  }
  const nextWeaknesses: NemesisWeaknesses = {
    version: 1,
    gamesAnalyzed: prevWeaknesses.gamesAnalyzed + 1,
    ...(appliedGameIds && { appliedGameIds: [...appliedGameIds] }),
    lastGameId: input.gameId,
    recentGames,
    countsByKind: sortedRecord(countsByKind),
    patterns: sortedRecord(patterns),
  };

  // Openings update
  const white = new Map(Object.entries(prevOpenings.white));
  const black = new Map(Object.entries(prevOpenings.black));
  if (ctx) {
    const bucket = ctx.color === "white" ? white : black;
    const prev = bucket.get(ctx.opening);
    bucket.set(ctx.opening, {
      games: (prev?.games ?? 0) + 1,
      wins: (prev?.wins ?? 0) + (ctx.result === "win" ? 1 : 0),
      draws: (prev?.draws ?? 0) + (ctx.result === "draw" ? 1 : 0),
      losses: (prev?.losses ?? 0) + (ctx.result === "loss" ? 1 : 0),
      moments: (prev?.moments ?? 0) + moments.length,
      lastPlayedAt: Math.max(prev?.lastPlayedAt ?? 0, ctx.playedAt),
    });
  }

  const nextOpenings: NemesisOpenings = {
    version: 1,
    white: sortedRecord(white),
    black: sortedRecord(black),
  };

  // Each preference needs evidence from at least two distinct games in the recent window.
  const nextTargets = deriveStyleTargets(nextWeaknesses.patterns, recentGames);
  const nextAggression = roundWeight(
    Math.min(MAX_AGGRESSION, BASE_AGGRESSION + nextTargets.length * 0.05),
  );
  const openingTargets = deriveOpeningTargets(recentGames.flatMap(({ opening }) => opening ? [opening] : []));
  const candidateStyle = {
    version: 1 as const,
    minGamesForStyleChange: MIN_GAMES_FOR_STYLE_CHANGE,
    aggression: nextAggression,
    targetPatterns: nextTargets,
    ...(openingTargets.length && { openingTargets }),
  };

  const prevTargetKeys = new Set(prevStyle.targetPatterns.map((t) => t.patternKey));
  const promotedPatterns = nextTargets
    .filter((t) => !prevTargetKeys.has(t.patternKey))
    .map((t) => t.patternKey);

  const styleChanged = !styleContentEqual(prevStyle, candidateStyle);
  const nextStyle: NemesisStyle = styleChanged
    ? { ...candidateStyle, generation: prevStyle.generation + 1 }
    : prevStyle;

  const observations = [...observedPatternsInGame].sort();
  const singletons = observations.filter((key) => nextWeaknesses.patterns[key]!.gameCount === 1);
  const supported = observations.filter((key) => nextWeaknesses.patterns[key]!.gameCount >= MIN_GAMES_FOR_STYLE_CHANGE);
  const noteParts: string[] = [];
  if (!moments.length) noteParts.push("clean game (0 moments)");
  if (promotedPatterns.length) {
    noteParts.push(`style updated for ${promotedPatterns.map(patternLabel).join(", ")}`);
  } else if (supported.length) {
    noteParts.push(`more evidence for ${supported.map(patternLabel).join(", ")}`);
  }
  if (singletons.length) noteParts.push(`observed once: ${singletons.map(patternLabel).join(", ")}`);
  const opponent = ctx ? ` vs ${ctx.opponent.replace(/\s+/g, " ").trim()}` : "";
  const subject = `game ${input.gameId} (${input.profileVersion})${opponent}: ${noteParts.join(". ")}`;
  const detail = moments.map((moment) =>
    `Move ${moment.moveNumber}: ${moment.playedSan} (${patternLabel(patternKeyOf(moment))})` +
    (moment.bestSan ? `. Suggested move: ${moment.bestSan}.` : "."),
  ).join("\n");
  const message = `${subject}\n\n${detail ? `${detail}\n\n` : ""}${trailers}\n`;

  const files: NextNemesisFiles = {
    "weaknesses.json": formatJson(nextWeaknesses),
    "openings.json": formatJson(nextOpenings),
    "style.json": !styleChanged && input.current["style.json"] !== null
      ? input.current["style.json"] : formatJson(nextStyle),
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

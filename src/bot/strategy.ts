import type { Color, MomentKind, MomentSide, MomentSummary } from "../domain/types.ts";

export const behaviors = {
  blunder: "Give checks and create loose-piece threats",
  "missed-threat": "Give checks and threaten winning captures",
  "hung-material": "Attack loose pieces",
  "allowed-mate": "Give checks that leave few replies",
  "thrown-win": "Trade pieces in endgames",
  fork: "Fork your king or pieces",
  hangingPiece: "Create winning captures against your loose pieces",
  discoveredAttack: "Uncover attacks by moving an intervening piece",
  doubleCheck: "Look for double checks",
  promotion: "Advance pawns close to promotion",
  rookEndgame: "Trade into rook endgames",
  pawnEndgame: "Trade into pawn endgames",
  queenEndgame: "Trade into queen endgames",
  bishopEndgame: "Trade into bishop endgames",
  knightEndgame: "Trade into knight endgames",
  queenRookEndgame: "Trade into queen-against-rook endgames",
  "missed-fork": "Allow a fork of your own when the position stays safe",
  "missed-capture": "Allow difficult-to-spot captures you can win when the position stays safe",
  "time-pressure": "Give forcing checks and create multiple capture threats",
} as const;

export type Exploit = keyof typeof behaviors;

export function exploitFor(kind: MomentKind, motif?: string, side?: MomentSide): Exploit | undefined {
  if (side === "attack") {
    if (motif === "hangingPiece") return "missed-capture";
    if (motif === "fork" || motif === "knight-fork") return "missed-fork";
  }
  if (side !== "attack") {
    switch (motif) {
      case "knight-fork":
      case "fork": return "fork";
      case "hangingPiece":
      case "discoveredAttack":
      case "doubleCheck":
      case "promotion": return motif;
      case "backRankMate":
      case "mateIn1":
      case "mateIn2":
      case "mateIn3": return "allowed-mate";
    }
  }
  switch (motif) {
    case "rook-endgame": return "rookEndgame";
    case "rookEndgame":
    case "pawnEndgame":
    case "queenEndgame":
    case "queenRookEndgame":
    case "bishopEndgame":
    case "knightEndgame": return motif;
  }
  switch (kind) {
    case "mistake": return "blunder";
    case "missed-mate": return undefined;
    case "blunder":
    case "missed-threat":
    case "hung-material":
    case "allowed-mate":
    case "thrown-win": return kind;
  }
}

export function momentExploit(moment: MomentSummary): Exploit | undefined {
  const patternMotif = moment.patternKey.includes(":") ? moment.patternKey.split(":")[1] : moment.patternKey;
  // Prefer the classifier's primary motif. Use remaining tags when that motif has no scorer.
  for (const motif of new Set([patternMotif, ...moment.motif ?? []])) {
    const exploit = exploitFor(moment.kind, motif, moment.side);
    if (exploit && exploit !== exploitFor(moment.kind)) return exploit;
  }
  return exploitFor(moment.kind);
}

export interface OpeningSample {
  readonly name: string;
  readonly color: Color;
  readonly moves: readonly string[];
  readonly lost: boolean;
  readonly missedInOpening: boolean;
}

export interface OpeningTarget {
  readonly name: string;
  readonly color: Color;
  readonly moves: readonly string[];
  readonly gamesSeen: number;
  readonly weight: number;
  readonly behavior: string;
  /** Leads to a position where the player went wrong: played on purpose, like a line learned at home. */
  readonly prepared?: boolean;
}

export function deriveOpeningTargets(samples: readonly OpeningSample[]): OpeningTarget[] {
  const lines = new Map<string, { first: OpeningSample; games: number; bad: number }>();
  for (const sample of samples) {
    const key = `${sample.color}:${sample.moves.join(" ")}`;
    const group = lines.get(key) ?? { first: sample, games: 0, bad: 0 };
    group.games++;
    if (sample.lost || sample.missedInOpening) group.bad++;
    lines.set(key, group);
  }
  return [...lines.values()]
    .filter(({ games, bad }) => bad >= 2 && bad / games >= 0.6)
    .sort((a, b) => b.bad - a.bad || b.bad / b.games - a.bad / a.games ||
      a.first.moves.join().localeCompare(b.first.moves.join()))
    .slice(0, 4)
    .map(({ first, games, bad }) => ({
      name: first.name, color: first.color, moves: first.moves, gamesSeen: games,
      weight: Math.round(1000 * (bad + 1) / (games + 2)) / 1000,
      behavior: `Replay the early moves from your ${first.name} games as ${first.color}`,
    }));
}

export function openingPreferences(
  targets: readonly OpeningTarget[], ownerColor: Color, history: readonly string[] | null,
): Map<string, OpeningTarget> {
  const preferred = new Map<string, OpeningTarget>();
  if (!history) return preferred;
  for (const target of targets) {
    const next = target.moves[history.length];
    if (target.color !== ownerColor || !next || !history.every((uci, ply) => uci === target.moves[ply])) continue;
    const existing = preferred.get(next);
    if (!existing || target.weight > existing.weight) preferred.set(next, target);
  }
  return preferred;
}

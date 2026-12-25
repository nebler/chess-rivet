import type { GameReviewResult } from "../../server/analysis/review-types.ts";

type Game = Pick<GameReviewResult, "result" | "termination" | "ownerColor"> & {
  readonly moves: readonly Pick<GameReviewResult["moves"][number], "color" | "grade" | "loss" | "whiteAfter">[];
  readonly summary: Pick<GameReviewResult["summary"], "primary" | "ranked">;
};

/** Lost by the clock or by giving up while the board said otherwise. Then no move decided the game, and this is the reason. */
export function thrownAway({ result, termination, moves, ownerColor }: Omit<Game, "summary">): { readonly title: string; readonly text: string; readonly habit: string } | null {
  const last = moves.at(-1), clock = termination === "timeout";
  if (!last || result !== "loss" || !clock && termination !== "resigned" || moves.length < 10) return null;
  const chance = ownerColor === "white" ? last.whiteAfter : 100 - last.whiteAfter;
  if (chance < 70) return null;
  return clock ? { title: "Lost on time", text: `Your time ran out, but on the board you were winning. Your win chance was ${chance}%.`, habit: "When you are ahead and short of time, trade pieces." }
    : { title: "You resigned", text: `You resigned, but you were winning. Your win chance was ${chance}%.`, habit: "Before you resign, count the pieces on both sides." };
}

/** The move a review opens on: what decided the game for the player. `hard` are mistakes nobody could have seen. */
export function firstPly(game: Game, hard: ReadonlySet<number>): number {
  const { moves, ownerColor, summary: { primary, ranked } } = game, last = moves.length - 1;
  if (thrownAway(game)) return last;
  // Without a mistake of your own: what they gave you, else how the game ended. Never the first move, which says nothing.
  if (!ranked.length) {
    const gifts = moves.flatMap((m, ply) => m.color !== ownerColor && ["blunder", "mistake", "missed-win"].includes(m.grade) ? [{ ply, loss: m.loss }] : []);
    return primary ?? gifts.toSorted((a, b) => b.loss - a.loss)[0]?.ply ?? last;
  }
  // A mistake with nothing to point at teaches nothing, so the biggest one with a reason goes first.
  // One that can be practised may take its place when it cost about as much, never when it was a small slip.
  const biggest = ranked.find(ply => !hard.has(ply));
  if (biggest === undefined) return primary ?? ranked[0]!;
  return primary !== null && !hard.has(primary) && moves[biggest]!.loss - moves[primary]!.loss <= 10 ? primary : biggest;
}

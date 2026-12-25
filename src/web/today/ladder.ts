import { levelOf } from "../../domain/level.ts";

/** How far each step looks ahead, in single moves. The first one only asks what is attacked. */
export const AHEAD = [null, 0, 1, 2, 3, 4, 6] as const;
export const TOP = AHEAD.length - 1;

/** Where the warm-up stands for this player. Kept between days, so tomorrow goes on from here. */
export type Ladder = {
  step: number;
  /** The last answers on this step, the newest at the end: quick, right (but slow) or missed. */
  last: string;
  /** The first miss is behind us. Until then every quick answer goes one step up. */
  found: boolean;
  /** Boards that were already shown. */
  seen: string[];
};
/** About two weeks of warm-ups. After that a board may come back. */
const SEEN = 150;

/** A rating only says where to start. */
export function startLadder(rating: number | null | undefined): Ladder {
  return { step: [0, 1, 2, 4][levelOf(rating)]!, last: "", found: false, seen: [] };
}

/** An answer within this time came easily, in milliseconds. Every move to look ahead adds some. */
export function quickMs(step: number) {
  const ahead = AHEAD[step];
  return ahead == null ? 12_000 : 10_000 + ahead * 4000;
}

export function answered(ladder: Ladder, board: string, right: boolean, ms: number): Ladder {
  const mark = !right ? "m" : ms <= quickMs(ladder.step) ? "q" : "r";
  const last = (ladder.last + mark).slice(-3), found = ladder.found || !right;
  const seen = [...ladder.seen.filter(id => id !== board), board].slice(-SEEN);
  // Two misses in a row on hard boards are a long time of failing, so that goes down two steps at once.
  const up = last.endsWith(found ? "qqq" : "q"), down = last.split("m").length > 2, far = last.endsWith("mm") && ladder.step > 2;
  const step = Math.max(0, Math.min(TOP, ladder.step + Number(up) - Number(down) - Number(far)));
  return { step, last: up || down ? "" : last, found, seen };
}

/** Looking several moves ahead takes longer on each board, so two minutes would be over after a handful. */
export const warmMinutes = (step: number) => AHEAD[step]! >= 3 ? 3 : 2;

export function validLadder(ladder: Ladder) {
  return !!ladder && Number.isInteger(ladder.step) && ladder.step >= 0 && ladder.step <= TOP &&
    typeof ladder.last === "string" && /^[qrm]{0,3}$/.test(ladder.last) && typeof ladder.found === "boolean" &&
    Array.isArray(ladder.seen) && ladder.seen.length <= SEEN && ladder.seen.every(id => typeof id === "string" && /^[a-z0-9]{1,8}$/.test(id));
}

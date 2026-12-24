// The first real move comes after two minutes. A game against Nemesis needs the most time.
export const minutes = { warm: 2, queue: 10, loss: 5, play: 13 };
// A saved session may still hold a wrap-up (now the closing screen) or a guide (now only on its own page).
export type Phase = keyof typeof minutes | "wrap" | "guide";
export const names = { warm: "Warm-up", queue: "Your mistakes", loss: "Lost game", play: "Nemesis", wrap: "Wrap-up", guide: "Guide" };
export const minute = 60_000;
// Civil dates for streaks and warm-up history, including DST transitions.
// Recall intervals are elapsed time and remain independent of calendar days.
export function day(at = Date.now()) {
  const date = new Date(at);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
}

export function schedule(input: { warm: boolean; queue: boolean; loss: boolean }) {
  const { warm, queue, loss } = input;
  const budget = minutes.queue + (warm ? 0 : minutes.warm) + (loss ? 0 : minutes.loss);
  const blocks: { phase: Phase; duration: number }[] = [];
  function add(phase: Phase, length: number) { blocks.push({ phase, duration: length * minute }); }
  if (warm) add("warm", minutes.warm);
  if (queue) add("queue", budget);
  if (loss) add("loss", minutes.loss);
  add("play", minutes.play + (queue ? 0 : budget));
  return blocks;
}

export type Session = {
  blocks: ReturnType<typeof schedule>; index: number; left: number; paused: boolean; started: number;
  solved: number; missed: number; attempted: string[]; warmRight: number; warmDone: number; warmMs: number;
  matchId?: string; finishedGame?: string; lessonDone?: boolean; current?: string; hinted?: string;
  study?: string; selection?: "blitz" | "rapid";
};

export function begin(blocks: Session["blocks"], started: number): Session {
  return { blocks, index: 0, left: blocks[0]!.duration, started, paused: false,
    solved: 0, missed: 0, attempted: [], warmRight: 0, warmDone: 0, warmMs: 0 };
}
export function phase(s: Session) { return s.blocks[s.index]?.phase; }
// Keep the full budget when a small archive runs out during a block.
// Explicit skips, on the other hand, should shorten the session.
export function redistribute(s: Session) {
  const target = s.blocks.slice(s.index + 1).find(b => b.phase === "queue" || b.phase === "play");
  if (target) target.duration += s.left;
}
export function advance(s: Session) {
  s.index++;
  s.left = s.blocks[s.index]?.duration ?? 0;
  if (s.blocks[s.index - 1]?.phase === "loss") delete s.study;
  delete s.current;
  delete s.hinted;
  s.paused = false;
  skipRetired(s);
}
export function skipRetired(s: Session) {
  if (phase(s) === "wrap" || phase(s) === "guide") advance(s);
}
/** Yesterday's half-finished session is over. Coming back starts a new one. */
export function stale(s: Session, now = Date.now()) {
  return day(now) !== day(s.started) && now - s.started > 6 * 60 * minute;
}
export function tick(s: Session, elapsed: number) {
  if (s.paused) return;
  const spent = Math.min(s.left, Math.max(0, elapsed));
  if (phase(s) === "warm") s.warmMs += spent;
  s.left -= spent;
}
export function speed(s: Session) {
  return s.warmMs >= minute && s.warmDone ? (s.warmRight * minute / s.warmMs).toFixed(1) : null;
}

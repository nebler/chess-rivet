/** Back off while the same position is being scored. Long games can keep
 * progressing indefinitely, but a stalled scan should offer a manual retry. */
export function scanDelay() {
  let position = -1;
  let changedAt = 0;
  return (done: number, now = performance.now()): number | null => {
    if (done !== position) {
      position = done;
      changedAt = now;
    }
    const stalled = now - changedAt;
    if (stalled >= 90_000) return null;
    return stalled < 2_000 ? 500 : stalled < 10_000 ? 1_500 : 5_000;
  };
}

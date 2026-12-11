import { expect, it } from "vitest";
import { scanDelay } from "../../src/web/analysis/shared/scan.ts";

it("backs off and stops polling a stalled scan but lets long games keep progressing", () => {
  const delay = scanDelay();
  expect(delay(0, 0)).toBe(500);
  expect(delay(0, 2500)).toBe(1500);
  expect(delay(0, 30_000)).toBe(5000);
  expect(delay(1, 80_000)).toBe(500);
  expect(delay(2, 160_000)).toBe(500);
  expect(delay(2, 250_000)).toBeNull();
  expect(scanDelay()(2, 250_000)).toBe(500);
});

import { DEFAULT_POSITION } from "chess.js";
import { expect, it, vi } from "vitest";
import { createBotSession, type BotInput } from "../../src/bot/index.ts";
import { maiaPolicy } from "../../src/engines/maia.ts";
import { createEngineService } from "../../src/engines/service.ts";

vi.mock("../../src/engines/maia.ts", () => ({ maiaPolicy: vi.fn() }));
vi.mock("../../src/engines/service.ts", () => ({ createEngineService: vi.fn() }));

const input = (seed: string, ms = 8_000): BotInput => ({
  fen: DEFAULT_POSITION, history: [], seed, targetElo: 1125, deadlineMs: Date.now() + ms,
  style: { version: 1, generation: 1, aggression: 0, minGamesForStyleChange: 3, targetPatterns: [] },
});

it("shares one engine service across matches, bounds Maia, and expires a queued turn", async () => {
  const evaluations = vi.fn(async () => ({ pv: ["e2e4"], cp: 25 }));
  const close = vi.fn(async () => {});
  vi.mocked(createEngineService).mockReturnValue({ evaluate: evaluations, close } as unknown as ReturnType<typeof createEngineService>);
  const policyGates: (() => void)[] = [];
  vi.mocked(maiaPolicy).mockImplementation(() => new Promise((resolve) => {
    policyGates.push(() => resolve(new Map([["e2e4", 1]])));
  }));
  const pool = createBotSession();
  try {
    const first = pool.choose(input("first:1"));
    const second = pool.choose(input("second:3"));
    const expired = expect(pool.choose(input("expired:5", 200))).rejects.toThrow();
    const queued = pool.choose(input("queued:7"));
    await vi.waitFor(() => expect(policyGates).toHaveLength(2));
    await expired;
    expect(evaluations).toHaveBeenCalledTimes(2);
    policyGates[0]!();
    await expect(first).resolves.toMatchObject({ san: "e4" });
    await vi.waitFor(() => expect(policyGates).toHaveLength(3));
    policyGates[1]!();
    policyGates[2]!();
    await expect(Promise.all([second, queued])).resolves.toHaveLength(2);
    expect(createEngineService).toHaveBeenCalledTimes(1);
    expect(evaluations).toHaveBeenCalledTimes(3);
  } finally {
    await pool.close();
  }
  expect(close).toHaveBeenCalledTimes(1);
});

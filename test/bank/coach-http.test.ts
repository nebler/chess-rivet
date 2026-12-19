import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { createBankHttpHandler } from "../../src/server/http.ts";
import type { CoachResult } from "../../src/domain/coach.ts";

it("saves generated and set lessons through the same coach endpoint", async () => {
  const saved: CoachResult[] = [];
  const bank = {
    async coachResults(row?: CoachResult) {
      if (row) saved.push(row);
      return saved;
    },
  };
  const client = { mistakeBank: { getOrCreate: () => bank } };
  const handler = createBankHttpHandler(client as never, { ownerToken: "fixture", enableNemesisGit: false });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/players/test/coach";
    const headers = { authorization: "Bearer fixture", "content-type": "application/json" };
    const result = {
      plan: false, move: false, finish: null, hint: false, revealed: false, seconds: 3, at: Date.now(),
    };
    const post = async (id: string) => {
      const res = await fetch(url, { method: "POST", headers, body: JSON.stringify({ ...result, id }) });
      await res.text();
      return res.status;
    };
    const spot = "spot:free-piece:abcd:24";
    expect(await post(spot)).toBe(200);
    expect(await post("race")).toBe(200);
    expect(await post("spot:free-piece:abcd:bad")).toBe(400);
    expect(await post("unknown")).toBe(400);
    expect(await (await fetch(url, { headers })).json()).toEqual([{ ...result, id: spot }, { ...result, id: "race" }]);
    // Decisions travel with the attempt; a study that claims answers or a malformed step is refused.
    const stepped = async (extra: object) => {
      const res = await fetch(url, { method: "POST", headers, body: JSON.stringify({ ...result, id: spot, ...extra }) });
      await res.text();
      return res.status;
    };
    const step = { side: "other", kind: "move", first: "right", hint: false, revealed: false, tries: 1 };
    expect(await stepped({ mode: "test", seen: true, steps: [step] })).toBe(200);
    expect(saved.at(-1)).toMatchObject({ mode: "test", seen: true, steps: [step] });
    expect(await stepped({ mode: "study", steps: [step] })).toBe(400);
    expect(await stepped({ mode: "test", steps: [{ ...step, first: "maybe" }] })).toBe(400);
    expect(await stepped({ mode: "retest" })).toBe(400);
    // A delayed recall names the position it recalls; only a recall may.
    expect(await stepped({ mode: "recall", of: "spot:free-piece:beef:12", steps: [step] })).toBe(200);
    expect(saved.at(-1)).toMatchObject({ mode: "recall", of: "spot:free-piece:beef:12" });
    expect(await stepped({ mode: "recall", steps: [step] })).toBe(400);
    expect(await stepped({ mode: "practice", of: spot })).toBe(400);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it("checks generated tactics through the owner API and rejects malformed or oversized batches", async () => {
  const seen: unknown[] = [];
  const handler = createBankHttpHandler({ mistakeBank: { getOrCreate: () => ({}) } } as never, {
    ownerToken: "fixture",
    enableNemesisGit: false,
    verifyClaims: async (claims) => {
      seen.push(...claims);
      return claims.map(() => ({ holds: null, reason: "unavailable" as const }));
    },
  });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/players/test/coach/verify";
    const post = (body: unknown, token = "fixture") =>
      fetch(url, { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify(body) });
    const claim = { kind: "gain", fen: "4k3/8/8/3q4/8/2N5/8/4K3 w - - 0 1", played: "e1f2", proposed: "c3d5" };
    const ok = await post({ claims: [claim] });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ checks: [{ holds: null, reason: "unavailable" }] });
    expect(seen).toEqual([claim]);
    for (const bad of [{ claims: [] }, { claims: Array(9).fill(claim) }, { claims: [{ ...claim, proposed: "c3d4" }] }, {}]) {
      const res = await post(bad);
      await res.text();
      expect(res.status).toBe(400);
    }
    const denied = await post({ claims: [claim] }, "wrong");
    await denied.text();
    expect(denied.status).toBe(401);
    expect(seen).toHaveLength(1);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

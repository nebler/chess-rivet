import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createBankHttpHandler } from "../../src/server/http.ts";
import { begin, schedule } from "../../src/web/today/clock.ts";

it("persists per-player sessions, warm-up history and filters without accepting stale tab saves", async () => {
  const studyDir = await mkdtemp(join(tmpdir(), "today-state-"));
  const handler = createBankHttpHandler({} as never, { ownerToken: "fixture", studyDir, enableNemesisGit: false });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const request = (player: string, data?: unknown, token = "fixture") =>
      fetch(base + "/api/players/" + player + "/today/state", {
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        ...(data !== undefined && { method: "POST", body: JSON.stringify(data) }),
      });
    const session = begin(schedule({ warm: 2, queue: true, loss: true }), 100);
    session.paused = true;
    const book = { writer: "phone", sequence: 2, base: "", value: { days: [1], warm: { step: 3, last: "qr", found: true, seen: ["1x2y"] }, session } };
    expect((await request("one", { book }, "invalid")).status).toBe(401);
    expect(await (await request("one")).json()).toEqual({});
    expect(await readdir(studyDir)).toEqual([]);
    expect((await request("ONE", { book })).status).toBe(200);
    const selection = { writer: "laptop", sequence: 1, base: "", value: "rapid" };
    expect((await request("one", { selection })).status).toBe(200);
    expect((await request("one", { book: { ...book, sequence: 1 } })).status).toBe(409);
    expect(await (await request("one")).json()).toEqual({ book, selection });
    expect(await (await request("two")).json()).toEqual({});
    const finished = { writer: "laptop", sequence: 2, base: "phone:2", value: { ...book.value, session: undefined, since: 100 } };
    expect((await request("one", { book: finished })).status).toBe(200);
    expect((await request("one", { book: { ...book, sequence: 3 } })).status).toBe(409);
    expect((await request("one", { selection: { ...selection, value: "bad" } })).status).toBe(400);
    expect((await request("one", { book: { ...book, value: { ...book.value, warm: { ...book.value.warm, step: 99 } } } })).status).toBe(400);
    // A book from before the steps, with its answers per minute.
    expect((await request("old", { book: { ...book, value: { days: [1], scores: { 1: "2.5" } } } })).status).toBe(200);
    expect((await request("one", { book: { ...book, value: { ...book.value, session: { ...session, study: "https://example.org" } } } })).status).toBe(400);
    expect(await (await request("one")).json()).toEqual({ book: finished, selection });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(studyDir, { recursive: true, force: true });
  }
});

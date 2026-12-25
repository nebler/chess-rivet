import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createBankHttpHandler } from "../../src/server/http.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

async function serve(localAutoLogin: boolean) {
  // The route answers before any actor lookup, so no client is needed.
  const handler = createBankHttpHandler({} as never, {
    ownerToken: "secret",
    defaultPlayerId: "nebleroni",
    enableNemesisGit: false,
    localAutoLogin,
  });
  const server = createServer((req, res) => void handler(req, res));
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return (server.address() as AddressInfo).port;
}

function get(port: number, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: "/api/local-session", headers }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("local sign-in", () => {
  it("hands the session to a same-machine browser", async () => {
    const port = await serve(true);
    const res = await get(port, { "sec-fetch-site": "same-origin" });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ player: "nebleroni", token: "secret" });
  });

  it("refuses foreign host names, cross-site requests and servers without local sign-in", async () => {
    const port = await serve(true);
    expect((await get(port, { host: "evil.example" })).status).toBe(404);
    expect((await get(port, { "sec-fetch-site": "cross-site" })).status).toBe(404);
    expect((await get(await serve(false))).status).toBe(404);
    // A proxy or tunnel on this machine speaks for people who are not here.
    for (const header of ["x-forwarded-for", "forwarded", "x-real-ip", "via"]) expect((await get(port, { [header]: "203.0.113.9" })).status).toBe(404);
  });
});

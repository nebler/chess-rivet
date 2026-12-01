import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.argv[2] === "--child") {
  const { setup } = await import("rivetkit");
  const registry = setup({
    use: {}, startEngine: true, startServices: false,
    engineHost: "127.0.0.1", enginePort: Number(process.argv[3]), noWelcome: true,
  });
  try {
    await registry.startAndWait();
    const response = await fetch(`http://127.0.0.1:${process.argv[3]}/health`);
    console.log("ENGINE HEALTH", await response.text());
    if (process.send) process.send("ready");
    if (process.argv[4] === "hold") await once(process, "message");
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    await registry.shutdown();
  }
} else {
  const dir = await mkdtemp(join(tmpdir(), "engine-probe-"));
  const listener = createServer((req, res) => {
    if (req.method !== "GET" || req.url !== "/health") {
      res.writeHead(404).end();
      return;
    }
    console.log("UNRELATED SERVER", req.method, req.url);
    res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
  });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  function start(mode) {
    return spawn(process.execPath, [fileURLToPath(import.meta.url), "--child", String(port), mode], {
      env: { ...process.env, RIVETKIT_STORAGE_PATH: dir }, stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
  }
  try {
    const [collision] = await once(start("exit"), "exit");
    console.log("COLLISION EXIT", collision);
    await new Promise((resolve) => listener.close(resolve));
    const engine = start("hold");
    const finished = once(engine, "exit");
    try {
      await Promise.race([once(engine, "message"), finished.then(() => { throw Error("Engine exited before ready"); })]);
      const [reuse] = await once(start("exit"), "exit");
      console.log("GENUINE ENGINE REUSE EXIT", reuse);
      if (collision !== 1 || reuse !== 0) process.exitCode = 1;
    } finally {
      if (engine.connected) engine.send("stop");
      const [free] = await finished;
      console.log("FREE PORT CONTROL EXIT", free);
      if (free !== 0) process.exitCode = 1;
    }
  } finally {
    if (listener.listening) listener.close();
    await rm(dir, { recursive: true, force: true });
  }
}

import type { ChildProcess } from "node:child_process";

const children = new Map<ChildProcess, Promise<void>>();

export function trackEngineProcess(child: ChildProcess): void {
  const closed = new Promise<void>((resolve) => {
    child.once("close", () => {
      children.delete(child);
      resolve();
    });
  });
  children.set(child, closed);
}

/** Wait for dedicated and per-move engine workers to exit before the server does. */
export async function stopChessEngineProcesses(): Promise<void> {
  const active = [...children];
  for (const [child] of active) child.kill("SIGKILL");
  await Promise.all(active.map(([, closed]) => closed));
}

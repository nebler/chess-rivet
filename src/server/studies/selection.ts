import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { focuses, type Focus } from "../../domain/study.ts";

// Same revision as scripts/jom/setup.sh. Load only for a selection, so historical
// replay and coaching also work in a checkout without the private Jom packages.
const source = resolve(".data/jom/0a72634bc174e5585ae65c69a6be3d89cb15b8f3/ledger/src");
export const hasLedger = () => existsSync(source + "/ledger.ts");

export async function selectPlan(file: string, treeId: string, player: string, focus: Focus) {
  const [{ Ledger }, { SqliteStore }] = await Promise.all([
    import(source + "/ledger.ts"), import(source + "/store.ts"),
  ]);
  const store = new SqliteStore(file);
  // In-process capabilities are scoped to this already authenticated owner operation.
  const fork = randomUUID(), approve = randomUUID();
  try {
    const ledger = new Ledger({
      treeId, store, tools: {},
      verifyGrant(grant: string, scope: string) {
        if (scope === "fork" && grant === fork) return { branch: "0" };
        if (scope === "approve" && grant === approve) return { by: player };
        throw Error("Unexpected ledger scope");
      },
    });
    const { children, forkPoint, ledgerId } = await ledger.prepareFork({
      grant: fork, opId: "coach", parent: "0", count: focuses.length, kind: "attempt",
    });
    await ledger.activateFork({ grant: fork, ledgerId, forkPoint, created: children });
    const winner = children[focuses.indexOf(focus)];
    const { fenced } = await ledger.select({ grant: approve, ledgerId, forkPoint, winner });
    if (!winner || fenced.includes(winner) || children.some((id: string) => id !== winner && !fenced.includes(id))) {
      throw Error("Incomplete plan selection");
    }
    return { ledgerId, forkPoint, winner, fenced };
  } finally { store.close(); }
}

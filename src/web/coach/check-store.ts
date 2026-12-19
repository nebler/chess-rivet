import { CHECK_VERSION, type ClaimCheck } from "../../domain/tactic-check.ts";

const storeKey = (player: string) => "sense:check:v" + CHECK_VERSION + ":" + player;
type Entry = [string, ClaimCheck];

// Keep the archive separate from the PGN scan cache. Append only the new batch,
// so checking old games does not evict results needed on the next visit.
async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("sense-checks", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("checks");
    req.onsuccess = () => resolve(req.result);
    req.onerror = req.onblocked = () => reject(new Error("Check storage unavailable"));
  });
}

async function transaction(player: string, entries?: Entry[]): Promise<Entry[]> {
  const db = await database();
  try {
    return await new Promise<Entry[]>((resolve, reject) => {
      const prefix = storeKey(player);
      const tx = db.transaction("checks", entries ? "readwrite" : "readonly");
      const store = tx.objectStore("checks");
      tx.onabort = () => reject(tx.error);
      if (entries) {
        for (const entry of entries) store.put(entry, [prefix, entry[0]]);
        tx.oncomplete = () => resolve([]);
      } else {
        const request = store.getAll(IDBKeyRange.bound([prefix], [prefix, []]));
        tx.oncomplete = () => resolve(request.result);
      }
    });
  } finally {
    db.close();
  }
}

export async function loadChecks(player: string) {
  const map = new Map<string, ClaimCheck>();
  function merge(entries: Entry[]) {
    for (const [k, v] of entries)
      if (typeof k === "string" && typeof v?.holds === "boolean" && typeof v.reason === "string") map.set(k, v);
  }
  try {
    merge(JSON.parse(localStorage.getItem(storeKey(player)) ?? "[]"));
  } catch { /* Optional fallback. */ }
  try {
    merge(await transaction(player));
  } catch { /* Private browsing or unavailable IndexedDB. */ }
  return map;
}

export async function saveChecks(player: string, entries: Entry[], checks: Map<string, ClaimCheck>) {
  try {
    await transaction(player, entries);
  } catch {
    try {
      localStorage.setItem(storeKey(player), JSON.stringify([...checks]));
    } catch { /* Results remain in memory. */ }
  }
}

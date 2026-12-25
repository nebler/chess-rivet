import type { Credentials } from "../games/api.ts";
import { phase, skipRetired, stale } from "./clock.ts";
import { finish, isTimeControl, newer, validBook, validUpdate, version, type Checkpoint, type RecordBook, type TodayState } from "./record.ts";

const writer = crypto.randomUUID();
let sequence = 0;
const stores = new Map<string, ReturnType<typeof createStore>>();

function createStore(credentials: Credentials) {
  const player = credentials.player.toLowerCase();
  const url = "/api/players/" + encodeURIComponent(player) + "/today/state";
  const headers = { authorization: "Bearer " + credentials.token, "content-type": "application/json" };
  const state: TodayState = {};
  const key = (part: keyof TodayState) => "chess-sense:today:2:" + player + ":" + part;
  let stale = false;

  function cache(part: keyof TodayState) {
    try { localStorage.setItem(key(part), JSON.stringify(state[part])); } catch { /* Storage may be disabled. */ }
  }
  async function send(part: keyof TodayState) {
    const item = state[part]!;
    try {
      const response = await fetch(url, { method: "POST", headers, keepalive: true,
        body: JSON.stringify({ [part]: item }), signal: AbortSignal.timeout(8000) });
      if (response.status !== 409 || item !== state[part]) return;
      const latest: TodayState = await response.json();
      if (item !== state[part]) return;
      Object.assign(state, { [part]: latest[part] });
      cache(part);
      if (part === "book") {
        stale = true;
        window.dispatchEvent(new Event("today:conflict"));
      }
    } catch { /* Replay the cached checkpoint on reconnect. */ }
  }
  function save<K extends keyof TodayState>(part: K, value: NonNullable<TodayState[K]>["value"]) {
    if (part === "book" && stale) return;
    const previous = state[part];
    if (previous && JSON.stringify(previous.value) === JSON.stringify(value)) return;
    const base = previous?.writer === writer ? previous.base : version(previous);
    Object.assign(state, { [part]: { base, writer, sequence: ++sequence, value: structuredClone(value) } });
    cache(part);
    void send(part);
  }

  async function hydrate() {
    let remote: TodayState | undefined;
    try {
      const response = await fetch(url, { headers, cache: "no-store", signal: AbortSignal.timeout(4000) });
      if (response.ok) remote = await response.json();
    } catch { /* Fall back to the last local checkpoint. */ }
    for (const part of ["book", "selection"] as const) {
      let local: Checkpoint<unknown> | undefined;
      try {
        const raw = localStorage.getItem(key(part));
        if (raw) {
          const saved = JSON.parse(raw);
          if (validUpdate({ [part]: saved })) local = saved;
        }
      } catch { /* Ignore corrupt or unavailable storage. */ }
      const current = remote?.[part];
      if (local && (!remote || newer(local, current))) {
        Object.assign(state, { [part]: local });
        if (remote) await send(part);
      } else if (current) {
        Object.assign(state, { [part]: current });
        cache(part);
      } else if (!local) {
        // Import a pre-sync browser once, only when this player has no server copy.
        try {
          if (part === "book") {
            const book: RecordBook = JSON.parse(localStorage.getItem("chess-sense:session:1:" + player) ?? "null");
            if (validBook(book)) save("book", book);
          } else {
            const choice = localStorage.getItem("chess-sense:time:" + player);
            if (isTimeControl(choice)) save("selection", choice);
          }
        } catch { /* No legacy data. */ }
      }
    }
    window.addEventListener("online", () => {
      for (const part of ["book", "selection"] as const) if (state[part]?.writer === writer) void send(part);
    });
  }
  return { state, save, ready: hydrate() };
}

export function storeFor(player: string) { return stores.get(player.toLowerCase()); }
export async function loadBook(credentials: Credentials): Promise<RecordBook> {
  const store = storeFor(credentials.player) ?? createStore(credentials);
  stores.set(credentials.player.toLowerCase(), store);
  await store.ready;
  const book: RecordBook = structuredClone(store.state.book?.value ?? { days: [] });
  // Answers per minute, from when every board asked the same. They mean nothing next to the steps of today.
  delete (book as { scores?: unknown }).scores;
  if (book.session) skipRetired(book.session);
  // An old session ended when it was left, not now: today is still open.
  if (book.session && stale(book.session)) finish(book, book.session.started);
  if (book.session && !phase(book.session)) finish(book);
  return book;
}
export function saveBook(player: string, book: RecordBook) {
  storeFor(player)?.save("book", book);
}

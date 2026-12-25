import { ownerJson, type Credentials, type ImportProgress } from "./api.ts";
import { el, link } from "./dom.ts";

/**
 * While a first import is checked, the other pages look emptier than they are. One line says so, then goes.
 * Thirty games fill every page. The rest of a long history can take hours and changes little.
 */
export function checkingNote(before: HTMLElement, credentials: Credentials, enough = 30) {
  const note = el("p", "Checking your games. The first one is ready in a minute or two.");
  note.className = "drill-meta checking-note";
  let empty = false;
  async function update() {
    const data = await ownerJson<ImportProgress>(credentials, "import-progress").catch(() => null);
    // Whoever came here to pass the time gets called back, and the line stays until they go.
    if (empty && data?.gamesReviewed) { note.replaceChildren("The first results are ready. ", link("See your mistakes", "/games", "review-link")); return; }
    const left = data ? data.gamesFound - data.gamesReviewed - data.gamesFailed : 0;
    if (!data || data.gamesReviewed >= enough || data.discoveryStatus !== "discovering" && left <= 0) { note.remove(); return; }
    // One new game after a day of playing is not worth a line.
    if (data.gamesReviewed && left < 5) { note.remove(); return; }
    empty = !data.gamesReviewed;
    if (!empty) note.textContent = "Still checking your games. More in a few minutes.";
    if (!note.isConnected) before.before(note);
    window.setTimeout(() => void update(), empty ? 4000 : 15_000);
  }
  void update();
}

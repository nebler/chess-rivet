import { ownerJson, type Credentials, type ImportProgress } from "./api.ts";
import { el } from "./dom.ts";

/**
 * While a first import is checked, the other pages look emptier than they are. One line says so, then goes.
 * Thirty games fill every page. The rest of a long history can take hours and changes little.
 */
export function checkingNote(before: HTMLElement, credentials: Credentials, enough = 30) {
  const note = el("p", "Still checking your games. More in a few minutes.");
  note.className = "drill-meta checking-note";
  async function update() {
    const data = await ownerJson<ImportProgress>(credentials, "import-progress").catch(() => null);
    const left = data ? data.gamesFound - data.gamesReviewed - data.gamesFailed : 0;
    if (!data || data.gamesReviewed >= enough || data.discoveryStatus !== "discovering" && left <= 0) { note.remove(); return; }
    // One new game after a day of playing is not worth a line.
    if (data.gamesReviewed && left < 5) { note.remove(); return; }
    if (!note.isConnected) before.before(note);
    window.setTimeout(() => void update(), 15_000);
  }
  void update();
}

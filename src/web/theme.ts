/**
 * The colour theme: light or dark (themes.css), chosen in the header and kept in localStorage.
 * With no saved choice it follows the system setting.
 * index.html applies the saved theme before first paint; this module draws the switcher and
 * keeps the browser's theme colour in step.
 */

export const THEMES = [
  { id: "light", name: "Light" },
  { id: "dark", name: "Dark" },
] as const;
export type ThemeId = typeof THEMES[number]["id"];
export const DEFAULT_THEME: ThemeId = "light";
const storageKey = "chess-rivet:theme";
export const THEME_EVENT = "chess-rivet:theme";

const isTheme = (value: unknown): value is ThemeId => THEMES.some((theme) => theme.id === value);

export function currentTheme(): ThemeId {
  const value = document.documentElement.dataset.theme;
  return isTheme(value) ? value : DEFAULT_THEME;
}

function syncThemeColor() {
  const band = getComputedStyle(document.documentElement).getPropertyValue("--band").trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", band);
}

export function setTheme(id: ThemeId) {
  document.documentElement.dataset.theme = id;
  try { localStorage.setItem(storageKey, id); } catch { /* The choice lasts for this page only. */ }
  syncThemeColor();
  window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: id }));
}

/** Two swatch radios: arrow keys move between them, the browser handles focus and checked state. */
export function mountThemeSwitch(group: HTMLFieldSetElement) {
  const now = currentTheme();
  for (const theme of THEMES) {
    const label = document.createElement("label");
    label.className = "theme-swatch";
    label.dataset.themeSwatch = theme.id;
    label.title = theme.name;
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "theme";
    input.value = theme.id;
    input.checked = theme.id === now;
    input.addEventListener("change", () => { if (input.checked) setTheme(theme.id); });
    const swatch = document.createElement("span");
    swatch.className = "swatch";
    swatch.setAttribute("aria-hidden", "true");
    swatch.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${theme.id === "light"
      ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>'
      : '<path d="M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z"/>'}</svg>`;
    const name = document.createElement("span");
    name.className = "sr";
    name.textContent = theme.name;
    label.append(input, swatch, name);
    group.append(label);
  }
  syncThemeColor();
}

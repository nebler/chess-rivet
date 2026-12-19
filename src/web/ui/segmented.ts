/**
 * The one segmented control: a row of choices where exactly one is on.
 * The links navigate and the current page is marked. Tab lists that switch a view in place
 * (Lessons, Review time class) keep their own keyboard handling and share the look through
 * the .an-tabs / .rv-tabs class names in ui.css.
 */
export interface Segment { readonly label: string; readonly icon?: string }
export interface SegmentLink extends Segment { readonly href: string; readonly current?: boolean }

export function segmentedLinks(label: string, items: readonly SegmentLink[]) {
  const nav = document.createElement("nav");
  nav.className = "ui-seg";
  nav.setAttribute("aria-label", label);
  for (const item of items) {
    const link = document.createElement("a");
    link.href = item.href;
    if (item.icon) link.innerHTML = item.icon;
    const text = document.createElement("span");
    text.textContent = item.label;
    link.append(text);
    if (item.current) link.setAttribute("aria-current", "page");
    nav.append(link);
  }
  return nav;
}

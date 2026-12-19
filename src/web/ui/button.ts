/** The three buttons of the app. All share one height; only the weight of the surface differs. */
export type ButtonKind = "primary" | "secondary" | "quiet";

const classes: Record<ButtonKind, string> = {
  primary: "ui-button button-primary",
  secondary: "ui-button control",
  quiet: "ui-button control quiet",
};

export function uiButton(label: string, run: () => void, kind: ButtonKind = "secondary") {
  const node = document.createElement("button");
  node.type = "button";
  node.className = classes[kind];
  node.dataset.kind = kind;
  node.textContent = label;
  node.addEventListener("click", run);
  return node;
}

/** A link that looks like a button, for actions that open another page. */
export function uiLinkButton(label: string, href: string, kind: ButtonKind = "secondary") {
  const node = document.createElement("a");
  node.href = href;
  node.className = classes[kind];
  node.dataset.kind = kind;
  node.textContent = label;
  return node;
}

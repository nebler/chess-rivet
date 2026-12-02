export function el<K extends keyof HTMLElementTagNameMap>(tag: K, ...children: Array<Node | string>) {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
}

export function link(text: string, href: string, className = "") {
  const node = el("a", text);
  node.href = href;
  node.className = className;
  return node;
}

export function button(text: string, action: () => void) {
  const node = el("button", text);
  node.type = "button";
  node.className = "control";
  node.addEventListener("click", action);
  return node;
}

export function message(text: string, role = "status") {
  const node = el("p", text);
  node.setAttribute("role", role);
  return node;
}

export function errorText(error: unknown) {
  return error instanceof TypeError || error instanceof DOMException
    ? "Could not reach the server."
    : error instanceof Error ? error.message : "Something went wrong.";
}

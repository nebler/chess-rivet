import { uiButton, uiLinkButton } from "./button.ts";

/** The only words these states use by default. A caller may pass a more exact sentence. */
export const stateWords = {
  loading: "Loading",
  tryAgain: "Try again",
  offline: "Could not reach the server.",
  failed: "Something went wrong.",
} as const;

/**
 * Loading, empty and error states. Every route shows the same block: one sentence and at most
 * one action. Errors always come with a way to try again.
 */
function block(state: "loading" | "empty" | "error", role: "status" | "alert") {
  const node = document.createElement("div");
  node.className = "ui-state";
  node.dataset.state = state;
  node.setAttribute("role", role);
  return node;
}

function line(text: string) {
  const node = document.createElement("p");
  node.className = "ui-state-text";
  node.textContent = text;
  return node;
}

function dots() {
  const node = document.createElement("span");
  node.className = "m-thinking";
  node.setAttribute("aria-hidden", "true");
  node.append(document.createElement("i"), document.createElement("i"), document.createElement("i"));
  return node;
}

/** `board` reserves the place of the position that is about to appear. */
export function loadingState(options: { label?: string; board?: boolean } = {}) {
  const node = block("loading", "status");
  if (options.board) {
    const board = document.createElement("div");
    board.className = "ui-state-board";
    board.setAttribute("aria-hidden", "true");
    node.append(board);
  }
  // The dots carry the "still working" meaning, so the sentence needs no trailing ellipsis.
  const text = line((options.label ?? stateWords.loading).replace(/[.…]+$/, ""));
  text.append(dots());
  node.append(text);
  return node;
}

export interface StateAction { readonly label: string; readonly href?: string; readonly run?: () => void; readonly primary?: boolean }

function actionNode(action: StateAction) {
  const kind = action.primary ? "primary" : "secondary";
  if (!action.href) return uiButton(action.label, action.run ?? (() => {}), kind);
  const node = uiLinkButton(action.label, action.href, kind);
  if (action.run) node.addEventListener("click", action.run);
  return node;
}

/** Nothing to show yet: say what is missing and offer the one way forward. */
export function emptyState(options: { title?: string; text: string; action?: StateAction }) {
  const node = block("empty", "status");
  if (options.title) {
    const title = document.createElement("p");
    title.className = "ui-state-title";
    title.textContent = options.title;
    node.append(title);
  }
  node.append(line(options.text));
  if (options.action) node.append(actionNode({ primary: true, ...options.action }));
  return node;
}

export function errorMessage(error: unknown) {
  if (typeof error === "string") return error;
  return error instanceof TypeError || error instanceof DOMException
    ? stateWords.offline
    : error instanceof Error && error.message ? error.message : stateWords.failed;
}

/** One sentence and "Try again". With no `retry`, the page reloads. */
export function errorState(error: unknown, retry?: () => void, label: string = stateWords.tryAgain) {
  const node = block("error", "alert");
  node.append(line(errorMessage(error)), actionNode({ label, run: retry ?? (() => location.reload()) }));
  return node;
}

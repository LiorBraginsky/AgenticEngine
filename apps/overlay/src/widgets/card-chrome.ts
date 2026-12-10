/**
 * Shared chrome of the widget cards (redesign v1, board R-WGT): the round × close button and
 * the theme the cards draw in. DOM only, createElement/textContent, no innerHTML.
 */
import { icon } from "../ui/ds.js";

/**
 * The card's close control: a 22 px round icon button in the top-right corner. Keeps the
 * `.cp-close` class the dismiss tests and Escape routing rely on; the accessible name is "Close".
 */
export function closeButton(onClose: () => void, title = "Close (Esc)"): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "cp-close card-close";
  b.setAttribute("aria-label", "Close");
  b.title = title;
  b.appendChild(icon("x", 12));
  b.addEventListener("click", onClose);
  return b;
}

/** Dark when the window pins data-theme="dark", or follows macOS and macOS is dark. */
export function isDarkTheme(doc: Document = document, matchMedia: (q: string) => { matches: boolean } = (q) => window.matchMedia(q)): boolean {
  const pinned = doc.documentElement.getAttribute("data-theme");
  if (pinned === "dark") return true;
  if (pinned === "light") return false;
  return matchMedia("(prefers-color-scheme: dark)").matches;
}

import { icon } from "../ui/ds.js";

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

export function isDarkTheme(doc: Document = document, matchMedia: (q: string) => { matches: boolean } = (q) => window.matchMedia(q)): boolean {
  const pinned = doc.documentElement.getAttribute("data-theme");
  if (pinned === "dark") return true;
  if (pinned === "light") return false;
  return matchMedia("(prefers-color-scheme: dark)").matches;
}

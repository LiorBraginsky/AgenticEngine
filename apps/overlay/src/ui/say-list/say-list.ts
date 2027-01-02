import { el } from "../dom/dom.js";

export function sayList(phrases: readonly string[]): HTMLElement {
  return el("ul", "ds-says", phrases.map((said) => el("li", undefined, [`“${said}”`])));
}

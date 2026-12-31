import { el } from "../dom/dom.js";

export function showPageTitle(title: HTMLElement, text: string, mark?: Element): void {
  title.replaceChildren(...(mark === undefined ? [text] : [el("span", "ds-title-mark", [mark]), text]));
  title.classList.toggle("ds-title-marked", mark !== undefined);
}

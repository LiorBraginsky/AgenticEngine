import { el } from "../dom/dom.js";

export function showPageTitle(title: HTMLElement, text: string, mark?: Element, sub?: string): void {
  const name = el("span", "ds-title-name", [text]);
  name.id = `${title.id || "page"}-name`;
  const words = sub === undefined ? text : el("span", "ds-title-words", [name, el("span", "ds-title-sub", [sub])]);
  title.replaceChildren(...(mark === undefined ? [words] : [el("span", "ds-title-mark", [mark]), words]));
  title.classList.toggle("ds-title-marked", mark !== undefined);
  if (sub === undefined) title.removeAttribute("aria-labelledby");
  else title.setAttribute("aria-labelledby", name.id);
}

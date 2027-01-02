import { el } from "../dom/dom.js";

export function showPageTitle(title: HTMLElement, text: string, mark?: Element, sub?: string): void {
  const name = el("span", "ds-title-name", [text]);
  name.id = `${title.id || "page"}-name`;
  const about = el("span", "ds-title-sub", [sub]);
  about.id = `${title.id || "page"}-about`;
  const words = sub === undefined ? text : el("span", "ds-title-words", [name, about]);
  title.replaceChildren(...(mark === undefined ? [words] : [el("span", "ds-title-mark", [mark]), words]));
  title.classList.toggle("ds-title-marked", mark !== undefined);
  for (const [attr, part] of [["aria-labelledby", name], ["aria-describedby", about]] as const) {
    if (sub === undefined) title.removeAttribute(attr);
    else title.setAttribute(attr, part.id);
  }
}

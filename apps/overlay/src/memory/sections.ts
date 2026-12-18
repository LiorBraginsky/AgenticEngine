/**
 * The Memory window's home: a list of sections. A later section (e.g. character settings) is one
 * more descriptor here plus its view in the controller.
 */
import { group, icon } from "../ui/ds.js";

export type SectionId = "history" | "facts";

export interface SectionDescriptor {
  readonly id: SectionId;
  readonly title: string;
  readonly description: string;
}

export const SECTIONS: readonly SectionDescriptor[] = [
  { id: "history", title: "History", description: "Everything you and Engine said, latest at the bottom." },
  { id: "facts", title: "Facts", description: "What Engine knows about you." },
];

/** One row per section: its title and one quiet line; a click or Enter opens it. */
export function renderHome(el: HTMLElement, sections: readonly SectionDescriptor[], onOpen: (id: SectionId) => void): void {
  const rows = sections.map((s) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ds-row mem-section";
    btn.dataset.section = s.id;
    const text = document.createElement("span");
    text.className = "ds-row-text";
    const title = document.createElement("span");
    title.className = "ds-row-label mem-section-title";
    title.textContent = s.title;
    const sub = document.createElement("span");
    sub.className = "ds-row-sub mem-section-sub";
    sub.textContent = s.description;
    text.append(title, sub);
    const chevron = document.createElement("span");
    chevron.className = "mem-chevron";
    chevron.appendChild(icon("back", 14));
    btn.append(text, chevron);
    btn.addEventListener("click", () => onOpen(s.id));
    return btn;
  });
  el.replaceChildren(group({}, rows));
}

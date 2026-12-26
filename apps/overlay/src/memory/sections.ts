import { el as makeEl, group, icon, pressRow } from "../ui/index.js";

export type SectionId = "now" | "history" | "facts";

export interface SectionDescriptor {
  readonly id: SectionId;
  readonly title: string;
  readonly description: string;
}

export const SECTIONS: readonly SectionDescriptor[] = [
  { id: "now", title: "Right now", description: "What Engine keeps in mind from this conversation." },
  { id: "history", title: "History", description: "Everything you and Engine said, latest at the bottom." },
  { id: "facts", title: "Facts", description: "What Engine knows about you." },
];

export function renderHome(el: HTMLElement, sections: readonly SectionDescriptor[], onOpen: (id: SectionId) => void): void {
  const words = (className: string, text: string): HTMLElement => makeEl("span", className, [text]);
  const rows = sections.map((s) => pressRow({
    title: words("mem-section-title", s.title),
    sub: words("mem-section-sub", s.description),
    aside: makeEl("span", "mem-chevron", [icon("back", 14)]),
    className: "mem-section",
    attrs: { "data-section": s.id },
    onClick: () => onOpen(s.id),
  }));
  el.replaceChildren(group({}, rows));
}

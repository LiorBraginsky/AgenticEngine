import { el, group, icon, pressRow } from "../ui/index.js";
import { SECTIONS, type SectionDescriptor, type SectionId } from "./sections.js";

export function sectionRow({ id, title, description }: SectionDescriptor, onOpen: (id: SectionId) => void): HTMLButtonElement {
  return pressRow({
    title: el("span", "mem-section-title", [title]),
    sub: el("span", "mem-section-sub", [description]),
    aside: el("span", "mem-chevron", [icon("next", 14)]),
    className: "mem-section",
    attrs: { "data-section": id },
    onClick: () => onOpen(id),
  });
}

export function renderHome(host: HTMLElement, onOpen: (id: SectionId) => void): void {
  host.replaceChildren(group({}, SECTIONS.map((s) => sectionRow(s, onOpen))));
}

export function sectionHosts(): Readonly<Record<SectionId, HTMLElement>> {
  const hosts = SECTIONS.map(({ id, title }) => {
    const host = el("section", `mem-body mem-${id}`);
    host.id = `mem-${id}`;
    host.setAttribute("aria-label", title);
    return [id, host] as const;
  });
  return Object.fromEntries(hosts) as Record<SectionId, HTMLElement>;
}

import { el, icon, type IconName } from "../ds.js";

export type Lead = IconName | Element;

export interface RowLook {
  label: string;
  note?: string;
  aside?: string | Element;
  lead?: Lead;
  lang?: string;
  tick?: boolean;
}

export function rowNode({ label, note, aside, lead, lang, tick }: RowLook): HTMLElement {
  const second = note === undefined ? null : el("span", "dd-note", [note]);
  const right = aside === undefined ? null : el("span", "dd-aside", [aside]);
  if (lang !== undefined) for (const node of [second, right]) node?.setAttribute("lang", lang);
  const node = el("div", "dd-option", [
    lead === undefined ? null : el("span", "dd-lead", [typeof lead === "string" ? icon(lead) : lead]),
    el("span", "dd-text", [el("span", "dd-label", [label]), second]),
    right,
    tick === true ? el("span", "dd-tick", [icon("check", 14)]) : null,
  ]);
  node.setAttribute("role", "option");
  node.toggleAttribute("data-note", second !== null);
  return node;
}

export function tileNode(): HTMLElement {
  const tile = el("div", "dd-tile");
  tile.setAttribute("role", "presentation");
  tile.hidden = true;
  return tile;
}

export function moveTile(tile: HTMLElement, to: HTMLElement | null, jump: boolean): void {
  tile.parentElement?.querySelector("[data-active]")?.removeAttribute("data-active");
  tile.hidden = to === null;
  if (to === null) return;
  to.setAttribute("data-active", "");
  tile.toggleAttribute("data-jump", jump);
  tile.style.transform = `translateY(${to.offsetTop}px)`;
  tile.style.height = `${to.offsetHeight}px`;
}

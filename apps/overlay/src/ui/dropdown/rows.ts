import { el, icon, type IconName } from "../ds.js";

export type Lead = IconName | Element;

export interface RowLook {
  label: string;
  note?: string | Element;
  aside?: string | Element;
  lead?: Lead;
  lang?: string;
  tick?: boolean;
}

function parts({ label, note, aside, lead, lang }: RowLook): (HTMLElement | null)[] {
  const second = note === undefined ? null : el("span", "dd-note", [note]);
  const right = aside === undefined ? null : el("span", "dd-aside", [aside]);
  if (lang !== undefined) for (const node of [second, right]) node?.setAttribute("lang", lang);
  return [
    lead === undefined ? null : el("span", "dd-lead", [typeof lead === "string" ? icon(lead) : lead]),
    el("span", "dd-text", [el("span", "dd-label", [label]), second]),
    right,
  ];
}

const tickNode = (tick = false): HTMLElement | null => (tick ? el("span", "dd-tick", [icon("check", 14)]) : null);

export function rowNode(look: RowLook): HTMLElement {
  const node = el("div", "dd-option", [...parts(look), tickNode(look.tick)]);
  node.setAttribute("role", "option");
  node.toggleAttribute("data-note", look.note !== undefined);
  return node;
}

export interface GridRow {
  node: HTMLElement;
  cell: HTMLElement;
  side?: HTMLElement;
}

export function gridRowNode(look: RowLook, control?: Element): GridRow {
  const cell = el("div", "dd-cell", parts(look));
  const side = control === undefined ? undefined : el("div", "dd-side", [control]);
  const node = el("div", "dd-option", [cell, side, tickNode(look.tick)]);
  node.setAttribute("role", "row");
  for (const c of [cell, side]) c?.setAttribute("role", "gridcell");
  node.toggleAttribute("data-note", look.note !== undefined);
  return { node, cell, ...(side === undefined ? {} : { side }) };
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
  const box = to.closest(".dd-list");
  const isElsewhere = box !== null && box !== tile.parentElement;
  if (isElsewhere) box.prepend(tile);
  to.setAttribute("data-active", "");
  tile.toggleAttribute("data-jump", jump || isElsewhere);
  tile.style.transform = `translateY(${to.offsetTop}px)`;
  tile.style.height = `${to.offsetHeight}px`;
}

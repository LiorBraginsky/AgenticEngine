import { button } from "../button/button.js";
import { el } from "../dom/dom.js";
import { icon } from "../icon/icon.js";

export interface JobRowOptions {
  label: string;
  name: string;
  lead: Element;
  aside?: string;
  problem?: string;
  fix?: string;
  onClick: () => void;
  attrs?: Readonly<Record<string, string>>;
}

function warning(text: string): HTMLElement {
  const said = el("span", "ds-status", [text]);
  said.dataset["kind"] = "warn";
  return said;
}

export function jobRow({ label, name, lead, aside = "", problem, fix, onClick, attrs = {} }: JobRowOptions): HTMLElement {
  const parts = [
    el("span", "ds-job-lead", [lead]),
    el("span", "ds-job-text", [el("span", "ds-job-label", [label]), el("span", "ds-job-name", [name]), problem === undefined ? null : warning(problem)]),
  ];
  if (fix !== undefined) return el("div", "ds-job", [...parts, button(fix, { kind: "primary", onClick, attrs })]);
  const row = el("button", "ds-job", [...parts, aside === "" ? null : el("span", "ds-job-label", [aside]), icon("next", 18)]);
  row.type = "button";
  row.addEventListener("click", onClick);
  for (const [key, value] of Object.entries(attrs)) row.setAttribute(key, value);
  return row;
}

export function jobBand(label: string, rows: readonly HTMLElement[] = []): HTMLElement {
  const band = el("div", "ds-band", [...rows]);
  for (const [name, value] of Object.entries({ role: "group", "aria-label": label, "aria-live": "polite" })) band.setAttribute(name, value);
  return band;
}

import { button, el } from "../ds.js";

let uid = 0;

export interface DisclosureOptions {
  label: string;
  name?: string;
  isOpen?: boolean;
  onToggle?: (isOpen: boolean) => void;
}

export function disclosure({ label, name, isOpen = false, onToggle }: DisclosureOptions, children: (Node | string)[]): HTMLElement {
  const body = el("div", "ds-disclosure-body", children);
  body.id = `ds-disclosure-${++uid}`;
  const head = button(label, {
    kind: "plain", tight: true, icon: "next", className: "ds-disclosure-head",
    attrs: { "aria-controls": body.id, ...(name === undefined ? {} : { name }) },
    onClick: () => { const on = head.getAttribute("aria-expanded") !== "true"; show(on); onToggle?.(on); },
  });
  function show(on: boolean): void {
    body.hidden = !on;
    head.setAttribute("aria-expanded", String(on));
  }
  show(isOpen);
  return el("div", "ds-disclosure", [head, body]);
}

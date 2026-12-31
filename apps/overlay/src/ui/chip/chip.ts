import { el } from "../dom/dom.js";

export interface ChipOptions {
  pressed?: boolean;
  onChange?: (pressed: boolean) => void;
  title?: string;
  className?: string;
  attrs?: Readonly<Record<string, string>>;
}

export function chip(text: string, { pressed = false, onChange, title, className = "", attrs = {} }: ChipOptions = {}): HTMLButtonElement {
  const node = el("button", ["ds-chip", className].filter((c) => c !== "").join(" "), [text]);
  node.type = "button";
  if (title !== undefined) node.title = title;
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.setAttribute("aria-pressed", String(pressed));
  node.addEventListener("click", () => {
    const on = node.getAttribute("aria-pressed") !== "true";
    node.setAttribute("aria-pressed", String(on));
    onChange?.(on);
  });
  return node;
}

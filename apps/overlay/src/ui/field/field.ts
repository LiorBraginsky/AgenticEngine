import { el } from "../dom/dom.js";

export interface FieldOptions {
  value: string;
  saved?: string;
  name?: string;
  placeholder?: string;
  type?: "text" | "password" | "search" | "url" | "time";
  onInput?: (value: string) => void;
  label?: string;
  disabled?: boolean;
  attrs?: Readonly<Record<string, string>>;
}

interface RadioOptions {
  name: string;
  value: string;
  onPick?: () => void;
  attrs?: Readonly<Record<string, string>>;
}

function setAll(input: HTMLInputElement, attrs: Readonly<Record<string, string>> = {}): void {
  for (const [name, value] of Object.entries(attrs)) input.setAttribute(name, value);
}

export function textField(opts: FieldOptions): HTMLInputElement {
  const i = el("input", "ds-field");
  i.type = opts.type ?? "text";
  i.defaultValue = opts.saved ?? opts.value;
  i.value = opts.value;
  i.disabled = opts.disabled ?? false;
  if (opts.name !== undefined) i.name = opts.name;
  if (opts.placeholder !== undefined) i.placeholder = opts.placeholder;
  if (opts.label !== undefined) i.setAttribute("aria-label", opts.label);
  setAll(i, opts.attrs);
  i.addEventListener("input", () => opts.onInput?.(i.value));
  return i;
}

export function textArea({ value, rows = 3, label }: { value: string; rows?: number; label?: string }): HTMLTextAreaElement {
  const area = el("textarea", "ds-field ds-area");
  area.defaultValue = value;
  area.value = value;
  area.rows = rows;
  if (label !== undefined) area.setAttribute("aria-label", label);
  return area;
}

export function radio({ name, value, onPick, attrs }: RadioOptions): HTMLInputElement {
  const i = el("input", "ds-radio");
  i.type = "radio";
  i.name = name;
  i.value = value;
  setAll(i, attrs);
  if (onPick) i.addEventListener("change", onPick);
  return i;
}

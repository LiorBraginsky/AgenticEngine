import { segments, toggle, type Segment } from "../ui/ds.js";
import { nameOf, type SettingId } from "./index-of-settings.js";

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { className?: string; text?: string; title?: string; attrs?: Record<string, string> } = {},
  children: (Node | null)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.className) node.className = props.className;
  if (props.text !== undefined) node.textContent = props.text;
  if (props.title) node.title = props.title;
  for (const [k, v] of Object.entries(props.attrs ?? {})) node.setAttribute(k, v);
  for (const c of children) if (c) node.appendChild(c);
  return node;
}

export interface Option {
  value: string;
  label: string;
  disabled?: boolean;
}

export function select(
  name: string,
  options: Option[],
  value: string,
  onChange: (v: string) => void,
  disabled = false,
): HTMLSelectElement {
  const s = h("select", { attrs: { name } });
  for (const o of options) {
    const opt = h("option", { text: o.label });
    opt.value = o.value;
    if (o.disabled) opt.disabled = true;
    s.appendChild(opt);
  }
  s.value = value;
  s.disabled = disabled;
  s.addEventListener("change", () => onChange(s.value));
  return s;
}

export function textInput(name: string, value: string, onInput: (v: string) => void, type = "text"): HTMLInputElement {
  const i = h("input", { attrs: { name, type } });
  i.value = value;
  i.addEventListener("input", () => onInput(i.value));
  return i;
}

let rows = 0;

function nameControl(control: HTMLElement, name: string, help: string | undefined): void {
  const targets = control.matches("input, select, textarea, [role=radiogroup]") ? [control] : [...control.querySelectorAll("input, select, textarea")];
  if (targets[0]?.hasAttribute("aria-label") === false) targets[0].setAttribute("aria-labelledby", name);
  if (help !== undefined) for (const t of targets) t.setAttribute("aria-describedby", help);
}

export function field(label: string, control: HTMLElement, hint?: string, wide = false): HTMLElement {
  const id = `st-row-${++rows}`;
  const help = hint === undefined ? undefined : `${id}-help`;
  nameControl(control, id, help);
  return h(control.matches("input, select, textarea") ? "label" : "div", { className: wide ? "field wide" : "field" }, [
    h("span", { className: "field-text" }, [
      h("span", { className: "field-label", text: label, attrs: { id } }),
      help === undefined ? null : h("span", { className: "hint", text: hint ?? "", attrs: { id: help } }),
    ]),
    control,
  ]);
}

export function setting<T extends HTMLElement>(id: SettingId, el: T): T {
  el.dataset["setting"] = id;
  return el;
}

export function row(id: SettingId, control: HTMLElement, hint?: string, label = nameOf(id)): HTMLElement {
  return setting(id, field(label, control, hint));
}

export function yesNo(name: string, checked: boolean, onChange?: (on: boolean) => void): HTMLInputElement {
  const input = toggle({ checked, ...(onChange ? { onChange } : {}) });
  input.name = name;
  return input;
}

const MOST_SEGMENTS = 3;

export function choice<T extends string>(name: string, label: string, options: readonly Segment<T>[], value: T, onChange: (v: T) => void): HTMLElement {
  if (options.length > MOST_SEGMENTS) return select(name, [...options], value, (v) => onChange(v as T));
  const picks = segments(label, options, onChange, name);
  picks.show(value);
  return picks.el;
}

export function heading(title: string, action?: HTMLElement | null): HTMLElement {
  return h("div", { className: "card-head" }, [h("h2", { className: "card-title", text: title, attrs: { id: `st-title-${++rows}` } }), action ?? null]);
}

export function block(title: string, children: (Node | null)[], action?: HTMLElement | null): HTMLElement {
  const head = heading(title, action);
  return h("section", { className: "card", attrs: { "aria-labelledby": head.querySelector("h2")?.id ?? "" } }, [head, h("div", { className: "card-body" }, children)]);
}

export function section(id: string, title: string, children: (Node | null)[], action?: HTMLElement | null): HTMLElement {
  const box = block(title, children, action);
  box.dataset["section"] = id;
  return box;
}

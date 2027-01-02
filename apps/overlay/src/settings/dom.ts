import { controlOf, dropdown, segments, textField, toggle, tooltip, type DropdownOption, type DropdownOptions, type Segment, type TooltipPoint } from "../ui/index.js";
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

export function put(host: Element, nodes: readonly Node[]): void {
  for (const n of [...host.childNodes]) if (!nodes.includes(n)) n.remove();
  nodes.forEach((n, i) => { if (host.childNodes[i] !== n) host.insertBefore(n, host.childNodes[i] ?? null); });
}

export function refill(host: HTMLElement, nodes: readonly Node[]): void {
  const active = controlOf(document.activeElement);
  const name = active !== null && host.contains(active) ? active.getAttribute("name") : null;
  put(host, nodes);
  if (name === null || host.contains(document.activeElement)) return;
  const same = [...host.querySelectorAll<HTMLElement>("[name]")].filter((n) => n.getAttribute("name") === name);
  (same.find((n) => n.matches("input:checked")) ?? same[0])?.focus({ preventScroll: true });
}

export type Keep = (name: string, state: unknown, make: () => HTMLElement) => HTMLElement;

export function keeper(): Keep {
  const made = new Map<string, { key: string; el: HTMLElement }>();
  return (name, state, make) => {
    const key = JSON.stringify(state);
    const had = made.get(name);
    if (had?.key === key) return had.el;
    const el = make();
    made.set(name, { key, el });
    return el;
  };
}

export interface SelectOptions<T extends string> extends Omit<DropdownOptions<T>, "groups" | "action"> {
  options: readonly DropdownOption<T>[];
}

export function select<T extends string>({ options, ...rest }: SelectOptions<T>): HTMLElement {
  const box = dropdown({ ...rest, groups: [{ options }] }).el;
  box.classList.add("st-list");
  return box;
}

export function textInput(name: string, value: string, onInput: (v: string) => void, type: "text" | "time" = "text"): HTMLInputElement {
  const input = textField({
    name, value, type,
    onInput: (typed) => {
      input.defaultValue = typed;
      onInput(typed);
    },
  });
  return input;
}

let rows = 0;

function nameControl(control: HTMLElement, name: string, help: string | undefined): void {
  const inside = [...control.querySelectorAll("button[aria-haspopup], input, textarea")].filter((node) => controlOf(node) === node);
  const targets = control.matches("input, textarea, [role=radiogroup]") ? [control] : inside;
  if (targets[0]?.hasAttribute("aria-label") === false) targets[0].setAttribute("aria-labelledby", name);
  if (help !== undefined) for (const t of targets) t.setAttribute("aria-describedby", help);
}

export function field(label: string, control: HTMLElement, hint?: string, wide = false, tips: readonly TooltipPoint[] = []): HTMLElement {
  const id = `st-row-${++rows}`;
  const help = hint === undefined ? undefined : `${id}-help`;
  nameControl(control, id, help);
  const name = h("span", { className: "field-label", text: label, attrs: { id } });
  return h(control.matches("input, textarea") ? "label" : "div", { className: wide ? "field wide" : "field", ...(tips.length === 0 ? {} : { attrs: { "data-tip-row": "" } }) }, [
    h("span", { className: "field-text" }, [
      tips.length === 0 ? name : tooltip(name, { about: label, points: tips }),
      help === undefined ? null : h("span", { className: "hint", text: hint ?? "", attrs: { id: help } }),
    ]),
    control,
  ]);
}

export function setting<T extends HTMLElement>(id: SettingId, el: T): T {
  el.dataset["setting"] = id;
  return el;
}

export function row(id: SettingId, control: HTMLElement, hint?: string, label = nameOf(id), tip?: readonly TooltipPoint[]): HTMLElement {
  return setting(id, field(label, control, hint, false, tip));
}

export function yesNo(name: string, checked: boolean, onChange?: (on: boolean) => void): HTMLInputElement {
  const input = toggle({ checked, ...(onChange ? { onChange } : {}) });
  input.name = name;
  return input;
}

const MOST_SEGMENTS = 3;

export function choice<T extends string>(name: string, label: string, options: readonly Segment<T>[], value: T, onChange: (v: T) => void): HTMLElement {
  if (options.length > MOST_SEGMENTS) return select({ label, name, options: options.map((o) => ({ value: o.value, label: o.label })), value, onChange });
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

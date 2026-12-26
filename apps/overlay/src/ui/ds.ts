import { el, type Children } from "./dom/el.js";
import { icon, type IconName } from "./icon/icon.js";

export { button, iconButton, type ButtonKind, type ButtonOptions, type IconButtonOptions } from "./button/button.js";
export { el, freeText } from "./dom/el.js";
export { radio, textField, type FieldOptions, type RadioOptions } from "./field/field.js";
export { icon, type IconName } from "./icon/icon.js";

export type Theme = "system" | "light" | "dark";

export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  if (theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
}

export function dsRoot(kind: "window" | "glass" | "plain" = "plain", children: Children = []): HTMLElement {
  const cls = kind === "window" ? "ds ds-window" : kind === "glass" ? "ds ds-glass" : "ds";
  return el("div", cls, children);
}

let uid = 0;
const nextId = (prefix: string): string => `${prefix}-${++uid}`;

export interface GroupOptions {
  title?: string;
  foot?: string;
  action?: Node;
}

export function group(opts: GroupOptions, rows: Node[]): HTMLElement {
  const section = el("section", "ds-group");
  const body = el("div", "ds-group-body", rows);
  if (opts.title !== undefined || opts.action) {
    const head = el("div", "ds-group-head");
    if (opts.title !== undefined) {
      const title = el("h3", "ds-group-title", [opts.title]);
      title.id = nextId("ds-group");
      section.setAttribute("aria-labelledby", title.id);
      head.appendChild(title);
    }
    if (opts.action) head.appendChild(opts.action);
    section.appendChild(head);
  }
  section.appendChild(body);
  if (opts.foot !== undefined) section.appendChild(el("p", "ds-group-foot", [opts.foot]));
  return section;
}

export interface RowOptions {
  label: string;
  sub?: string;
  lead?: IconName;
  control?: HTMLElement;
}

export function row(opts: RowOptions): HTMLElement {
  const labelEl = el("span", "ds-row-label", [opts.label]);
  labelEl.id = nextId("ds-row");
  const text = el("span", "ds-row-text", [labelEl, opts.sub !== undefined ? el("span", "ds-row-sub", [opts.sub]) : null]);
  const r = el("div", "ds-row", [opts.lead ? el("span", "ds-row-lead", [icon(opts.lead)]) : null, text]);
  if (opts.control) {
    const c = opts.control;
    if (!c.hasAttribute("aria-label") && !c.hasAttribute("aria-labelledby") && c.matches("input, select, [role='switch']")) {
      c.setAttribute("aria-labelledby", labelEl.id);
    }
    r.appendChild(el("span", "ds-row-ctl", [c]));
  }
  return r;
}

export interface SwitchOptions {
  checked: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
  label?: string;
}

export function toggle(opts: SwitchOptions): HTMLInputElement {
  const input = el("input", "ds-switch");
  input.type = "checkbox";
  input.setAttribute("role", "switch");
  input.checked = opts.checked;
  input.disabled = opts.disabled ?? false;
  if (opts.label !== undefined) input.setAttribute("aria-label", opts.label);
  input.addEventListener("change", () => opts.onChange?.(input.checked));
  return input;
}

export interface Segment<T extends string> {
  value: T;
  label: string;
  lead?: HTMLElement;
}

export interface Segments<T extends string> {
  el: HTMLElement;
  show(value: T): void;
}

export function segments<T extends string>(label: string, options: readonly Segment<T>[], onChange: (value: T) => void, name = nextId("ds-segments")): Segments<T> {
  const inputs = options.map(({ value }) => {
    const input = el("input");
    input.type = "radio";
    input.name = name;
    input.value = value;
    input.addEventListener("change", () => onChange(value));
    return input;
  });
  const box = el("span", "ds-segments", options.map((o, i) => el("label", undefined, [inputs[i], el("span", undefined, [o.lead, o.label])])));
  box.setAttribute("role", "radiogroup");
  box.setAttribute("aria-label", label);
  return {
    el: box,
    show(value) {
      for (const input of inputs) input.checked = input.value === value;
    },
  };
}

export function keycaps(keys: readonly string[], small = false): HTMLElement {
  return el("span", small ? "ds-keys ds-keys-small" : "ds-keys", keys.map((k) => el("kbd", "ds-key", [k])));
}

export type StatusKind = "ok" | "warn" | "bad" | "off";

export function status(text: string, kind: StatusKind = "ok"): HTMLElement {
  const s = el("span", "ds-status", [text]);
  s.dataset["kind"] = kind;
  return s;
}

export interface SidebarItem {
  id: string;
  label: string;
  icon: IconName;
}

export interface SidebarOptions {
  label: string;
  items: readonly SidebarItem[];
  selected: string;
  onSelect?: (id: string) => void;
  header?: Node;
  footer?: Node;
}

export interface Sidebar {
  el: HTMLElement;
  selected(): string;
  select(id: string): void;
}

export function sidebar(opts: SidebarOptions): Sidebar {
  const nav = el("nav", "ds-sidebar");
  nav.setAttribute("aria-label", opts.label);
  let current = opts.items.some((i) => i.id === opts.selected) ? opts.selected : (opts.items[0]?.id ?? "");
  const buttons = opts.items.map((item) => {
    const b = el("button", "ds-side-item", [icon(item.icon, 15), item.label]);
    b.type = "button";
    b.dataset["id"] = item.id;
    b.addEventListener("click", () => choose(item.id, false));
    return b;
  });

  function paint(): void {
    for (const b of buttons) {
      const on = b.dataset["id"] === current;
      if (on) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
      b.tabIndex = on ? 0 : -1;
    }
  }

  function choose(id: string, focus: boolean): void {
    if (!opts.items.some((i) => i.id === id)) return;
    const changed = id !== current;
    current = id;
    paint();
    if (focus) buttons.find((b) => b.dataset["id"] === id)?.focus();
    if (changed) opts.onSelect?.(id);
  }

  nav.addEventListener("keydown", (e) => {
    if (!(e.target instanceof HTMLElement) || !e.target.classList.contains("ds-side-item")) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const idx = opts.items.findIndex((i) => i.id === current);
    let next = -1;
    if (e.key === "ArrowDown") next = Math.min(idx + 1, opts.items.length - 1);
    else if (e.key === "ArrowUp") next = Math.max(idx - 1, 0);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = opts.items.length - 1;
    const target = opts.items[next];
    if (target === undefined) return;
    e.preventDefault();
    choose(target.id, true);
  });

  if (opts.header) nav.appendChild(opts.header);
  for (const b of buttons) nav.appendChild(b);
  if (opts.footer) nav.appendChild(el("div", "ds-side-foot", [opts.footer]));
  paint();

  return {
    el: nav,
    selected: () => current,
    select: (id) => choose(id, false),
  };
}

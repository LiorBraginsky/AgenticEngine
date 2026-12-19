/**
 * Redesign v1 base components (board DS-01/02). Each builder returns real DOM with
 * the classes ds.css styles, built with createElement + textContent only (no innerHTML).
 * Native elements carry the semantics: a switch is a checkbox with role="switch", a
 * popup is a <select>, the sidebar is a <nav> of buttons with aria-current.
 *
 * Use inside an element with class "ds" (see dsRoot) so fonts, colours and focus rings apply.
 */

export type Theme = "system" | "light" | "dark";

/** Pin a window's theme on <html>, or follow macOS appearance with "system". */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  if (theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
}

type Children = (Node | string | null | undefined)[];

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, children: Children = []): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const c of children) {
    if (c === null || c === undefined) continue;
    node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}

/** The root of a redesigned window (opaque) or floating surface (glass). */
export function dsRoot(kind: "window" | "glass" | "plain" = "plain", children: Children = []): HTMLElement {
  const cls = kind === "window" ? "ds ds-window" : kind === "glass" ? "ds ds-glass" : "ds";
  return el("div", cls, children);
}

// ── Icons: monochrome 24×24 line icons, stroke = currentColor ─────────────
type Shape = readonly [tag: "path" | "circle" | "rect", attrs: Readonly<Record<string, string>>];
const p = (d: string): Shape => ["path", { d }];
const ICONS = {
  gear: [["circle", { cx: "12", cy: "12", r: "3" }], p("M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1")],
  brain: [p("M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a2 2 0 0 0-3-1zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1")],
  mic: [["rect", { x: "9", y: "3", width: "6", height: "11", rx: "3" }], p("M5 11a7 7 0 0 0 14 0M12 18v3")],
  wave: [p("M3 12h1.5M7 9v6M10.5 5v14M14 8v8M17.5 10v4M19.5 12h1.5")],
  eye: [p("M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"), ["circle", { cx: "12", cy: "12", r: "3" }]],
  plug: [p("M9 7V3M15 7V3M6 7h12v4a6 6 0 0 1-12 0zM12 17v4")],
  lock: [["rect", { x: "5", y: "11", width: "14", height: "10", rx: "2" }], p("M8 11V7a4 4 0 0 1 8 0v4")],
  sliders: [p("M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"), ["circle", { cx: "16", cy: "6", r: "2" }], ["circle", { cx: "10", cy: "12", r: "2" }], ["circle", { cx: "18", cy: "18", r: "2" }]],
  info: [["circle", { cx: "12", cy: "12", r: "9" }], p("M12 11v6M12 7.5v.5")],
  keyboard: [["rect", { x: "2", y: "6", width: "20", height: "12", rx: "2" }], p("M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10")],
  typeTalk: [p("M4 7h10M4 12h7"), ["rect", { x: "15", y: "9", width: "5", height: "9", rx: "2.5" }]],
  plus: [p("M12 5v14M5 12h14")],
  check: [p("M5 12l5 5 9-10")],
  x: [p("M6 6l12 12M18 6L6 18")],
  search: [["circle", { cx: "11", cy: "11", r: "7" }], p("M20 20l-4-4")],
  chat: [p("M4 5h16v11H9l-5 4z")],
  copy: [["rect", { x: "8", y: "8", width: "12", height: "12", rx: "2" }], p("M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3")],
  back: [p("M15 6l-6 6 6 6")],
  book: [p("M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"), p("M5 17a3 3 0 0 1 3-3h11")],
  down: [p("M6 9l6 6 6-6")],
  send: [p("M5 12h14M13 6l6 6-6 6")],
  laptop: [["rect", { x: "5", y: "5", width: "14", height: "10", rx: "1.5" }], p("M2.5 18.5h19")],
} as const satisfies Record<string, readonly Shape[]>;
export type IconName = keyof typeof ICONS;

const SVG_NS = "http://www.w3.org/2000/svg";
export function icon(name: IconName, size = 16): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "ds-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  for (const [tag, attrs] of ICONS[name]) {
    const shape = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v);
    svg.appendChild(shape);
  }
  return svg;
}

// ── Grouped list ──────────────────────────────────────────────────────────
let uid = 0;
const nextId = (prefix: string): string => `${prefix}-${++uid}`;

export interface GroupOptions {
  title?: string;
  /** Small helper text under the group. */
  foot?: string;
  /** A control at the right of the title, e.g. a plain "+ Add" button. */
  action?: Node;
}

/** One grouped list. Rows go straight in; never put a group inside a group. */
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
  /** The control on the right. A switch/popup/field gets the row label as its accessible name. */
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

// ── Controls ──────────────────────────────────────────────────────────────
export interface SwitchOptions {
  checked: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
  /** Needed only when the switch is not inside a row. */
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

export interface PopupOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface PopupOptions {
  options: readonly PopupOption[];
  value: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
  label?: string;
}

export function popup(opts: PopupOptions): HTMLSelectElement {
  const s = el("select", "ds-popup");
  for (const o of opts.options) {
    const opt = el("option", undefined, [o.label]);
    opt.value = o.value;
    opt.disabled = o.disabled ?? false;
    s.appendChild(opt);
  }
  s.value = opts.value;
  s.disabled = opts.disabled ?? false;
  if (opts.label !== undefined) s.setAttribute("aria-label", opts.label);
  s.addEventListener("change", () => opts.onChange?.(s.value));
  return s;
}

export interface FieldOptions {
  value: string;
  placeholder?: string;
  type?: "text" | "password" | "search";
  onInput?: (value: string) => void;
  label?: string;
}

export function textField(opts: FieldOptions): HTMLInputElement {
  const i = el("input", "ds-field");
  i.type = opts.type ?? "text";
  i.value = opts.value;
  if (opts.placeholder !== undefined) i.placeholder = opts.placeholder;
  if (opts.label !== undefined) i.setAttribute("aria-label", opts.label);
  i.addEventListener("input", () => opts.onInput?.(i.value));
  return i;
}

export type ButtonKind = "normal" | "primary" | "plain" | "danger";

export interface ButtonOptions {
  kind?: ButtonKind;
  icon?: IconName;
  onClick?: () => void;
  disabled?: boolean;
}

export function button(label: string, opts: ButtonOptions = {}): HTMLButtonElement {
  const kind = opts.kind ?? "normal";
  const b = el("button", kind === "normal" ? "ds-btn" : `ds-btn ds-btn-${kind}`, [opts.icon ? icon(opts.icon, 13) : null, label]);
  b.type = "button";
  b.disabled = opts.disabled ?? false;
  if (opts.onClick) b.addEventListener("click", opts.onClick);
  return b;
}

/** Keycaps for a shortcut, e.g. keycaps(["⌥", "⇧", "Space"]). */
export function keycaps(keys: readonly string[], small = false): HTMLElement {
  return el("span", small ? "ds-keys ds-keys-small" : "ds-keys", keys.map((k) => el("kbd", "ds-key", [k])));
}

export type StatusKind = "ok" | "warn" | "bad" | "off";

/** A coloured dot plus text. The text carries the meaning; colour is never the only cue. */
export function status(text: string, kind: StatusKind = "ok"): HTMLElement {
  const s = el("span", "ds-status", [text]);
  s.dataset["kind"] = kind;
  return s;
}

// ── Sidebar ───────────────────────────────────────────────────────────────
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
  footer?: Node;
}

export interface Sidebar {
  el: HTMLElement;
  selected(): string;
  select(id: string): void;
}

/**
 * Vertical, dimmed sidebar (SET-07). One tab stop: ↑/↓ (and Home/End) move between
 * items and select them, like macOS System Settings.
 */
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
    // Only keys on the items themselves; a control in the footer keeps its own keys.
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

  for (const b of buttons) nav.appendChild(b);
  if (opts.footer) nav.appendChild(el("div", "ds-side-foot", [opts.footer]));
  paint();

  return {
    el: nav,
    selected: () => current,
    select: (id) => choose(id, false),
  };
}

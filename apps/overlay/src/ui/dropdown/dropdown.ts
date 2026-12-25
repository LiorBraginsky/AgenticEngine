import { el, icon } from "../ds.js";
import { moveTile, rowNode, tileNode, type Lead } from "./rows.js";
import { composing, focusLost, surface } from "./surface.js";

const SEARCH_FROM = 12;
const SEARCH_WIDTH = 240;
const TYPING_MS = 600;
const CLICK_SLACK = 10;

export interface DropdownOption<T extends string = string> {
  value: T;
  label: string;
  note?: string;
  aside?: string;
  lead?: Lead;
  lang?: string;
  disabled?: boolean;
}

export interface DropdownGroup<T extends string = string> {
  name?: string;
  options: readonly DropdownOption<T>[];
}

export interface DropdownOptions<T extends string = string> {
  label: string;
  name?: string;
  value: T;
  groups: readonly DropdownGroup<T>[];
  action?: { label: string; onSelect: () => void };
  search?: boolean;
  size?: "regular" | "small";
  look?: "field" | "chip";
  placeholder?: string;
  foot?: string;
  returnTo?: HTMLElement;
  disabled?: boolean;
  onChange: (value: T) => void;
  onClose?: () => void;
}

export interface SavingDropdownOptions<T extends string = string> extends Omit<DropdownOptions<T>, "onChange"> {
  save: (value: T) => Promise<string | undefined>;
}

export interface Dropdown<T extends string = string> {
  el: HTMLElement;
  readonly value: T;
  disabled: boolean;
  open(): void;
  close(): void;
  update(groups: readonly DropdownGroup<T>[], value: T, alert?: string): void;
}

interface Row<T extends string> {
  node: HTMLElement;
  label: string;
  words: string;
  option: DropdownOption<T> | null;
}

const plain = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

function set(node: HTMLElement, attrs: Record<string, string | null>): void {
  for (const [name, value] of Object.entries(attrs)) {
    if (value === null) node.removeAttribute(name);
    else node.setAttribute(name, value);
  }
}

let uid = 0;

export const controlOf = (node: Element | null): Element | null => node?.closest(".dd")?.querySelector(".dd-trigger") ?? node;
export const hasOpenList = (page: Element): boolean => page.querySelector(".dd-panel[data-open]") !== null;

export function dropdown<T extends string>(opts: DropdownOptions<T> | SavingDropdownOptions<T>): Dropdown<T> {
  const id = `dd-${++uid}`;
  const mark = el("span", "dd-lead");
  const shown = el("span", "dd-value");
  const trigger = el("button", "dd-trigger", [mark, shown, icon("down", 14)]);
  const input = el("input", "dd-input");
  const field = el("div", "dd-search", [icon("search", 14), input]);
  const tile = tileNode();
  const list = el("div", "dd-list");
  const none = el("p", "dd-none");
  const alarm = el("p", "dd-foot dd-alert");
  const foot = el("p", "dd-foot", [opts.foot]);
  const said = el("span", "dd-said");
  const panel = el("div", "dd-panel", [field, list, none, alarm, foot, said]);
  const root = el("div", "dd", [trigger, panel]);

  root.dataset["size"] = opts.size ?? "regular";
  root.dataset["look"] = opts.look ?? "field";
  trigger.type = "button";
  trigger.name = opts.name ?? "";
  trigger.disabled = opts.disabled ?? false;
  if (opts.returnTo !== undefined) trigger.tabIndex = -1;
  foot.hidden = opts.foot === undefined;
  input.type = "text";
  input.placeholder = "Search";
  input.autocomplete = "off";
  input.spellcheck = false;
  set(trigger, { "aria-expanded": "false" });
  set(input, { role: "combobox", "aria-label": `Search: ${opts.label}`, "aria-autocomplete": "list", "aria-expanded": "true", "aria-controls": `${id}-list` });
  set(list, { id: `${id}-list`, role: "listbox", "aria-label": opts.label, tabindex: "-1" });
  set(alarm, { role: "alert" });
  set(said, { role: "status" });
  panel.id = `${id}-panel`;
  panel.dataset["noDrag"] = "";

  let { groups, value } = opts;
  let rows: Row<T>[] = [];
  let boxes: HTMLElement[] = [];
  let active: Row<T> | null = null;
  let searchable = false;
  let typed = "";
  let typedAt = 0;
  let standing: string | undefined;
  let failed: string | undefined;
  let busy = false;
  let press: { x: number; y: number; slack: number } | null = null;

  const pop = surface({
    root,
    anchor: trigger,
    panel,
    scroller: list,
    ...(opts.returnTo === undefined ? {} : { returnTo: opts.returnTo }),
    minWidth: () => (searchable ? SEARCH_WIDTH : 0),
    onClose: () => {
      trigger.setAttribute("aria-expanded", "false");
      setActive(null);
      typed = "";
      press = null;
      failed = undefined;
      showAlert();
      arrange();
      opts.onClose?.();
    },
    onReturn: () => {
      press = null;
      setActive(active, { jump: true, scroll: false });
      regain();
    },
  });
  const holder = (): HTMLElement => (searchable ? input : trigger);
  const regain = (): void => { if (focusLost()) holder().focus({ preventScroll: true }); };
  const visible = (): Row<T>[] => rows.filter((r) => !r.node.hidden);
  const chosen = (): Row<T> | undefined => rows.find((r) => r.option?.value === value);
  const under = (e: Event): Row<T> | undefined => rows.find((r) => e.target instanceof Node && r.node.contains(e.target));

  function arrange(): void {
    searchable = opts.search ?? groups.reduce((n, g) => n + g.options.length, 0) >= SEARCH_FROM;
    field.hidden = !searchable;
    set(trigger, { role: searchable ? null : "combobox", "aria-haspopup": searchable ? "dialog" : "listbox", "aria-controls": searchable ? panel.id : list.id });
    set(panel, { role: searchable ? "dialog" : null, "aria-label": searchable ? opts.label : null });
  }

  function addRow(option: DropdownOption<T> | null, label: string): HTMLElement {
    const node = rowNode(option === null ? { label } : { ...option, tick: true });
    set(node, { id: `${id}-${rows.length}`, "aria-disabled": option?.disabled === true ? "true" : null });
    rows.push({ node, label: plain(label), words: plain([label, option?.note, option?.aside].join(" ")), option });
    return node;
  }

  function render(): void {
    rows = [];
    boxes = groups.map(({ name, options }, i) => {
      const box = el("div", "dd-group", options.map((option) => addRow(option, option.label)));
      set(box, { role: "presentation" });
      if (name !== undefined) {
        const title = el("div", "dd-group-name", [name]);
        title.id = `${id}-name-${i}`;
        box.prepend(title);
        set(box, { role: "group", "aria-labelledby": title.id });
      }
      return box;
    });
    if (opts.action !== undefined) {
      const box = el("div", "dd-group", [addRow(null, opts.action.label)]);
      set(box, { role: "presentation" });
      boxes.push(box);
    }
    list.replaceChildren(tile, ...boxes);
    showValue();
  }

  function showValue(): void {
    const now = chosen();
    const text = now?.option?.label ?? opts.placeholder ?? "Choose…";
    shown.textContent = text;
    const lead = opts.look === "chip" ? now?.option?.lead : undefined;
    mark.replaceChildren(...(lead === undefined ? [] : [typeof lead === "string" ? icon(lead) : lead.cloneNode(true)]));
    trigger.value = value;
    trigger.setAttribute("aria-label", `${opts.label}: ${text}`);
    for (const r of rows) if (r.option !== null) r.node.setAttribute("aria-selected", String(r === now));
  }

  function showAlert(): void {
    const text = failed ?? standing ?? "";
    alarm.hidden = text === "";
    if (alarm.textContent !== text) alarm.textContent = text;
  }

  function setActive(next: Row<T> | null, { scroll = true, jump = false } = {}): void {
    active = next;
    moveTile(tile, next?.node ?? null, jump);
    set(holder(), { "aria-activedescendant": next?.node.id ?? null });
    if (next === null || !scroll) return;
    if (next === visible()[0]) list.scrollTop = 0;
    else next.node.scrollIntoView({ block: "nearest" });
    pop.keepScroll();
  }

  function filter(): Row<T>[] {
    const query = plain(input.value);
    for (const r of rows) r.node.hidden = query !== "" && (r.option === null || !r.words.includes(query));
    for (const box of boxes) box.hidden = box.querySelector(".dd-option:not([hidden])") === null;
    const left = visible();
    list.hidden = left.length === 0;
    none.hidden = left.length > 0;
    none.textContent = query === "" ? "No options" : `No match for “${input.value.trim()}”`;
    return left;
  }

  function say(count: number): void {
    const text = count === 0 ? none.textContent : `${count} ${count === 1 ? "result" : "results"}`;
    if (said.textContent !== text) said.textContent = text;
  }

  function search(): void {
    const query = plain(input.value);
    const left = filter();
    say(left.length);
    pop.place();
    setActive(left.find((r) => r.label.startsWith(query)) ?? left[0] ?? null, { jump: true });
  }

  function open(where: "value" | "first" | "last" = "value"): void {
    if (trigger.disabled || pop.isOpen()) return;
    input.value = "";
    said.textContent = "";
    const all = filter();
    if (!pop.open()) return;
    trigger.setAttribute("aria-expanded", "true");
    const start = where === "last" ? all.at(-1) : where === "value" ? (chosen() ?? all[0]) : all[0];
    setActive(start ?? null, { jump: true, scroll: false });
    if (active !== null) list.scrollTop = active.node.offsetTop - (list.clientHeight - active.node.offsetHeight) / 2;
    pop.keepScroll();
    holder().focus({ preventScroll: true });
  }

  function pick(row: Row<T> | null | undefined): void {
    if (!row || row.option?.disabled === true) return;
    const next = row.option?.value;
    if ("save" in opts && next !== undefined && next !== value) return save(next, opts.save);
    pop.close();
    if (next === undefined) return opts.action?.onSelect();
    if (next === value) return;
    value = next;
    showValue();
    if ("onChange" in opts) opts.onChange(value);
  }

  function setBusy(on: boolean): void {
    busy = on;
    set(list, { "aria-busy": on ? "true" : null });
  }

  function save(next: T, write: (value: T) => Promise<string | undefined>): void {
    if (busy) return;
    setBusy(true);
    failed = undefined;
    showAlert();
    pop.place();
    void write(next).then((problem) => {
      setBusy(false);
      if (problem === undefined) {
        value = next;
        showValue();
        return pop.close();
      }
      if (!pop.isOpen()) return;
      failed = problem;
      showAlert();
      pop.place();
    }, () => setBusy(false));
  }

  function find(key: string): void {
    const now = Date.now();
    typed = now - typedAt > TYPING_MS ? key : typed + key;
    typedAt = now;
    const repeated = [...typed].every((c) => c === typed[0]);
    const query = plain(repeated ? key : typed);
    const all = visible().filter((r) => r.option !== null);
    const from = Math.max(0, all.findIndex((r) => r === active) + (repeated ? 1 : 0));
    const found = [...all.slice(from), ...all.slice(0, from)].find((r) => r.label.startsWith(query));
    if (found) setActive(found);
  }

  function keyClosed(e: KeyboardEvent, printable: boolean): boolean {
    if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) open();
    else if (e.key === "Home") open("first");
    else if (e.key === "End") open("last");
    else if (printable) {
      open();
      if (searchable) {
        input.value = e.key;
        search();
      } else find(e.key);
    } else return false;
    return true;
  }

  function keyOpen(e: KeyboardEvent, printable: boolean): boolean {
    const all = visible();
    const at = all.findIndex((r) => r === active);
    const go = (i: number): void => setActive(all[Math.max(0, Math.min(all.length - 1, i))] ?? null);
    const page = Math.max(1, Math.floor(list.clientHeight / (active?.node.offsetHeight || 1)) - 1);
    const inField = e.target === input;
    const caret = inField && input.value !== "";
    const typing = typed !== "" && Date.now() - typedAt < TYPING_MS;
    if (e.key === "Enter" || (e.key === "ArrowUp" && e.altKey) || (e.key === " " && !inField && !typing)) pick(active);
    else if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if (e.key === "PageDown") go(at + page);
    else if (e.key === "PageUp") go(at - page);
    else if (e.key === "Home" && !caret) go(0);
    else if (e.key === "End" && !caret) go(all.length - 1);
    else if (printable && !inField) find(e.key);
    else {
      if (e.key === "Tab") pop.close();
      return e.key === "Tab" && opts.returnTo !== undefined;
    }
    return true;
  }

  function update(nextGroups: readonly DropdownGroup<T>[], nextValue: T, alert?: string): void {
    const was = active;
    const index = visible().findIndex((r) => r === was);
    groups = nextGroups;
    value = nextValue;
    standing = alert;
    press = null;
    showAlert();
    render();
    if (!pop.isOpen()) return arrange();
    const left = filter();
    if (said.textContent !== "") say(left.length);
    pop.place();
    if (!pop.isOpen()) return;
    const same = was === null ? undefined : left.find((r) => r.option?.value === was.option?.value);
    setActive(same ?? left[Math.min(Math.max(index, 0), left.length - 1)] ?? null, { jump: true, scroll: same === undefined });
    regain();
  }

  root.addEventListener("keydown", (e) => {
    if (composing(e) || e.metaKey || e.ctrlKey) return;
    const printable = e.key.length === 1 && !e.altKey;
    const held = e.repeat && (e.key === "Enter" || (e.key === " " && e.target !== input));
    if (!held && !(pop.isOpen() ? keyOpen(e, printable) : keyClosed(e, printable))) return;
    e.preventDefault();
    e.stopPropagation();
  });
  trigger.addEventListener("mousedown", (e) => e.preventDefault());
  trigger.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || trigger.disabled) return;
    if (pop.isOpen()) return pop.close();
    trigger.focus({ preventScroll: true });
    open();
    press = { x: e.clientX, y: e.clientY, slack: CLICK_SLACK };
  });
  trigger.addEventListener("click", (e) => {
    if (e.detail !== 0) return;
    if (pop.isOpen()) pop.close();
    else open();
  });
  panel.addEventListener("mousedown", (e) => { if (e.target !== input) e.preventDefault(); });
  panel.addEventListener("pointerdown", (e) => { press = under(e) ? { x: e.clientX, y: e.clientY, slack: 0 } : null; });
  list.addEventListener("pointermove", (e) => {
    const row = under(e);
    if (row && row !== active && (e.movementX !== 0 || e.movementY !== 0)) setActive(row, { scroll: false });
  });
  list.addEventListener("pointerup", (e) => {
    const from = press;
    press = null;
    if (e.button === 0 && from !== null && Math.hypot(e.clientX - from.x, e.clientY - from.y) >= from.slack) pick(under(e));
  });
  list.addEventListener("click", (e) => { if (e.detail === 0) pick(under(e)); });
  input.addEventListener("input", search);

  render();
  showAlert();
  arrange();
  setActive(null);
  return {
    el: root,
    get value() { return value; },
    get disabled() { return trigger.disabled; },
    set disabled(off) {
      if (off) pop.close();
      trigger.disabled = off;
    },
    open: () => open(),
    close: () => pop.close(),
    update,
  };
}

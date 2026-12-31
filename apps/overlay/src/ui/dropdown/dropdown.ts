import { el, icon } from "../ds.js";
import { groupNode, listControl, listId, plain, setAttrs, type ListRow } from "./list-control.js";
import { rowNode, type Lead } from "./rows.js";

export { plain };

const SEARCH_FROM = 12;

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

interface Row<T extends string> extends ListRow {
  words: string;
  option: DropdownOption<T> | null;
}

export const controlOf = (node: Element | null): Element | null => node?.closest(".dd")?.querySelector(".dd-trigger") ?? node;
export const hasOpenList = (page: Element): boolean => page.querySelector(".dd-panel[data-open]") !== null;

export function dropdown<T extends string>(opts: DropdownOptions<T> | SavingDropdownOptions<T>): Dropdown<T> {
  const id = listId();
  const mark = el("span", "dd-lead");
  const shown = el("span", "dd-value");
  const trigger = el("button", "dd-trigger", [mark, shown, icon("down", 14)]);
  const none = el("p", "dd-none");
  const alarm = el("p", "dd-foot dd-alert");
  const root = el("div", "dd", [trigger]);

  root.dataset["size"] = opts.size ?? "regular";
  root.dataset["look"] = opts.look ?? "field";
  trigger.type = "button";
  trigger.name = opts.name ?? "";
  trigger.disabled = opts.disabled ?? false;
  if (opts.returnTo !== undefined) trigger.tabIndex = -1;
  setAttrs(alarm, { role: "alert" });

  let { groups, value } = opts;
  let rows: Row<T>[] = [];
  let boxes: HTMLElement[] = [];
  let standing: string | undefined;
  let failed: string | undefined;
  let busy = false;

  const visible = (): Row<T>[] => rows.filter((r) => !r.node.hidden);
  const chosen = (): Row<T> | undefined => rows.find((r) => r.option?.value === value);
  const ctl = listControl<Row<T>>({
    id,
    label: opts.label,
    role: "listbox",
    root,
    trigger,
    below: [none, alarm],
    ...(opts.returnTo === undefined ? {} : { returnTo: opts.returnTo }),
    rows: visible,
    beforeOpen: filter,
    start: () => chosen() ?? visible()[0],
    search,
    pick,
    onClose: () => {
      failed = undefined;
      showAlert();
      arrange();
      opts.onClose?.();
    },
  });
  const { input, list, tile } = ctl;

  function arrange(): void {
    const searchable = opts.search ?? groups.reduce((n, g) => n + g.options.length, 0) >= SEARCH_FROM;
    ctl.setSearch(searchable ? `Search: ${opts.label}` : null);
  }

  function addRow(option: DropdownOption<T> | null, label: string): HTMLElement {
    const node = rowNode(option === null ? { label } : { ...option, tick: true });
    setAttrs(node, { id: `${id}-${rows.length}`, "aria-disabled": option?.disabled === true ? "true" : null });
    rows.push({ node, label: plain(label), words: plain([label, option?.note, option?.aside].join(" ")), option, isAction: option === null });
    return node;
  }

  function render(): void {
    rows = [];
    boxes = groups.map(({ name, options }, i) => groupNode(`${id}-name-${i}`, "group", name, options.map((option) => addRow(option, option.label))));
    if (opts.action !== undefined) boxes.push(groupNode("", "group", undefined, [addRow(null, opts.action.label)]));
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
    ctl.say(count === 0 ? none.textContent : `${count} ${count === 1 ? "result" : "results"}`);
  }

  function search(): void {
    const query = plain(input.value);
    const left = filter();
    say(left.length);
    ctl.place();
    ctl.setActive(left.find((r) => r.label.startsWith(query)) ?? left[0] ?? null, { jump: true });
  }

  function pick(row: Row<T>): void {
    const next = row.option?.value;
    if ("save" in opts && next !== undefined && next !== value) return save(next, opts.save);
    ctl.close();
    if (next === undefined) return opts.action?.onSelect();
    if (next === value) return;
    value = next;
    showValue();
    if ("onChange" in opts) opts.onChange(value);
  }

  function setBusy(on: boolean): void {
    busy = on;
    setAttrs(list, { "aria-busy": on ? "true" : null });
  }

  function save(next: T, write: (value: T) => Promise<string | undefined>): void {
    if (busy) return;
    setBusy(true);
    failed = undefined;
    showAlert();
    ctl.place();
    void write(next).then((problem) => {
      setBusy(false);
      if (problem === undefined) {
        value = next;
        showValue();
        return ctl.close();
      }
      if (!ctl.isOpen()) return;
      failed = problem;
      showAlert();
      ctl.place();
    }, () => setBusy(false));
  }

  function update(nextGroups: readonly DropdownGroup<T>[], nextValue: T, alert?: string): void {
    const was = ctl.active;
    const index = visible().findIndex((r) => r === was);
    groups = nextGroups;
    value = nextValue;
    standing = alert;
    ctl.forgetPress();
    showAlert();
    render();
    if (!ctl.isOpen()) return arrange();
    const left = filter();
    if (ctl.isSaying()) say(left.length);
    const same = was === null ? undefined : left.find((r) => r.option?.value === was.option?.value);
    ctl.redrawn(same ?? left[Math.min(Math.max(index, 0), left.length - 1)] ?? null, same !== undefined);
  }

  ctl.setFoot(opts.foot);
  render();
  showAlert();
  arrange();
  return {
    el: root,
    get value() { return value; },
    get disabled() { return trigger.disabled; },
    set disabled(off) {
      if (off) ctl.close();
      trigger.disabled = off;
    },
    open: () => ctl.open(),
    close: () => ctl.close(),
    update,
  };
}

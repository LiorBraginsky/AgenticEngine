import { el, icon } from "../ds.js";
import { moveTile, tileNode } from "./rows.js";
import { composing, focusLost, surface } from "./surface.js";

const SEARCH_WIDTH = 240;
const TYPING_MS = 600;
const CLICK_SLACK = 10;

export interface ListRow {
  node: HTMLElement;
  label: string;
  cell?: HTMLElement;
  side?: HTMLElement;
  isAction: boolean;
}

export interface ListControlOptions<R extends ListRow> {
  id: string;
  label: string;
  role: "listbox" | "grid";
  root: HTMLElement;
  trigger: HTMLButtonElement;
  anchor?: HTMLElement;
  pinned?: HTMLElement;
  below: readonly HTMLElement[];
  returnTo?: HTMLElement;
  rows(): readonly R[];
  beforeOpen(): void;
  start(): R | null | undefined;
  search(): void;
  pick(row: R): void;
  onClose(): void;
}

export interface ListControl<R extends ListRow> {
  panel: HTMLElement;
  list: HTMLElement;
  tile: HTMLElement;
  input: HTMLInputElement;
  readonly active: R | null;
  isOpen(): boolean;
  open(where?: "value" | "first" | "last"): void;
  close(): void;
  place(): void;
  setSearch(name: string | null, placeholder?: string): void;
  setFoot(text: string | undefined): void;
  setActive(row: R | null, how?: { scroll?: boolean; jump?: boolean }): void;
  redrawn(row: R | null, isSame: boolean): void;
  say(text: string): void;
  isSaying(): boolean;
  forgetPress(): void;
}

let uid = 0;
export const listId = (): string => `dd-${++uid}`;
export const plain = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

export function setAttrs(node: HTMLElement, attrs: Record<string, string | null>): void {
  for (const [name, value] of Object.entries(attrs)) {
    if (value === null) node.removeAttribute(name);
    else node.setAttribute(name, value);
  }
}

export function groupNode(id: string, role: "group" | "rowgroup", name: string | undefined, children: readonly Node[]): HTMLElement {
  const box = el("div", "dd-group", [...children]);
  if (name === undefined) box.setAttribute("role", role === "group" ? "presentation" : role);
  else {
    const title = el("div", "dd-group-name", [name]);
    title.id = id;
    box.prepend(title);
    setAttrs(box, { role, "aria-labelledby": id });
  }
  return box;
}

export function listControl<R extends ListRow>(opts: ListControlOptions<R>): ListControl<R> {
  const { id, root, trigger } = opts;
  const input = el("input", "dd-input");
  const field = el("div", "dd-search", [icon("search", 14), input]);
  const tile = tileNode();
  const list = el("div", "dd-list");
  const whole = opts.role === "grid" ? el("div", "dd-grid", [list, opts.pinned]) : list;
  const foot = el("p", "dd-foot");
  const said = el("span", "dd-said");
  const panel = el("div", "dd-panel", [field, whole, ...opts.below, foot, said]);

  foot.hidden = true;
  input.type = "text";
  input.autocomplete = "off";
  input.spellcheck = false;
  setAttrs(trigger, { "aria-expanded": "false" });
  setAttrs(input, { role: "combobox", "aria-autocomplete": "list", "aria-expanded": "true", "aria-controls": `${id}-list` });
  setAttrs(whole, { id: `${id}-list`, role: opts.role, "aria-label": opts.label });
  setAttrs(list, { tabindex: "-1" });
  if (whole !== list) setAttrs(list, { role: "presentation" });
  setAttrs(said, { role: "status" });
  panel.id = `${id}-panel`;
  panel.dataset["noDrag"] = "";
  root.append(panel);

  let active: R | null = null;
  let wantsSide = false;
  let searchable = false;
  let typed = "";
  let typedAt = 0;
  let press: { x: number; y: number; slack: number } | null = null;

  const returnTo = opts.returnTo ?? (opts.anchor === undefined ? undefined : trigger);
  const pop = surface({
    root,
    anchor: opts.anchor ?? trigger,
    panel,
    scroller: list,
    ...(returnTo === undefined ? {} : { returnTo }),
    minWidth: () => (searchable ? SEARCH_WIDTH : 0),
    onClose: () => {
      trigger.setAttribute("aria-expanded", "false");
      wantsSide = false;
      setActive(null);
      typed = "";
      press = null;
      opts.onClose();
    },
    onReturn: () => {
      press = null;
      setActive(active, { jump: true, scroll: false });
      if (root.contains(document.activeElement)) holder().focus({ preventScroll: true });
      regain();
    },
  });
  const holder = (): HTMLElement => (searchable ? input : trigger);
  const regain = (): void => { if (focusLost()) holder().focus({ preventScroll: true }); };
  const within = (e: Event, node: HTMLElement | undefined): boolean => node !== undefined && e.target instanceof Node && node.contains(e.target);
  const under = (e: Event): R | undefined => opts.rows().find((r) => within(e, r.node));
  const sideOf = (row: R | null): HTMLElement | undefined => (wantsSide ? row?.side : undefined);

  function setSearch(name: string | null, placeholder = "Search"): void {
    searchable = name !== null;
    field.hidden = !searchable;
    input.placeholder = placeholder;
    setAttrs(input, { "aria-label": name });
    setAttrs(trigger, { role: searchable ? null : "combobox", "aria-haspopup": searchable ? "dialog" : opts.role, "aria-controls": searchable ? panel.id : whole.id });
    setAttrs(panel, { role: searchable ? "dialog" : null, "aria-label": searchable ? opts.label : null });
  }

  function setActive(next: R | null, { scroll = true, jump = false } = {}): void {
    active?.side?.removeAttribute("data-on");
    active = next;
    moveTile(tile, next?.node ?? null, jump);
    const side = sideOf(next);
    side?.setAttribute("data-on", "");
    setAttrs(holder(), { "aria-activedescendant": (side ?? next?.cell ?? next?.node)?.id ?? null });
    if (next === null || !scroll) return;
    if (next === opts.rows()[0]) list.scrollTop = 0;
    else next.node.scrollIntoView({ block: "nearest" });
    pop.keepScroll();
  }

  function open(where: "value" | "first" | "last" = "value"): void {
    if (trigger.disabled || pop.isOpen() || !root.isConnected) return;
    input.value = "";
    said.textContent = "";
    opts.beforeOpen();
    if (!pop.open()) return;
    trigger.setAttribute("aria-expanded", "true");
    const all = opts.rows();
    const first = where === "last" ? all.at(-1) : where === "value" ? opts.start() : all[0];
    setActive(first ?? null, { jump: true, scroll: false });
    if (active !== null && list.contains(active.node)) list.scrollTop = active.node.offsetTop - (list.clientHeight - active.node.offsetHeight) / 2;
    pop.keepScroll();
    holder().focus({ preventScroll: true });
  }

  function find(key: string): void {
    const now = Date.now();
    typed = now - typedAt > TYPING_MS ? key : typed + key;
    typedAt = now;
    const repeated = [...typed].every((c) => c === typed[0]);
    const query = plain(repeated ? key : typed);
    const all = opts.rows().filter((r) => !r.isAction);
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
        opts.search();
      } else find(e.key);
    } else return false;
    return true;
  }

  function keySide(e: KeyboardEvent, inField: boolean): boolean {
    const side = sideOf(active);
    if (side !== undefined && (e.key === "Enter" || e.key === " ")) side.querySelector("button")?.click();
    else if (side !== undefined && e.key === "ArrowLeft") {
      wantsSide = false;
      setActive(active);
    } else if (side === undefined && e.key === "ArrowRight" && active?.side !== undefined && !(inField && input.selectionStart !== input.value.length)) {
      wantsSide = true;
      setActive(active);
    } else return false;
    return true;
  }

  function keyOpen(e: KeyboardEvent, printable: boolean): boolean {
    const all = opts.rows();
    const at = all.findIndex((r) => r === active);
    const go = (i: number): void => setActive(all[Math.max(0, Math.min(all.length - 1, i))] ?? null);
    const page = Math.max(1, Math.floor(list.clientHeight / (active?.node.offsetHeight || 1)) - 1);
    const inField = e.target === input;
    const caret = inField && input.value !== "";
    const typing = typed !== "" && Date.now() - typedAt < TYPING_MS;
    if (!e.shiftKey && !e.altKey && keySide(e, inField)) return true;
    if (e.key === "Enter" || (e.key === "ArrowUp" && e.altKey) || (e.key === " " && !inField && !typing)) choose(active);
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

  function choose(row: R | null | undefined): void {
    if (row && row.node.getAttribute("aria-disabled") !== "true") opts.pick(row);
  }

  root.addEventListener("keydown", (e) => {
    if (composing(e) || e.metaKey || e.ctrlKey) return;
    const printable = e.key.length === 1 && !e.altKey;
    const held = e.repeat && (e.key === "Enter" || (e.key === " " && (e.target !== input || sideOf(active) !== undefined)));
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
  panel.addEventListener("pointerdown", (e) => { 
    const row = under(e);
    press = row && !within(e, row.side) ? { x: e.clientX, y: e.clientY, slack: 0 } : null;
  });
  whole.addEventListener("pointermove", (e) => {
    const row = under(e);
    if (!row || (e.movementX === 0 && e.movementY === 0)) return;
    const onSide = within(e, row.side);
    if (row === active && onSide === wantsSide) return;
    wantsSide = onSide;
    setActive(row, { scroll: false });
  });
  whole.addEventListener("pointerup", (e) => {
    const from = press;
    press = null;
    const row = under(e);
    if (e.button === 0 && from !== null && !within(e, row?.side) && Math.hypot(e.clientX - from.x, e.clientY - from.y) >= from.slack) choose(row);
  });
  whole.addEventListener("click", (e) => {
    const row = under(e);
    if (e.detail === 0 && !within(e, row?.side)) choose(row);
  });
  input.addEventListener("input", () => {
    wantsSide = false;
    opts.search();
  });

  return {
    panel, list, tile, input, open, setSearch, setActive,
    get active() { return active; },
    isOpen: pop.isOpen,
    close: () => pop.close(),
    place: pop.place,
    redrawn(row, isSame) {
      pop.place();
      if (!pop.isOpen()) return;
      setActive(row, { jump: true, scroll: !isSame });
      regain();
    },
    setFoot(text) {
      foot.hidden = text === undefined;
      foot.textContent = text ?? "";
    },
    say: (text) => { if (said.textContent !== text) said.textContent = text; },
    isSaying: () => said.textContent !== "",
    forgetPress: () => { press = null; },
  };
}

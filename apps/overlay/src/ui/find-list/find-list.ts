import { button } from "../button/button.js";
import { el } from "../dom/dom.js";
import { segments, type Segment } from "../ds.js";
import { textField } from "../field/field.js";

export const SHORT_LIST_ROWS = 7;

export interface FindBarOptions<S extends string> {
  label: string;
  name: string;
  onSearch(text: string): void;
  lead?: Node;
  source?: { label: string; name: string; options: readonly Segment<S>[]; value: S; onChange(value: S): void };
  filters?: readonly Node[];
}

export interface FindBar<S extends string> {
  el: HTMLElement;
  text(): string;
  clear(): void;
  show(source: S): void;
}

export function findBar<S extends string = never>({ label, name, onSearch, lead, source, filters = [] }: FindBarOptions<S>): FindBar<S> {
  const field = textField({ value: "", type: "search", name, label, placeholder: label, attrs: { autocomplete: "off", spellcheck: "false" }, onInput: () => onSearch(field.value.trim()) });
  const from = source === undefined ? undefined : segments(source.label, source.options, source.onChange, source.name);
  if (source !== undefined) from?.show(source.value);
  return {
    el: el("div", "ds-find", [el("div", "ds-find-line", [lead ?? null, field, from?.el ?? null]), el("div", "ds-find-line", [...filters])]),
    text: () => field.value.trim(),
    clear() { field.value = ""; },
    show(value) { from?.show(value); },
  };
}

export interface ShortListOptions {
  many: string;
  none?: string;
  most?: number;
}

export interface ShortList {
  el: HTMLElement;
  show(rows: readonly HTMLElement[], isSearching?: boolean): void;
  fold(): void;
}

export function shortList({ many, none = "", most = SHORT_LIST_ROWS }: ShortListOptions): ShortList {
  const box = el("div", "ds-short-list");
  let rows: readonly HTMLElement[] = [];
  let isSearching = false;
  let isOpen = false;
  const more = button("", {
    onClick: () => {
      isOpen = !isOpen;
      draw();
      if (!isOpen) more.scrollIntoView({ block: "nearest" });
    },
  });

  function draw(): void {
    const isLong = rows.length > most && !isSearching;
    const shown = isLong && !isOpen ? rows.slice(0, most) : rows;
    more.textContent = isOpen ? "Show fewer" : `Show all ${rows.length} ${many}`;
    more.setAttribute("aria-expanded", String(isOpen));
    const wanted: HTMLElement[] = [...shown, ...(isLong ? [more] : []), nothing];
    const focused = document.activeElement;
    for (const old of [...box.children]) if (!wanted.includes(old as HTMLElement)) old.remove();
    wanted.forEach((node, at) => { if (box.children[at] !== node) box.insertBefore(node, box.children[at] ?? null); });
    if (focused instanceof HTMLElement && focused !== document.activeElement && box.contains(focused)) focused.focus({ preventScroll: true });
    const said = rows.length === 0 ? none : "";
    if (nothing.textContent !== said) nothing.textContent = said;
  }

  const nothing = el("p", "ds-short-list-none");
  nothing.setAttribute("role", "status");
  return {
    el: box,
    show(next, searching = false) {
      rows = next;
      isSearching = searching;
      draw();
    },
    fold() {
      isOpen = false;
      draw();
    },
  };
}

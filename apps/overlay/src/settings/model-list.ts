import { chip, pressRow } from "../ui/index.js";
import { h, select } from "./dom.js";
import { setupFields, type SetupFields } from "./setup-fields.js";

export interface ListModel {
  id: string;
  name: string;
  note?: string;
  service?: string;
  free?: boolean;
  maker?: string;
  contextTokens?: number;
  priced?: boolean;
  inPrice?: number;
  outPrice?: number;
  images?: boolean;
  created?: number;
  isLocal?: boolean;
}

export type ModelSort = "new" | "price" | "name";
export interface ModelFilter {
  text: string;
  free: boolean;
  cheap: boolean;
  images: boolean;
  maker: string;
  sort: ModelSort;
  place?: "mac" | "services" | undefined;
}

export const NO_FILTER: ModelFilter = { text: "", free: false, cheap: false, images: false, maker: "", sort: "new" };
const CHEAP_IN = 1;
const SEARCH_FROM = 9;

const total = (m: ListModel): number => (m.inPrice === undefined || m.outPrice === undefined ? Infinity : m.inPrice + m.outPrice);
const ORDER: Record<ModelSort, (a: ListModel, b: ListModel) => number> = {
  new: (a, b) => (b.created ?? 0) - (a.created ?? 0),
  price: (a, b) => (total(a) === total(b) ? 0 : total(a) - total(b)),
  name: (a, b) => a.name.localeCompare(b.name),
};

export function hasWords(text: string, typed: string): boolean {
  const all = text.toLowerCase();
  return typed.toLowerCase().split(/\s+/).every((w) => all.includes(w));
}

export function filterModels(models: readonly ListModel[], f: ModelFilter): ListModel[] {
  return models
    .filter((m) => {
      return (
        hasWords(`${m.name} ${m.service ?? ""} ${m.maker ?? ""} ${m.id}`, f.text) &&
        (!f.free || m.free === true) &&
        (!f.cheap || (m.inPrice !== undefined && m.inPrice <= CHEAP_IN)) &&
        (!f.images || m.images === true) &&
        (f.maker === "" || m.maker === f.maker) &&
        (f.place === undefined || (f.place === "mac") === (m.isLocal === true))
      );
    })
    .sort(ORDER[f.sort]);
}

const usd = (n: number): string => `$${Number(n.toFixed(n >= 1 ? 2 : 3))}`;
const size = (n: number): string => (n >= 1e6 ? `${Math.round(n / 1e5) / 10}M` : `${Math.round(n / 1000)}K`);

export const FIRST_CHOICE = "Good first choice";

export function modelFacts(m: ListModel): string {
  if (m.note !== undefined) return m.note;
  return [m.service, m.maker, m.contextTokens !== undefined ? `${size(m.contextTokens)} context` : undefined, m.images === true ? "sees images" : undefined].filter((f) => f !== undefined).join(" · ");
}

export function modelPrice(m: ListModel): string {
  if (m.free === true) return "Free";
  return m.inPrice === undefined || m.outPrice === undefined ? (m.priced === false ? "Price unknown" : "") : `${usd(m.inPrice)} in · ${usd(m.outPrice)} out`;
}

export interface ModelList {
  nodes: Node[];
  value(): string;
  refresh(): void;
  narrow(change: Pick<ModelFilter, "text" | "place">): void;
  count(): number;
}

export interface ManyModels {
  has(id: string): boolean;
  locked(id: string): boolean;
  flip(id: string): void;
  mark(id: string): Element | null;
}

export interface ModelListOptions {
  fields?: SetupFields;
  many?: ManyModels;
  models: readonly ListModel[];
  suggested?: readonly string[];
  selected?: string | undefined;
  inUse?: string | undefined;
  onChange?: (id: string) => void;
  onResize?: () => void;
}

export function modelList(o: ModelListOptions): ModelList {
  const suggested = (o.suggested ?? []).filter((id) => o.models.some((m) => m.id === id));
  const known = (id: string | undefined): boolean => o.models.some((m) => m.id === id);
  const many = o.many;
  let picked = many !== undefined ? "" : (known(o.selected) ? o.selected : (suggested[0] ?? o.models[0]?.id)) ?? "";
  const first = many === undefined ? suggested.find((id) => id !== o.inUse) : undefined;
  const split = suggested.length > 0 && o.models.some((m) => !suggested.includes(m.id));
  const now = split && known(o.inUse) && !suggested.includes(o.inUse ?? "") ? o.inUse : undefined;
  let filter: ModelFilter = NO_FILTER;
  const box = h("div", { className: "ml-list", attrs: { role: many !== undefined ? "group" : "radiogroup", "aria-label": "Models" } });
  const hiddenPick = h("p", { className: "hint", attrs: { "data-note": "hidden-pick" } });

  const rows = (): HTMLButtonElement[] => [...box.querySelectorAll<HTMLButtonElement>(".ml-row")];
  const mark = (): void => {
    const all = rows();
    if (many !== undefined) {
      for (const r of all) {
        const id = r.dataset["model"] ?? "";
        r.setAttribute("aria-checked", String(many.has(id)));
        r.setAttribute("aria-disabled", String(many.locked(id)));
        const word = r.querySelector(".ml-add");
        if (word !== null) word.textContent = many.has(id) ? "Added" : "Add";
      }
      hiddenPick.hidden = true;
      return;
    }
    const at = all.find((r) => r.dataset["model"] === picked);
    for (const r of all) {
      r.setAttribute("aria-checked", String(r === at));
      r.tabIndex = r === (at ?? all[0]) ? 0 : -1;
    }
    hiddenPick.hidden = at !== undefined || picked === "";
    hiddenPick.textContent = `Still picked: ${o.models.find((m) => m.id === picked)?.name ?? picked}`;
  };
  const pick = (id: string): void => {
    if (id === picked) return;
    picked = id;
    mark();
    o.onChange?.(id);
    o.onResize?.();
  };

  const row = (m: ListModel): HTMLElement => {
    const facts = [m.id === first ? FIRST_CHOICE : "", modelFacts(m)].filter((f) => f !== "").join(" · ");
    const price = modelPrice(m);
    return pressRow({
      title: h("span", { className: "ml-name", text: m.name }),
      ...(facts !== "" ? { sub: h("span", { className: "ml-facts", text: facts }) } : {}),
      mark: many === undefined,
      lead: many?.mark(m.id) ?? null,
      aside: many === undefined ? price : h("span", { className: "ml-end" }, [h("span", { text: price }), h("span", { className: "ml-add" })]),
      className: "ml-row",
      attrs: { role: many !== undefined ? "checkbox" : "radio", "data-model": m.id },
      onClick: () => {
        if (many === undefined) pick(m.id);
        else if (!many.locked(m.id)) many.flip(m.id);
      },
    });
  };

  const draw = (): void => {
    const hits = filterModels(o.models, filter);
    const ours = suggested.flatMap((id) => hits.filter((m) => m.id === id));
    const rest = hits.filter((m) => !suggested.includes(m.id) && m.id !== now);
    const group = (title: string, list: readonly ListModel[]): Node[] => (list.length === 0 ? [] : [...(title !== "" ? [h("p", { className: "ml-group", text: title })] : []), ...list.map(row)]);
    box.replaceChildren(
      ...group("In use now", hits.filter((m) => m.id === now)),
      ...group(now === undefined ? "" : "Other models", [...ours, ...rest]),
      ...(hits.length === 0 && many === undefined ? [h("p", { className: "ml-none", text: "No model fits. Clear a filter or try another word." })] : []),
    );
    mark();
    o.onResize?.();
  };

  box.addEventListener("keydown", (e) => {
    const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    const all = rows();
    const at = all.findIndex((r) => r === document.activeElement);
    if (step === 0 || at < 0) return;
    e.preventDefault();
    const next = all[(at + step + all.length) % all.length];
    if (next?.dataset["model"] === undefined) return;
    if (many === undefined) pick(next.dataset["model"]);
    next.focus();
  });

  const set = (change: Partial<ModelFilter>): void => {
    filter = { ...filter, ...change };
    draw();
    box.scrollTop = 0;
  };
  const tools = o.models.length < SEARCH_FROM ? [] : [...(many === undefined ? [searchField(o.models.length, o.fields ?? setupFields(false), set)] : []), filterBar(o.models, set)];
  draw();
  return { nodes: [h("div", { className: "ml-pick" }, [...tools, box, hiddenPick])], value: () => picked, refresh: mark, narrow: set, count: () => rows().length };
}

const searchField = (many: number, fields: SetupFields, set: (change: Partial<ModelFilter>) => void): HTMLElement =>
  fields.input({ value: "", type: "search", name: "model-search", placeholder: `Search ${many} models`, label: "Search models", attrs: { autocomplete: "off", spellcheck: "false" }, onInput: (text) => set({ text }) });

function filterBar(models: readonly ListModel[], set: (change: Partial<ModelFilter>) => void): HTMLElement {
  const only = (key: "free" | "cheap" | "images", text: string, title: string): HTMLElement =>
    chip(text, { title, className: "ml-chip", attrs: { "data-filter": key }, onChange: (on) => set({ [key]: on }) });
  const count = new Map<string, number>();
  for (const m of models) if (m.maker !== undefined) count.set(m.maker, (count.get(m.maker) ?? 0) + 1);
  const makers = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const maker = select({
    label: "Maker",
    name: "model-maker",
    size: "small",
    options: [{ value: "", label: "All makers" }, ...makers.map(([m, n]) => ({ value: m, label: `${m} (${n})` }))],
    value: "",
    onChange: (v) => set({ maker: v }),
  });
  const sort = select<ModelSort>({
    label: "Sort",
    name: "model-sort",
    size: "small",
    options: [{ value: "new", label: "Newest" }, { value: "price", label: "Cheapest" }, { value: "name", label: "Name" }],
    value: "new",
    onChange: (v) => set({ sort: v }),
  });
  return h("div", { className: "ml-filters" }, [
    only("free", "Free", "Models that cost nothing"),
    only("cheap", "Up to $1", "At most $1 per million tokens you send"),
    only("images", "Sees images", "Models that can look at a picture"),
    makers.length > 1 ? maker : null,
    sort,
  ]);
}

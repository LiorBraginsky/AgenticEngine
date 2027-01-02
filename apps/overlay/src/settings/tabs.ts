import { icon, sidebar } from "../ui/ds.js";
import { showPageTitle } from "../ui/index.js";
import { isInner, pageInfo, TABS, tabOf, type InnerId, type PageId, type TabId } from "./page-list.js";

const STORAGE_KEY = "settings.tab";
const LEGACY: Readonly<Record<string, TabId>> = { model: "models", appearance: "look", privacy: "memory", advanced: "general", about: "general", tasks: "permissions", usage: "spending", limits: "spending" };

export function isTabId(v: unknown): v is TabId {
  return TABS.some((t) => t.id === v);
}

export interface PageItem {
  id: string;
  label: string;
  sub?: string;
  mark?: () => Element;
}

export interface Tabs {
  current(): PageId;
  item(id: PageId): PageItem | undefined;
  select(id: PageId, item?: PageItem): void;
  rename(id: PageId, item: PageItem): void;
  footer: HTMLElement;
}

export interface TabsDeps {
  storage?: Pick<Storage, "getItem" | "setItem">;
  keyTarget?: Pick<Window, "addEventListener">;
  header?: HTMLElement;
  onChange?: (id: PageId, from: PageId, item?: PageItem) => void;
  onRename?: (id: PageId, item: PageItem) => void;
  onPress?: () => void;
}

export function mountTabs(host: HTMLElement, main: HTMLElement, deps: TabsDeps = {}): Tabs {
  let saved: string | null = null;
  try {
    saved = deps.storage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    saved = null;
  }
  const first: TabId = isTabId(saved) ? saved : (LEGACY[saved ?? ""] ?? "general");
  let page: PageId = first;
  const items = new Map<PageId, PageItem>();

  const footer = document.createElement("div");
  footer.className = "st-side-status";
  const bar = sidebar({
    label: "Settings pages", items: TABS, selected: first, footer, onSelect: (id) => apply(id as TabId),
    ...(deps.header ? { header: deps.header } : {}),
  });
  for (const { id } of TABS) {
    bar.el.querySelector(`[data-id="${id}"]`)?.addEventListener("click", () => {
      deps.onPress?.();
      if (page !== id) apply(id);
    });
  }
  host.replaceChildren(bar.el);

  function apply(id: PageId, from = page): void {
    page = id;
    main.dataset["tab"] = id;
    main.scrollTop = 0;
    try {
      deps.storage?.setItem(STORAGE_KEY, tabOf(id));
    } catch {
    }
    deps.onChange?.(id, from, items.get(id));
  }

  function select(id: PageId, item = items.get(id)): void {
    const before = bar.selected();
    const from = page;
    const isOther = item?.id !== items.get(id)?.id;
    if (item !== undefined) items.set(id, item);
    bar.select(tabOf(id));
    if (page !== id || isOther || bar.selected() === before) apply(id, from);
  }

  function rename(id: PageId, item: PageItem): void {
    items.set(id, item);
    if (page === id) deps.onRename?.(id, item);
  }

  (deps.keyTarget ?? window).addEventListener("keydown", (ev: Event) => {
    const e = ev as KeyboardEvent;
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    const t = TABS[Number(e.key) - 1];
    if (t === undefined) return;
    e.preventDefault();
    select(t.id);
  });

  apply(first);
  return { current: () => page, item: (id) => items.get(id), select, rename, footer };
}

export function mountTitle(title: HTMLElement, back: HTMLButtonElement, open: (id: PageId, from: InnerId) => void): (id: PageId, from: PageId, item?: PageItem, isRename?: boolean) => void {
  const shown = new Map<PageId, string>();
  const ups = new Map<PageId, PageId | undefined>();
  let up: PageId | undefined;
  let at: InnerId | undefined;
  const upLabel = document.createElement("span");
  back.append(icon("back", 14), upLabel);
  back.addEventListener("click", () => {
    if (up !== undefined && at !== undefined) open(up, at);
  });
  return (id, from, item, isRename = false) => {
    const { label, inside, alsoFrom = [] } = pageInfo(id);
    shown.set(id, item?.label ?? label);
    showPageTitle(title, item?.label ?? label, item?.mark?.(), item?.sub);
    if (id !== from && (ups.get(from) !== id || !ups.has(id))) ups.set(id, alsoFrom.includes(from) ? from : inside);
    up = ups.get(id);
    at = isInner(id) ? id : undefined;
    back.hidden = inside === undefined;
    upLabel.textContent = up === undefined ? "" : (shown.get(up) ?? pageInfo(up).label);
    if (inside !== undefined && !isRename) back.focus();
  };
}

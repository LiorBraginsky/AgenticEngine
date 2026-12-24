import { sidebar, type IconName } from "../ui/ds.js";

export const TABS = [
  { id: "general", label: "General", icon: "gear" },
  { id: "model", label: "Model", icon: "brain" },
  { id: "voice", label: "Voice", icon: "mic" },
  { id: "appearance", label: "Appearance", icon: "eye" },
  { id: "connectors", label: "Connectors", icon: "plug" },
  { id: "privacy", label: "Privacy", icon: "lock" },
  { id: "usage", label: "Usage", icon: "chart" },
  { id: "advanced", label: "Advanced", icon: "sliders" },
  { id: "about", label: "About", icon: "info" },
] as const satisfies readonly { id: string; label: string; icon: IconName }[];

export type TabId = (typeof TABS)[number]["id"];

export const SECTION_TAB: Readonly<Record<string, TabId>> = {
  shortcuts: "general",
  keys: "advanced",
  models: "advanced",
  voice: "voice",
  presence: "appearance",
  pill: "appearance",
  look: "appearance",
  memory: "privacy",
  proactivity: "privacy",
  assistant: "advanced",
  endpoints: "advanced",
  env: "advanced",
};

const STORAGE_KEY = "settings.tab";
const LEGACY: Readonly<Record<string, TabId>> = { models: "model" };

export function isTabId(v: unknown): v is TabId {
  return TABS.some((t) => t.id === v);
}

export interface Tabs {
  current(): TabId;
  select(id: TabId, opts?: { focus?: boolean }): void;
  footer: HTMLElement;
}

export interface TabsDeps {
  storage?: Pick<Storage, "getItem" | "setItem">;
  keyTarget?: Pick<Window, "addEventListener">;
  onChange?: (id: TabId) => void;
}

export function mountTabs(host: HTMLElement, main: HTMLElement, deps: TabsDeps = {}): Tabs {
  let saved: string | null = null;
  try {
    saved = deps.storage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    saved = null;
  }
  const first: TabId = isTabId(saved) ? saved : (LEGACY[saved ?? ""] ?? "general");

  const footer = document.createElement("div");
  footer.className = "st-side-status";
  const bar = sidebar({ label: "Settings sections", items: TABS, selected: first, footer, onSelect: (id) => apply(id as TabId) });
  host.replaceChildren(bar.el);

  function apply(id: TabId): void {
    main.dataset["tab"] = id;
    main.scrollTop = 0;
    try {
      deps.storage?.setItem(STORAGE_KEY, id);
    } catch {
    }
    deps.onChange?.(id);
  }

  function select(id: TabId, opts: { focus?: boolean } = {}): void {
    bar.select(id);
    if (main.dataset["tab"] !== id) apply(id);
    if (opts.focus) bar.el.querySelector<HTMLElement>(`[data-id="${id}"]`)?.focus();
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
  return { current: () => bar.selected() as TabId, select, footer };
}

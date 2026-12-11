/**
 * Settings sections in a vertical left sidebar (redesign v1, SET-07; IA from the SET-09 audit).
 * Every form card carries a `data-tab`; <main> carries the selected section and CSS hides the
 * other cards, so the form can re-render freely without knowing which section is open. Cards
 * without a `data-tab` (a connection problem, a settings-file problem) show in every section.
 *
 * Keyboard: the sidebar is one tab stop (↑/↓, Home/End, from ui/ds.ts); ⌘1…⌘8 jump.
 */
import { sidebar, type IconName } from "../ui/ds.js";

export const TABS = [
  { id: "general", label: "General", icon: "gear" },
  { id: "model", label: "Model", icon: "brain" },
  { id: "voice", label: "Voice", icon: "mic" },
  { id: "appearance", label: "Appearance", icon: "eye" },
  { id: "connectors", label: "Connectors", icon: "plug" },
  { id: "privacy", label: "Privacy", icon: "lock" },
  { id: "advanced", label: "Advanced", icon: "sliders" },
  { id: "about", label: "About", icon: "info" },
] as const satisfies readonly { id: string; label: string; icon: IconName }[];

export type TabId = (typeof TABS)[number]["id"];

/** Which section each form card (sections-*.ts `section(id, …)`) belongs to. */
export const SECTION_TAB: Readonly<Record<string, TabId>> = {
  shortcuts: "general",
  "claude-code": "general",
  keys: "advanced", // Model is one flow (quick setup); every key stays editable here (2026-12-10)
  models: "advanced",
  voice: "voice",
  "voice-languages": "voice",
  presence: "appearance",
  pill: "appearance",
  look: "appearance",
  proactivity: "privacy",
  assistant: "advanced",
  endpoints: "advanced",
  env: "advanced",
};

const STORAGE_KEY = "settings.tab";
/** Ids remembered by the earlier tab bar (PR 182). */
const LEGACY: Readonly<Record<string, TabId>> = { models: "model" };

export function isTabId(v: unknown): v is TabId {
  return TABS.some((t) => t.id === v);
}

export interface Tabs {
  current(): TabId;
  select(id: TabId, opts?: { focus?: boolean }): void;
  /** Sidebar footer: the engine connection status lives here (audit A-02). */
  footer: HTMLElement;
}

export interface TabsDeps {
  /** Remembers the last section between openings; omitted in tests. */
  storage?: Pick<Storage, "getItem" | "setItem">;
  /** Where key shortcuts (⌘1…⌘8) are heard; default window. */
  keyTarget?: Pick<Window, "addEventListener">;
  /** Told the new section after every change (e.g. to set the page title). */
  onChange?: (id: TabId) => void;
}

/** Build the sidebar into `host` and drive `main`'s data-tab. */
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
      /* storage full or blocked: the section just is not remembered */
    }
    deps.onChange?.(id);
  }

  function select(id: TabId, opts: { focus?: boolean } = {}): void {
    bar.select(id); // calls apply() through onSelect when the section changes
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

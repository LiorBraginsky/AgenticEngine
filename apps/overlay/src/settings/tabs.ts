/**
 * Settings tabs (Lior, 2026-12-10: "too complex, split it into tabs"). Every card carries a
 * `data-tab`; the <main> element carries the selected tab and CSS hides the other cards, so
 * the form can re-render freely without knowing which tab is open. Cards without a
 * `data-tab` (connection status, Save/Revert) show on every tab.
 *
 * Keyboard: the tab bar is an ARIA tablist (←/→, Home/End move and select); ⌘1…⌘5 jump.
 */
import { h } from "./dom.js";

export const TABS = [
  { id: "general", label: "General" },
  { id: "models", label: "Models" },
  { id: "voice", label: "Voice" },
  { id: "appearance", label: "Appearance" },
  { id: "connectors", label: "Connectors" },
] as const;

export type TabId = (typeof TABS)[number]["id"];

/** Which tab each form section (sections-*.ts `section(id, …)`) belongs to. */
export const SECTION_TAB: Readonly<Record<string, TabId>> = {
  assistant: "general",
  shortcuts: "general",
  proactivity: "general",
  models: "models",
  endpoints: "models",
  keys: "models",
  voice: "voice",
  presence: "appearance",
};

const STORAGE_KEY = "settings.tab";

export function isTabId(v: unknown): v is TabId {
  return TABS.some((t) => t.id === v);
}

export interface Tabs {
  current(): TabId;
  select(id: TabId, opts?: { focus?: boolean }): void;
}

export interface TabsDeps {
  /** Remembers the last tab between openings; omitted in tests. */
  storage?: Pick<Storage, "getItem" | "setItem">;
  /** Where key shortcuts (⌘1…⌘5) are heard; default window. */
  keyTarget?: Pick<Window, "addEventListener">;
}

/** Build the tab bar into `nav` and drive `main`'s data-tab. */
export function mountTabs(nav: HTMLElement, main: HTMLElement, deps: TabsDeps = {}): Tabs {
  nav.setAttribute("role", "tablist");
  nav.setAttribute("aria-label", "Settings sections");
  const buttons = TABS.map((t) => {
    const b = h("button", { className: "tab", text: t.label, attrs: { type: "button", role: "tab", "data-tab-id": t.id, id: `tab-${t.id}` } });
    b.addEventListener("click", () => select(t.id));
    nav.appendChild(b);
    return b;
  });

  let current: TabId = "general";
  function select(id: TabId, opts: { focus?: boolean } = {}): void {
    current = id;
    main.dataset["tab"] = id;
    buttons.forEach((b, i) => {
      const on = TABS[i]?.id === id;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && opts.focus) b.focus();
    });
    try {
      deps.storage?.setItem(STORAGE_KEY, id);
    } catch {
      /* storage full or blocked: the tab just is not remembered */
    }
  }

  nav.addEventListener("keydown", (e: KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === current);
    let next: number | undefined;
    if (e.key === "ArrowRight") next = (i + 1) % TABS.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TABS.length - 1;
    const t = next === undefined ? undefined : TABS[next];
    if (t === undefined) return;
    e.preventDefault();
    select(t.id, { focus: true });
  });
  (deps.keyTarget ?? window).addEventListener("keydown", (ev: Event) => {
    const e = ev as KeyboardEvent;
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    const t = TABS[Number(e.key) - 1];
    if (t === undefined) return;
    e.preventDefault();
    select(t.id);
  });

  let saved: string | null = null;
  try {
    saved = deps.storage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    saved = null;
  }
  select(isTabId(saved) ? saved : "general");
  return { current: () => current, select };
}

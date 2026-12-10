/** Settings tabs (happy-dom): one tab's cards at a time, keyboard, remembered choice. */
import { test, expect, afterEach } from "bun:test";
import { mountTabs, SECTION_TAB, TABS } from "./tabs.js";
import { createSettingsController } from "./controller.js";
import { sampleView } from "./fixtures.test-util.js";

let host: HTMLElement | null = null;
afterEach(() => {
  host?.remove();
  host = null;
});

function page() {
  host = document.createElement("div");
  document.body.appendChild(host);
  const main = document.createElement("main");
  const nav = document.createElement("nav");
  const root = document.createElement("div");
  main.append(nav, root);
  host.appendChild(main);
  const keys = document.createElement("div");
  return { main, nav, root, keys };
}

function store(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

function key(target: EventTarget, init: Record<string, unknown>): void {
  target.dispatchEvent(Object.assign(new window.Event("keydown") as unknown as Event, init));
}

test("every form card is tagged with a tab, and the tab bar lists them all", async () => {
  const { main, nav, root } = page();
  mountTabs(nav, main, { keyTarget: document.createElement("div") as unknown as Window });
  const fetchFn = () => Promise.resolve(new Response(JSON.stringify(sampleView()), { status: 200 }));
  const c = createSettingsController({ api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "T", timeoutMs: 1000 }, root });
  await c.load();
  const cards = [...root.querySelectorAll<HTMLElement>("section[data-section]")].filter((s) => s.dataset["section"] !== "status");
  expect(cards.length).toBe(Object.keys(SECTION_TAB).length);
  for (const card of cards) expect(card.dataset["tab"]).toBe(SECTION_TAB[card.dataset["section"] ?? ""]!);
  // A healthy connection shows on General only; Save/Revert is on every tab (no data-tab).
  expect(root.querySelector<HTMLElement>('[data-section="status"]')?.dataset["tab"]).toBe("general");
  expect(root.querySelector<HTMLElement>(".actions")?.dataset["tab"]).toBeUndefined();
  expect([...nav.querySelectorAll("[role=tab]")].map((b) => b.textContent)).toEqual(TABS.map((t) => t.label));
});

test("clicking a tab selects it; arrows, Home/End and ⌘digits move; the choice is remembered", () => {
  const { main, nav, keys } = page();
  const s = store();
  const tabs = mountTabs(nav, main, { storage: s, keyTarget: keys as unknown as Window });
  expect(tabs.current()).toBe("general");
  expect(main.dataset["tab"]).toBe("general");

  nav.querySelector<HTMLButtonElement>('[data-tab-id="voice"]')!.click();
  expect(main.dataset["tab"]).toBe("voice");
  expect(nav.querySelector('[data-tab-id="voice"]')?.getAttribute("aria-selected")).toBe("true");
  expect(nav.querySelector('[data-tab-id="general"]')?.getAttribute("aria-selected")).toBe("false");
  expect(s.m.get("settings.tab")).toBe("voice");

  key(nav, { key: "ArrowRight" });
  expect(tabs.current()).toBe("appearance");
  key(nav, { key: "End" });
  expect(tabs.current()).toBe("connectors");
  key(nav, { key: "ArrowRight" }); // wraps
  expect(tabs.current()).toBe("general");
  key(nav, { key: "ArrowLeft" });
  expect(tabs.current()).toBe("connectors");
  key(nav, { key: "Home" });
  expect(tabs.current()).toBe("general");

  key(keys, { key: "2", metaKey: true });
  expect(tabs.current()).toBe("models");
  key(keys, { key: "3" }); // no modifier: typing a digit in a field never switches tabs
  expect(tabs.current()).toBe("models");
});

test("a remembered tab opens first; an unknown stored value falls back to General", () => {
  const a = page();
  expect(mountTabs(a.nav, a.main, { storage: store({ "settings.tab": "models" }), keyTarget: a.keys as unknown as Window }).current()).toBe("models");
  host?.remove();
  const b = page();
  expect(mountTabs(b.nav, b.main, { storage: store({ "settings.tab": "bogus" }), keyTarget: b.keys as unknown as Window }).current()).toBe("general");
});

test("a connection problem shows on every tab", async () => {
  const { main, nav, root } = page();
  mountTabs(nav, main, { keyTarget: document.createElement("div") as unknown as Window });
  const fetchFn = () => Promise.reject(new Error("down"));
  const c = createSettingsController({ api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "T", timeoutMs: 1000 }, root });
  await c.load();
  const status = root.querySelector<HTMLElement>('[data-section="status"]');
  expect(status?.textContent).toContain("unreachable");
  expect(status?.dataset["tab"]).toBeUndefined();
});

/** Settings sidebar (happy-dom): one section's cards at a time, keyboard, remembered choice. */
import { test, expect, afterEach } from "bun:test";
import { readFileSync } from "node:fs";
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
  const side = document.createElement("div");
  const root = document.createElement("div");
  main.append(root);
  host.append(side, main);
  const keys = document.createElement("div");
  return { main, side, root, keys };
}

function store(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

function key(target: EventTarget, init: Record<string, unknown>): void {
  target.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true }) as unknown as Event, init));
}

const item = (side: HTMLElement, id: string) => side.querySelector<HTMLButtonElement>(`.ds-side-item[data-id="${id}"]`)!;

test("the sidebar lists the eight sections of the audit (SET-09) as a vertical nav", () => {
  const { main, side, keys } = page();
  mountTabs(side, main, { keyTarget: keys as unknown as Window });
  const nav = side.querySelector("nav.ds-sidebar");
  expect(nav).not.toBeNull();
  expect([...side.querySelectorAll(".ds-side-item")].map((b) => b.textContent)).toEqual([
    "General", "Model", "Voice", "Appearance", "Connectors", "Privacy", "Advanced", "About",
  ]);
  expect(side.querySelector(".st-side-status")).not.toBeNull();
});

test("every form card is tagged with a section; nothing in the form is a Save/Revert bar", async () => {
  const { main, side, root, keys } = page();
  mountTabs(side, main, { keyTarget: keys as unknown as Window });
  const fetchFn = () => Promise.resolve(new Response(JSON.stringify(sampleView()), { status: 200 }));
  const c = createSettingsController({ api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "T", timeoutMs: 1000 }, root });
  await c.load();
  const cards = [...root.querySelectorAll<HTMLElement>("section[data-section]")];
  // The env card only shows when the environment overrides something.
  expect(cards.length).toBe(Object.keys(SECTION_TAB).length - 1);
  for (const card of cards) expect(card.dataset["tab"]).toBe(SECTION_TAB[card.dataset["section"] ?? ""]!);
  expect(root.querySelector("[data-action=save], [data-action=revert]")).toBeNull();
});

test("clicking selects; ↑/↓ and Home/End move; ⌘digits jump; the choice is remembered", () => {
  const { main, side, keys } = page();
  const s = store();
  const changes: string[] = [];
  const tabs = mountTabs(side, main, { storage: s, keyTarget: keys as unknown as Window, onChange: (id) => changes.push(id) });
  expect(tabs.current()).toBe("general");
  expect(main.dataset["tab"]).toBe("general");

  item(side, "voice").click();
  expect(main.dataset["tab"]).toBe("voice");
  expect(item(side, "voice").getAttribute("aria-current")).toBe("page");
  expect(item(side, "general").hasAttribute("aria-current")).toBe(false);
  expect(s.m.get("settings.tab")).toBe("voice");

  key(item(side, "voice"), { key: "ArrowDown" });
  expect(tabs.current()).toBe("appearance");
  expect(main.dataset["tab"]).toBe("appearance");
  key(item(side, "appearance"), { key: "End" });
  expect(tabs.current()).toBe("about");
  key(item(side, "about"), { key: "Home" });
  expect(tabs.current()).toBe("general");

  key(keys, { key: "2", metaKey: true });
  expect(tabs.current()).toBe("model");
  expect(main.dataset["tab"]).toBe("model");
  key(keys, { key: "8", metaKey: true });
  expect(tabs.current()).toBe("about");
  key(keys, { key: "3" }); // no modifier: typing a digit in a field never switches sections
  expect(tabs.current()).toBe("about");
  expect(changes[changes.length - 1]).toBe("about");
});

test("select() from code (e.g. onboarding opens Model) moves the sidebar too", () => {
  const { main, side, keys } = page();
  const tabs = mountTabs(side, main, { keyTarget: keys as unknown as Window });
  tabs.select("model");
  expect(main.dataset["tab"]).toBe("model");
  expect(item(side, "model").getAttribute("aria-current")).toBe("page");
});

test("a remembered section opens first; the old 'models' id maps to Model; unknown falls back to General", () => {
  const open = (saved: string) => {
    host?.remove();
    const p = page();
    return mountTabs(p.side, p.main, { storage: store({ "settings.tab": saved }), keyTarget: p.keys as unknown as Window }).current();
  };
  expect(open("privacy")).toBe("privacy");
  expect(open("models")).toBe("model");
  expect(open("bogus")).toBe("general");
});

test("TABS ids are unique and every card's section exists", () => {
  const ids = TABS.map((t) => t.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const tab of Object.values(SECTION_TAB)) expect(ids).toContain(tab);
});

test("settings.css hides other sections' cards for every section id", () => {
  const css = readFileSync(new URL("./settings.css", import.meta.url), "utf8");
  for (const t of TABS) expect(css).toContain(`main[data-tab="${t.id}"] [data-tab]:not([data-tab="${t.id}"])`);
  // Control rules set display on buttons; a [hidden] control (e.g. Browse catalog) must stay hidden.
  expect(css).toContain("main [hidden] { display: none !important; }");
});

test("a connection problem shows in every section", async () => {
  const { main, side, root, keys } = page();
  mountTabs(side, main, { keyTarget: keys as unknown as Window });
  const fetchFn = () => Promise.reject(new Error("down"));
  const c = createSettingsController({ api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "T", timeoutMs: 1000 }, root });
  await c.load();
  const status = root.querySelector<HTMLElement>('[data-section="status"]');
  expect(status?.textContent).toContain("unreachable");
  expect(status?.dataset["tab"]).toBeUndefined();
});

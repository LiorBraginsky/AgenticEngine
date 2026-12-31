import { test, expect, afterEach } from "bun:test";
import { readFileSync } from "node:fs";
import { PAGE_IDS, TABS, type PageId } from "./page-list.js";
import { findSettings } from "./search.js";
import { mountTabs, mountTitle } from "./tabs.js";
import { createSettingsController } from "./controller.js";
import { sampleView } from "./fixtures.test-util.js";
import { voiceLive } from "./voice/voice-page.test-util.js";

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

test("the sidebar lists the nine pages in order as a vertical nav", () => {
  const { main, side, keys } = page();
  mountTabs(side, main, { keyTarget: keys as unknown as Window });
  const nav = side.querySelector("nav.ds-sidebar");
  expect(nav).not.toBeNull();
  expect([...side.querySelectorAll(".ds-side-item")].map((b) => b.textContent)).toEqual([
    "General", "Look", "Voice", "Models", "Connectors", "Memory", "Tasks", "Usage", "Limits",
  ]);
  expect(side.querySelector(".st-side-status")).not.toBeNull();
});

const CARDS: readonly (readonly [PageId, readonly string[]])[] = [
  ["general", ["shortcuts"]], ["look", ["pill"]], ["voice", ["voice"]], ["models", ["services"]],
  ["connectors", ["screen"]], ["memory", ["memory"]], ["tasks", ["proactivity"]], ["advanced", ["models", "endpoints", "assistant"]],
];

test("every form card sits on its own page; nothing in the form is a Save/Revert bar", async () => {
  const { main, side, root, keys } = page();
  mountTabs(side, main, { keyTarget: keys as unknown as Window });
  const fetchFn = () => Promise.resolve(new Response(JSON.stringify(sampleView()), { status: 200 }));
  const api = { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "T", timeoutMs: 1000 };
  const c = createSettingsController({ api, voice: voiceLive(api), root });
  await c.load();
  const sections = (id: PageId) => [...root.querySelectorAll<HTMLElement>(`.st-page[data-tab="${id}"] section[data-section]`)].map((x) => x.dataset["section"] ?? "");
  expect(PAGE_IDS.map((id) => [id, sections(id)] as const).filter(([, found]) => found.length > 0)).toEqual(CARDS.map(([id, found]) => [id, [...found]]));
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
  expect(tabs.current()).toBe("models");
  expect(main.dataset["tab"]).toBe("models");
  key(item(side, "models"), { key: "End" });
  expect(tabs.current()).toBe("limits");
  key(item(side, "limits"), { key: "Home" });
  expect(tabs.current()).toBe("general");

  key(keys, { key: "2", metaKey: true });
  expect(tabs.current()).toBe("look");
  expect(main.dataset["tab"]).toBe("look");
  key(keys, { key: "8", metaKey: true });
  expect(tabs.current()).toBe("usage");
  key(keys, { key: "9", metaKey: true });
  key(keys, { key: "3" });
  expect(tabs.current()).toBe("limits");
  expect(changes[changes.length - 1]).toBe("limits");
});

test("select() from code (e.g. onboarding opens Models) moves the sidebar too", () => {
  const { main, side, keys } = page();
  const tabs = mountTabs(side, main, { keyTarget: keys as unknown as Window });
  tabs.select("models");
  expect(main.dataset["tab"]).toBe("models");
  expect(item(side, "models").getAttribute("aria-current")).toBe("page");
});

test("Advanced opens inside General: the sidebar stays, General is what is remembered, and both ways back work", () => {
  const { main, side, keys } = page();
  const s = store();
  const title = document.createElement("h1");
  const back = document.createElement("button");
  const show = mountTitle(title, back, (id) => tabs.select(id));
  const tabs = mountTabs(side, main, { storage: s, keyTarget: keys as unknown as Window, onChange: show });
  expect(back.hidden).toBe(true);
  tabs.select("advanced");
  expect([main.dataset["tab"], title.textContent, back.hidden, back.textContent]).toEqual(["advanced", "Advanced", false, "General"]);
  expect(item(side, "general").getAttribute("aria-current")).toBe("page");
  expect(s.m.get("settings.tab")).toBe("general");
  back.click();
  expect([main.dataset["tab"], title.textContent, back.hidden]).toEqual(["general", "General", true]);
  tabs.select("advanced");
  item(side, "general").click();
  expect(tabs.current()).toBe("general");
});

test("All voice models opened from Models goes back to Models, and from anywhere else to Voice", () => {
  const { main, side, keys } = page();
  const back = document.createElement("button");
  const show = mountTitle(document.createElement("h1"), back, (id) => tabs.select(id));
  const tabs = mountTabs(side, main, { keyTarget: keys as unknown as Window, onChange: show });
  const wayBack = (from: PageId): string => {
    tabs.select(from);
    tabs.select("voice-models");
    tabs.select("voice-models");
    const said = back.textContent ?? "";
    back.click();
    return `${said} ${tabs.current()}`;
  };
  expect([wayBack("models"), wayBack("voice"), wayBack("general")]).toEqual(["Models models", "Voice voice", "Voice voice"]);
});

test("a remembered page opens first; an id from before the pages were regrouped opens the page that holds its settings now", () => {
  const open = (saved: string) => {
    host?.remove();
    const p = page();
    return mountTabs(p.side, p.main, { storage: store({ "settings.tab": saved }), keyTarget: p.keys as unknown as Window }).current();
  };
  const lands = { memory: "memory", tasks: "tasks", model: "models", models: "models", appearance: "look", privacy: "memory", advanced: "general", about: "general", bogus: "general" };
  for (const [saved, id] of Object.entries(lands)) expect({ saved, id: open(saved) }).toEqual({ saved, id: id as PageId });
});

test("page ids are unique", () => {
  expect(new Set(PAGE_IDS).size).toBe(PAGE_IDS.length);
  expect(PAGE_IDS.length).toBe(TABS.length + 2);
});

test("settings.css shows one page at a time, for every page", () => {
  const css = readFileSync(new URL("./settings.css", import.meta.url), "utf8");
  for (const id of PAGE_IDS) expect(css).toContain(`main[data-tab="${id}"] [data-tab]:not([data-tab="${id}"])`);
  expect(css).toContain("main [hidden] { display: none !important; }");
});

test("a connection problem shows on every page", async () => {
  const { main, side, root, keys } = page();
  mountTabs(side, main, { keyTarget: keys as unknown as Window });
  const fetchFn = () => Promise.reject(new Error("down"));
  const c = createSettingsController({ api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "T", timeoutMs: 1000 }, root });
  await c.load();
  const status = root.querySelector<HTMLElement>('[data-section="status"]');
  expect(status?.textContent).toContain("unreachable");
  expect(status?.closest(".st-page") ?? null).toBeNull();
});

test("search: every typed word starts a word of the setting, without case or accents; plain words and the words on the page work too", () => {
  const ids = (typed: string) => findSettings(typed).map((s) => s.id as string);
  const leads = {
    dark: "theme", hotkey: "open-engine", key: "services", microphone: "listens-with", private: "private-place", sound: "speaks-with", delete: "reset", cost: "usage-models",
    "SPÉAK  fírst now": "speak-first-now", "model memory": "memory-model", "adv log": "activity-log", "Українська": "speaks-with",
    "Model per role": "role-models", "Who answers you": "activity-log", "Memory uses": "memory-model", "Add a language": "speaks-with", "Connect a service": "services",
  };
  for (const [typed, id] of Object.entries(leads)) expect({ typed, ids: ids(typed) }).toEqual({ typed, ids: expect.arrayContaining([id]) as unknown as string[] });
  expect(ids("version")).toEqual(["version"]);
  expect(ids("wake")).toEqual([]);
  expect(ids(" - ")).toEqual([]);
});

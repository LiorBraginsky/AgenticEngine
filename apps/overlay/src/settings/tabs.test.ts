import { test, expect, afterEach } from "bun:test";
import { readFileSync } from "node:fs";
import { SETTINGS } from "./index-of-settings.js";
import { PAGE_IDS, TABS, type PageId } from "./page-list.js";
import { findSettings } from "./search.js";
import { mountTabs, mountTitle } from "./tabs.js";
import { createSettingsController } from "./controller.js";
import { sampleView } from "./fixtures.test-util.js";
import { openModels, type ModelsHarness } from "./service-page.test-util.js";
import { voiceLive } from "./voice/voice-page.test-util.js";

let host: HTMLElement | null = null;
let drawn: ModelsHarness | null = null;
afterEach(() => {
  host?.remove();
  host = null;
  drawn?.close();
  drawn = null;
});

async function draw(view = sampleView()): Promise<HTMLElement> {
  const fetchFn = () => Promise.resolve(new Response(JSON.stringify(view), { status: 200 }));
  const api = { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "T", timeoutMs: 1000 };
  const proactive = { status: () => Promise.resolve(null), unmute: () => Promise.resolve(true), restore: () => Promise.resolve(true) };
  drawn = await openModels(api, { voice: voiceLive(api), proactive });
  return drawn.root;
}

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

test("the sidebar lists the eight pages in order as a vertical nav", () => {
  const { main, side, keys } = page();
  mountTabs(side, main, { keyTarget: keys as unknown as Window });
  const nav = side.querySelector("nav.ds-sidebar");
  expect(nav).not.toBeNull();
  expect([...side.querySelectorAll(".ds-side-item")].map((b) => b.textContent)).toEqual([
    "General", "Look", "Voice and language", "Memory", "Permissions", "Connectors", "Models", "Spending",
  ]);
  expect(side.querySelector(".st-side-status")).not.toBeNull();
});

const CARDS: readonly (readonly [PageId, readonly string[]])[] = [
  ["general", ["shortcuts"]], ["look", ["pill"]], ["voice", ["voice", "listening"]], ["memory", ["memory"]],
  ["permissions", ["apps-and-background"]], ["connectors", ["screen"]], ["models", ["services"]], ["speaks-first", ["proactivity"]],
];

test("every form card sits on its own page; nothing in the form is a Save/Revert bar", async () => {
  const root = await draw();
  const sections = (id: PageId) => [...root.querySelectorAll<HTMLElement>(`.st-page[data-tab="${id}"] section[data-section]`)].map((x) => x.dataset["section"] ?? "");
  expect(PAGE_IDS.map((id) => [id, sections(id)] as const).filter(([, found]) => found.length > 0)).toEqual(CARDS.map(([id, found]) => [id, [...found]]));
  expect(root.querySelector("[data-action=save], [data-action=revert]")).toBeNull();
});

test("the test agent and variables that win over the settings are said on the page Activity log, and the real model is one press away", async () => {
  const view = sampleView();
  view.settings.agent = "mock";
  view.status.overriddenByEnv = ["AGENTIC_MODEL_BRAIN"];
  view.status.runningAgent = "mock";
  const root = await draw(view);
  const page = root.querySelector<HTMLElement>('.st-page[data-tab="activity-log"]')!;
  expect(page.textContent).toContain("On now, no model answers");
  expect(page.textContent).toContain("These win over the settings here: AGENTIC_MODEL_BRAIN");
  page.querySelector<HTMLButtonElement>('[name="agent-real"]')!.click();
  expect(page.querySelector('[data-section="assistant"]')).toBeNull();
});

test("a stored test agent that the environment overrules is not said to be on", async () => {
  const view = sampleView();
  view.settings.agent = "mock";
  view.status.runningAgent = "llm";
  const root = await draw(view);
  expect(root.querySelector('.st-page[data-tab="activity-log"] [data-section="assistant"]')?.textContent).toContain("Saved here, but not in use");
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
  expect(tabs.current()).toBe("memory");
  expect(main.dataset["tab"]).toBe("memory");
  key(item(side, "memory"), { key: "End" });
  expect(tabs.current()).toBe("spending");
  key(item(side, "spending"), { key: "Home" });
  expect(tabs.current()).toBe("general");

  key(keys, { key: "2", metaKey: true });
  expect(tabs.current()).toBe("look");
  expect(main.dataset["tab"]).toBe("look");
  key(keys, { key: "7", metaKey: true });
  expect(tabs.current()).toBe("models");
  key(keys, { key: "8", metaKey: true });
  key(keys, { key: "9", metaKey: true });
  key(keys, { key: "3" });
  expect(tabs.current()).toBe("spending");
  expect(changes[changes.length - 1]).toBe("spending");
});

test("select() from code (e.g. onboarding opens Models) moves the sidebar too", () => {
  const { main, side, keys } = page();
  const tabs = mountTabs(side, main, { keyTarget: keys as unknown as Window });
  tabs.select("models");
  expect(main.dataset["tab"]).toBe("models");
  expect(item(side, "models").getAttribute("aria-current")).toBe("page");
});

test("Licences opens inside General: the sidebar stays, General is what is remembered, and both ways back work", () => {
  const { main, side, keys } = page();
  const s = store();
  const title = document.createElement("h1");
  const back = document.createElement("button");
  const show = mountTitle(title, back, (id) => tabs.select(id));
  const tabs = mountTabs(side, main, { storage: s, keyTarget: keys as unknown as Window, onChange: show });
  expect(back.hidden).toBe(true);
  tabs.select("licences");
  expect([main.dataset["tab"], title.textContent, back.hidden, back.textContent]).toEqual(["licences", "Licences", false, "General"]);
  expect(item(side, "general").getAttribute("aria-current")).toBe("page");
  expect(s.m.get("settings.tab")).toBe("general");
  back.click();
  expect([main.dataset["tab"], title.textContent, back.hidden]).toEqual(["general", "General", true]);
  tabs.select("licences");
  item(side, "general").click();
  expect(tabs.current()).toBe("general");
});

test("Limits opens inside Spending: the sidebar shows Spending, and Back leads there and says which page it left", () => {
  const { main, side, keys } = page();
  const s = store();
  const back = document.createElement("button");
  const left: string[] = [];
  const show = mountTitle(document.createElement("h1"), back, (id, from) => { left.push(from); tabs.select(id); });
  const tabs = mountTabs(side, main, { storage: s, keyTarget: keys as unknown as Window, onChange: show });
  tabs.select("limits");
  expect([main.dataset["tab"], back.hidden, back.textContent, s.m.get("settings.tab")]).toEqual(["limits", false, "Spending", "spending"]);
  expect(item(side, "spending").getAttribute("aria-current")).toBe("page");
  back.click();
  expect([tabs.current(), left]).toEqual(["spending", ["limits"]]);
});

test("Get more voice models opened from a service goes back to that service, and from Voice and language there, and from the search to Models", () => {
  const { main, side, keys } = page();
  const back = document.createElement("button");
  const show = mountTitle(document.createElement("h1"), back, (id) => tabs.select(id));
  const tabs = mountTabs(side, main, { keyTarget: keys as unknown as Window, onChange: show });
  const wayBack = (from: PageId): string => {
    tabs.select(from, from === "service" ? { id: "north", label: "Northwind" } : undefined);
    tabs.select("get-voice");
    tabs.select("get-voice");
    const said = back.textContent ?? "";
    back.click();
    return `${said} ${tabs.current()}`;
  };
  expect([wayBack("service"), wayBack("voice"), wayBack("general")]).toEqual(["Northwind service", "Voice and language voice", "Models models"]);
});

test("Listens and Speaks go back to the page they were opened from: Voice and language, or Models", () => {
  const { main, side, keys } = page();
  const back = document.createElement("button");
  const show = mountTitle(document.createElement("h1"), back, (id) => tabs.select(id));
  const tabs = mountTabs(side, main, { keyTarget: keys as unknown as Window, onChange: show });
  for (const job of ["listens", "speaks"] as const) {
    for (const [from, label] of [["voice", "Voice and language"], ["models", "Models"]] as const) {
      tabs.select(from);
      tabs.select(job);
      tabs.select("get-voice");
      back.click();
      expect([job, back.textContent]).toEqual([job, label]);
      back.click();
      expect(tabs.current()).toBe(from);
    }
  }
});

test("a page about one service is named after it, changes with the service, and each Back leads one step up the way it was opened", () => {
  const { main, side, keys } = page();
  const title = document.createElement("h1");
  const back = document.createElement("button");
  const opened: string[] = [];
  const show = mountTitle(title, back, (id) => tabs.select(id));
  const tabs = mountTabs(side, main, { keyTarget: keys as unknown as Window, onChange: (id, from, item) => { show(id, from, item); opened.push([id, item?.id].filter((t) => t !== undefined).join(" ")); } });
  const north = { id: "north", label: "Northwind" };
  const lark = { id: "lark", label: "Larkspur" };
  const ways = (): string[] => {
    const seen: string[] = [];
    while (!back.hidden) {
      seen.push(`${title.textContent} < ${back.textContent}`);
      back.click();
    }
    return seen;
  };
  tabs.select("models");
  tabs.select("service", north);
  tabs.select("service", lark);
  tabs.select("service-key", lark);
  expect(ways()).toEqual(["Larkspur < Larkspur", "Larkspur < Models"]);
  expect(opened).toEqual(["general", "models", "service north", "service lark", "service-key lark", "service lark", "models"]);
  tabs.select("connect");
  tabs.select("service", north);
  tabs.select("get-voice");
  expect(ways()).toEqual(["Get more voice models < Northwind", "Northwind < Connect a service", "Connect a service < Models"]);
  expect(item(side, "models").getAttribute("aria-current")).toBe("page");
});

test("Get more models goes back to the page it was opened from: Thinks, On this Mac or, from the search, Models", () => {
  const { main, side, keys } = page();
  const back = document.createElement("button");
  const show = mountTitle(document.createElement("h1"), back, (id) => tabs.select(id));
  const tabs = mountTabs(side, main, { keyTarget: keys as unknown as Window, onChange: show });
  const wayBack = (from: PageId): string[] => {
    tabs.select("models");
    tabs.select(from, from === "service" ? { id: "local", label: "On this Mac" } : undefined);
    tabs.select("get-models");
    const said = back.textContent ?? "";
    back.click();
    return [said, tabs.current()];
  };
  expect([wayBack("thinks"), wayBack("service"), wayBack("look")]).toEqual([["Thinks", "thinks"], ["On this Mac", "service"], ["Models", "models"]]);
});

test("a remembered page opens first; an id from before the pages were regrouped opens the page that holds its settings now", () => {
  const open = (saved: string) => {
    host?.remove();
    const p = page();
    return mountTabs(p.side, p.main, { storage: store({ "settings.tab": saved }), keyTarget: p.keys as unknown as Window }).current();
  };
  const lands = { memory: "memory", tasks: "permissions", usage: "spending", limits: "spending", model: "models", models: "models", appearance: "look", privacy: "memory", advanced: "general", about: "general", bogus: "general" };
  for (const [saved, id] of Object.entries(lands)) expect({ saved, id: open(saved) }).toEqual({ saved, id: id as PageId });
});

test("page ids are unique", () => {
  expect(new Set(PAGE_IDS).size).toBe(PAGE_IDS.length);
  expect(PAGE_IDS.length).toBe(TABS.length + 21);
});

test("settings.css shows one page at a time, for every page", () => {
  const css = readFileSync(new URL("./settings.css", import.meta.url), "utf8");
  for (const id of PAGE_IDS) expect(css).toContain(`main[data-tab="${id}"] [data-tab]:not([data-tab="${id}"])`);
  expect(css).toContain("main [hidden] { display: none !important; }");
});

test("each moved setting is drawn on the page the search leads to", async () => {
  const root = await draw();
  const moved = {
    "microphone-silence": "voice", "speak-first": "speaks-first", "quiet-hours": "speaks-first", "private-place": "speaks-first", "speak-first-now": "speaks-first",
    "speaks-first": "voice", languages: "voice", "listens-with": "voice", "speaks-with": "voice", "spoken-languages": "languages", "reply-language": "languages",
    "memory-model": "memory", prepare: "permissions", "connected-apps": "permissions",
    services: "models", connect: "models", "mac-models": "models", "service-list": "connect",
  };
  for (const [id, at] of Object.entries(moved)) {
    const drawn = new Set([...root.querySelectorAll<HTMLElement>(`[data-setting="${id}"]`)].map((n) => n.closest<HTMLElement>(".st-page")?.dataset["tab"]));
    expect([id, [...drawn], SETTINGS.find((x) => x.id === id)?.page]).toEqual([id, [at], at as PageId]);
  }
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
    "SPÉAK  fírst now": "speak-first-now", "model memory": "memory-model", "adv log": "activity-log", "Українська": "spoken-languages", "listens with": "listens-with",
    "Model per role": "answers-now", "credits": "licences", "advanced": "activity-log", "Who answers you": "activity-log", "Memory uses": "memory-model", "Add a language": "spoken-languages", "Connect a service": "connect",
  };
  for (const [typed, id] of Object.entries(leads)) expect({ typed, ids: ids(typed) }).toEqual({ typed, ids: expect.arrayContaining([id]) as unknown as string[] });
  const oldPages = {
    tasks: ["task-mode", "task-folders", "prepare", "speak-first", "quiet-hours", "private-place", "speak-first-now"],
    usage: ["usage-period", "usage-activity", "usage-models"],
    "all time": ["usage-period"],
    limits: ["limits", "limit-total", "limit-task", "limit-conversation", "limit-memory", "limit-reached", "microphone-silence"],
    voice: ["voice-on", "speaks-with", "microphone-silence", "speak-first"],
    models: ["my-models", "memory-model"],
    permissions: ["task-mode", "task-folders", "connected-apps", "prepare", "connector-tools"],
    spending: ["usage-activity", "limits", "limit-total"],
  };
  for (const [typed, found] of Object.entries(oldPages)) expect({ typed, ids: ids(typed) }).toEqual({ typed, ids: expect.arrayContaining(found) as unknown as string[] });
  expect(ids("version")).toEqual(["version"]);
  expect(ids("wake")).toEqual([]);
  expect(ids(" - ")).toEqual([]);
});

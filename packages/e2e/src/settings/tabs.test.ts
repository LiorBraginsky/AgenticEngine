import { afterAll, afterEach, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { SETTINGS } from "../../../../apps/overlay/src/settings/index-of-settings.js";
import { PAGE_IDS, tabOf, TABS, whereIs, type PageId } from "../../../../apps/overlay/src/settings/page-list.js";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "../harness.js";
import { openInner, startFull } from "./full-settings.js";

const T = 60_000;
let engine: Engine | undefined;

afterEach(async () => {
  const e = engine;
  engine = undefined;
  if (e) {
    const errors = [...e.pageErrors.values()].flat();
    await e.stop();
    expect(errors).toStrictEqual([]);
  }
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

async function openSettings(e: Engine): Promise<Page> {
  const s = await e.open("settings", "settings.html");
  await s.getByText("Engine connected").waitFor();
  return s;
}

async function show(s: Page, id: PageId): Promise<void> {
  await s.locator(`#settings-sidebar .ds-side-item[data-id="${tabOf(id)}"]`).click();
  if (id !== tabOf(id)) await openInner(s, id);
}

async function ownServer(s: Page): Promise<void> {
  await show(s, "connect");
  await s.locator('[data-item="custom"]:visible').click();
  await s.locator('input[name="custom-tools"]').waitFor();
}

const SHOWN = `(() => {
  const main = document.getElementById("settings-main");
  const parts = [...main.querySelectorAll("[data-tab]")];
  for (const p of parts) p.hidden = false;
  const shown = parts.filter((p) => getComputedStyle(p).display !== "none");
  return { tab: main.dataset.tab, own: shown.filter((p) => p.dataset.tab === main.dataset.tab).length, foreign: shown.filter((p) => p.dataset.tab !== main.dataset.tab).map((p) => p.id || p.dataset.section || p.className) };
})()`;

test("every Settings page shows its own sections and none of another page", async () => {
  const e = (engine = await startFull());
  const s = await openSettings(e);
  for (const id of PAGE_IDS) {
    await show(s, id);
    const { tab, own, foreign } = (await s.evaluate(SHOWN)) as { tab: string; own: number; foreign: string[] };
    expect({ tab, foreign, empty: own === 0 }).toEqual({ tab: id, foreign: [], empty: false });
  }
  const used = (await s.evaluate(`[...document.querySelectorAll("#settings-main [data-tab]")].map((p) => p.dataset.tab)`)) as string[];
  expect(used.filter((t) => !(PAGE_IDS as readonly string[]).includes(t))).toEqual([]);
}, T);

const NAMELESS = `(() => {
  const words = (n) => (n?.textContent ?? "").trim();
  const byId = (n) => (n.getAttribute("aria-labelledby") ?? "").split(/\\s+/).filter(Boolean).map((id) => words(document.getElementById(id))).join(" ");
  const nameOf = (n) => byId(n) || n.getAttribute("aria-label") || [...(n.labels ?? [])].map(words).join(" ") || (n.matches("input, select, textarea") ? "" : words(n));
  const all = [...document.querySelectorAll("#settings-main :is(input, select, textarea, button, [role=radiogroup])")].filter((n) => n.checkVisibility());
  return { seen: all.map((n) => n.getAttribute("name") ?? n.tagName), nameless: all.filter((n) => nameOf(n).trim() === "").map((n) => n.outerHTML.slice(0, 160)) };
})()`;

test("every control on every Settings page has a name tied to it", async () => {
  const e = (engine = await Engine.start({ savedAnthropicKey: true, settings: {
    version: 1, agent: "llm", models: { brain: null, fast: null, memory: null },
    endpoints: { studio: { baseUrl: "http://127.0.0.1:9/v1", profile: "generic", tools: true } },
    voice: { mode: "manual", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } },
  } }));
  const cors = { "access-control-allow-origin": "*" };
  await e.context.route((u) => u.pathname === "/connectors", (r) => (r.request().method() === "GET" ? r.fulfill({ headers: cors, json: { connectors: [
    { id: "notes", name: "Notes", enabled: true, source: "manual", status: "ready", transport: { type: "http", url: "https://notes.example/mcp" }, tools: [{ name: "find", title: "Find", policy: "ask", read_only: false, has_app: false }], default_tools: [] },
  ] } }) : r.fallback()));
  await e.context.route((u) => u.pathname === "/settings/rules", (r) => (r.request().method() === "GET" ? r.fulfill({ headers: cors, json: { text: "Be short", unused: 0, notices: [] } }) : r.fallback()));
  await e.context.route((u) => u.pathname === "/settings", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch({ url: `http://127.0.0.1:${e.port}/settings` });
    return route.fulfill({ response, json: { ...(await response.json() as object), keyEntry: true } });
  });
  const s = await openSettings(e);
  const seen = new Set<string>();
  const check = async (where: string): Promise<void> => {
    const found = (await s.evaluate(NAMELESS)) as { seen: string[]; nameless: string[] };
    for (const name of found.seen) seen.add(name);
    expect({ where, nameless: found.nameless }).toEqual({ where, nameless: [] });
  };
  for (const id of PAGE_IDS) {
    await show(s, id);
    await check(id);
  }
  await ownServer(s);
  await check("your own server");
  await show(s, "models");
  await s.locator('[data-service="studio"]:visible').click();
  await s.locator('[name="endpoint-name-studio"]').waitFor();
  await check("a server added by hand");
  for (const name of ["voice-enabled", "speakFirst", "private-place", "quiet-start", "theme", "tasks-mode", "setup-key", "change-key", "custom-tools", "custom-key", "endpoint-name-studio", "menu speak uk"]) expect(seen).toContain(name);
}, T);

const STRAY = `(() => {
  const main = document.getElementById("settings-main");
  const controls = [...main.querySelectorAll("input, select, textarea, button, [role=slider], [contenteditable]")];
  const elsewhere = (n) => n.closest("#settings-back, [data-toast], .st-found") !== null;
  const own = controls.filter((n) => !elsewhere(n));
  return { count: own.length, ids: [...new Set(own.map((n) => n.closest("[data-setting]")?.dataset.setting ?? "NOT IN index-of-settings.ts: " + n.outerHTML.slice(0, 200)))] };
})()`;
const ON_PAGE = `[...new Set([...document.querySelectorAll("#settings-main [data-setting]")].filter((n) => n.checkVisibility() && n.getBoundingClientRect().height > 0).map((n) => n.dataset.setting))]`;

async function loaded(s: Page): Promise<void> {
  for (const at of ["[data-model]", '[name="connector notes"]', "#task-mode-root .tasks-choice", ".us-legend li", "#who-root .al-rows, #who-root .hint", "[data-item]", "[data-silenced]"]) await s.locator(at).first().waitFor({ state: "attached" });
}

const MEMORY = { now: "[data-line-id]", history: ".feed-row", facts: ".fact-row", rules: "textarea" } as const;
async function memoryLoaded(s: Page): Promise<void> {
  for (const id of ["now", "history", "facts", "rules"] as const) {
    await show(s, id);
    await s.locator(`#${id}-root ${MEMORY[id]}`).first().waitFor();
  }
}

const INNER_HOLDS: Partial<Record<PageId, string[]>> = {
  service: ["services"], "service-key": ["services"], "service-data": ["services"],
  connector: ["connectors"], "add-connector": ["add-connector"], "new-connector": ["add-connector"], "own-connector": ["add-connector"],
};

test("every control in Settings belongs to a setting the search knows, and every such setting is on its page", async () => {
  const e = (engine = await startFull());
  const s = await openSettings(e);
  await show(s, "spending");
  await loaded(s);
  await memoryLoaded(s);
  const known: string[] = SETTINGS.map((x) => x.id);
  const stray = async (): Promise<string[]> => {
    const { count, ids } = (await s.evaluate(STRAY)) as { count: number; ids: string[] };
    expect(count).toBeGreaterThan(60);
    return ids.filter((id) => !known.includes(id));
  };
  expect(await stray()).toEqual([]);
  for (const page of PAGE_IDS) {
    await show(s, page);
    const seen = (await s.evaluate(ON_PAGE)) as string[];
    const own = INNER_HOLDS[page] ?? SETTINGS.filter((x) => x.page === page).map((x) => x.id);
    expect({ page, ids: seen.toSorted() }).toEqual({ page, ids: own.toSorted() });
    expect(await stray()).toEqual([]);
  }
  await ownServer(s);
  expect(await stray()).toEqual([]);
  await show(s, "models");
  await s.locator('[data-service="Local"]').click();
  await s.locator("#installed-models-root .em-others > *").first().waitFor({ state: "attached" });
  expect(await stray()).toEqual([]);
  await show(s, "models");
  await show(s, "get-models");
  await s.locator(".mm-add .ml-row").first().waitFor();
  expect(await stray()).toEqual([]);
}, T);

const FOUND = `(() => {
  const row = document.querySelector("[data-found]");
  const box = row?.getBoundingClientRect();
  const main = document.getElementById("settings-main").getBoundingClientRect();
  const focus = document.activeElement;
  return { page: document.getElementById("settings-main").dataset.tab, id: row?.dataset.setting, seen: box !== undefined && box.height > 0 && box.top < main.bottom && box.bottom > main.top, inside: row !== null && (row.contains(focus) || focus.id === "settings-title") };
})()`;

test("search finds every setting by its name and leads to it", async () => {
  const e = (engine = await startFull());
  const s = await openSettings(e);
  await show(s, "spending");
  await loaded(s);
  const search = s.getByPlaceholder("Find a setting");
  await s.evaluate(`new MutationObserver(() => { const now = ${FOUND}; if (now.id !== undefined) globalThis.lastFound = now; }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-found"] })`);
  for (const { id, name, page } of SETTINGS) {
    await search.fill(name.toUpperCase());
    const result = s.locator(`[data-find="${id}"]`);
    expect({ id, text: await result.innerText() }).toEqual({ id, text: `${name}\n${whereIs(page)}` });
    await result.click();
    const at = await waitFor(`the row of ${id}`, async () => {
      const found = (await s.evaluate("globalThis.lastFound")) as { page: string; id: string; seen: boolean; inside: boolean } | undefined;
      return found?.id === id && found.seen ? found : undefined;
    });
    expect(at).toEqual({ page, id, seen: true, inside: true });
    expect(await search.inputValue()).toBe("");
  }
}, 2 * T);

test("search by keyboard: Command F, arrows and Enter pick, Escape goes back, and nothing found says so", async () => {
  const e = (engine = await startFull());
  const s = await openSettings(e);
  await s.setViewportSize({ width: 720, height: 520 });
  await show(s, "voice");
  await s.locator(".v-orb .has-gl").waitFor();
  await show(s, "look");
  const search = s.getByPlaceholder("Find a setting");
  const status = s.locator(".st-find-said");
  const options = s.getByRole("option");
  const picked = async (): Promise<string[]> => s.locator('[role="option"][aria-selected="true"]').allInnerTexts();
  const last = s.locator('[data-setting="inner-panel"] input:checked');
  await last.focus();
  const top = await s.locator("#settings-main").evaluate((n) => n.scrollTop);
  expect(top).toBeGreaterThan(0);

  await s.keyboard.press("Meta+f");
  await s.keyboard.type("VÓIce");
  expect(await last.isVisible()).toBe(false);
  await s.getByRole("heading", { name: "Results" }).waitFor();
  const all = await options.count();
  expect(all).toBeGreaterThan(3);
  expect(await status.textContent()).toBe(`${all} results`);
  const first = await picked();
  await s.keyboard.press("ArrowDown");
  expect(await picked()).not.toEqual(first);
  await s.keyboard.press("ArrowUp");
  expect(await picked()).toEqual(first);
  await s.keyboard.press("Escape");
  expect(await search.inputValue()).toBe("");
  expect(await last.evaluate((n) => n === n.ownerDocument.activeElement)).toBe(true);
  expect(await s.locator("#settings-main").evaluate((n) => n.scrollTop)).toBe(top);

  await s.keyboard.press("Control+f");
  await s.keyboard.type("microphone conv");
  expect(await options.allInnerTexts()).toEqual(["Voice conversation\nVoice and language"]);
  await s.keyboard.press("Enter");
  const box = s.locator('input[name="voice-enabled"]');
  await waitFor("the switch focused", async () => (await box.evaluate((n) => n === n.ownerDocument.activeElement)) || undefined);
  expect([await box.isChecked(), await s.locator('[data-setting="voice-on"]').getAttribute("data-found")]).toEqual([true, ""]);
  await s.locator("[data-found]").waitFor({ state: "detached" });

  await s.keyboard.press("Control+f");
  await s.keyboard.type("teapot");
  expect(await s.locator(".st-found").innerText()).toContain("No setting called “teapot”.");
  expect(await status.textContent()).toBe("No setting called “teapot”.");
  await s.locator('.ds-side-item[data-id="voice"]').click();
  expect([await search.inputValue(), await s.locator(".st-found").isVisible(), await s.locator("#settings-title").innerText()]).toEqual(["", false, "Voice and language"]);
  await search.fill("teapot");
  await s.keyboard.press("Control+5");
  expect([await search.inputValue(), await s.getByRole("heading", { level: 1 }).innerText()]).toEqual(["", "Permissions"]);
}, T);

test("a setting that is not on the page now still leads to its page", async () => {
  const e = (engine = await Engine.start());
  await e.context.route((u) => u.pathname === "/tasks", (route) => route.fulfill({ status: 404, json: { error: "not_found" } }));
  const s = await openSettings(e);
  await s.getByPlaceholder("Find a setting").fill("how tasks work");
  await s.keyboard.press("Enter");
  expect(await s.getByRole("heading", { level: 1 }).innerText()).toBe("Permissions");
  expect(await s.locator("#settings-title").evaluate((n) => n === n.ownerDocument.activeElement)).toBe(true);
}, T);

test("a setting that is still loading is shown and focused as soon as it is there", async () => {
  const e = (engine = await Engine.start());
  const ready = Promise.withResolvers<void>();
  await e.context.route((u) => u.pathname === "/tasks", async (route) => {
    await ready.promise;
    await route.fallback();
  });
  const s = await openSettings(e);
  await s.getByPlaceholder("Find a setting").fill("how tasks work");
  await s.keyboard.press("Enter");
  expect(await s.locator("#settings-title").evaluate((n) => n === n.ownerDocument.activeElement)).toBe(true);
  ready.resolve();
  await waitFor("the row that came late", async () => (await s.locator('[data-setting="task-mode"]').first().evaluate((n) => n.dataset["found"] === "" && n.contains(n.ownerDocument.activeElement))) || undefined);
}, T);

test("without a token Settings says so and leaves it on the screen", async () => {
  const e = (engine = await Engine.start());
  e.handlers.set("read_auth_token", () => "");
  const s = await e.open("settings", "settings.html");
  const card = s.locator('[data-section="status"]');
  await card.waitFor();
  await s.getByText("Version").first().waitFor();
  expect(await card.innerText()).toContain("No auth token found");
  expect(e.callsOf("apply_hotkeys")).toHaveLength(0);
}, T);

test("Licences opens inside General and leads back; an old saved tab and a link from another window open the right page", async () => {
  const e = (engine = await Engine.start());
  const s = await openSettings(e);
  const at = async (): Promise<string[]> => [await s.locator("#settings-title").innerText(), await s.locator('.ds-side-item[aria-current="page"]').innerText()];
  await show(s, "licences");
  expect(await at()).toEqual(["Licences", "General"]);
  await s.locator("#settings-back").click();
  expect(await at()).toEqual(["General", "General"]);
  await waitFor("the row it came from focused", async () => (await s.locator('[data-setting="licences"] button').evaluate((n) => n === n.ownerDocument.activeElement)) || undefined);
  await s.evaluate(`window.__TAURI_INTERNALS__.invoke("plugin:event|emit_to", { target: { kind: "AnyLabel", label: "settings" }, event: "settings://focus", payload: { section: "quick-setup" } })`);
  await waitFor("Connect a service", async () => (await at()).join(" in ") === "Connect a service in Models" || undefined);
  await show(s, "look");
  await s.evaluate(`window.__TAURI_INTERNALS__.invoke("plugin:event|emit_to", { target: { kind: "AnyLabel", label: "settings" }, event: "settings://focus", payload: { section: "my-models" } })`);
  await waitFor("the page Thinks", async () => (await at()).join(" in ") === "Thinks in Models" || undefined);
  for (const [old, now] of [["appearance", "Look"], ["model", "Models"], ["privacy", "Memory"], ["advanced", "General"], ["about", "General"], ["tasks", "Permissions"], ["usage", "Spending"], ["limits", "Spending"]] as const) {
    await s.evaluate(`localStorage.setItem("settings.tab", ${JSON.stringify(old)})`);
    await s.reload();
    await s.getByText("Engine connected").waitFor();
    expect({ old, at: await at() }).toEqual({ old, at: [now, now] });
  }
  for (const [i, { label }] of TABS.entries()) {
    await s.keyboard.press(`Meta+${i + 1}`);
    expect(await at()).toEqual([label, label]);
  }
}, T);

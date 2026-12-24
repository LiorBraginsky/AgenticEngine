import { afterAll, afterEach, expect, test } from "bun:test";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine } from "../harness.js";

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

const SHOWN = `(() => {
  const main = document.getElementById("settings-main");
  const parts = [...main.querySelectorAll("[data-tab]")];
  for (const p of parts) p.hidden = false;
  const shown = parts.filter((p) => getComputedStyle(p).display !== "none");
  return { tab: main.dataset.tab, own: shown.filter((p) => p.dataset.tab === main.dataset.tab).length, foreign: shown.filter((p) => p.dataset.tab !== main.dataset.tab).map((p) => p.id || p.dataset.section || p.className) };
})()`;

test("every Settings tab shows its own sections and none of another tab", async () => {
  const e = (engine = await Engine.start());
  const s = await e.open("settings", "settings.html");
  await s.getByText("Engine connected").waitFor();
  const buttons = s.locator("#settings-sidebar [data-id]");
  const seen = new Set<string>();
  for (let i = 0; i < (await buttons.count()); i++) {
    await buttons.nth(i).click();
    const { tab, own, foreign } = (await s.evaluate(SHOWN)) as { tab: string; own: number; foreign: string[] };
    seen.add(tab);
    expect({ tab, foreign }).toEqual({ tab, foreign: [] });
    expect({ tab, empty: own === 0 }).toEqual({ tab, empty: false });
  }
  const used = (await s.evaluate(`[...document.querySelectorAll("#settings-main [data-tab]")].map((p) => p.dataset.tab)`)) as string[];
  expect(used.filter((t) => !seen.has(t))).toEqual([]);
  expect(seen.size).toBeGreaterThan(5);
}, T);

const NAMELESS = `(() => {
  const words = (n) => (n?.textContent ?? "").trim();
  const byId = (n) => (n.getAttribute("aria-labelledby") ?? "").split(/\\s+/).filter(Boolean).map((id) => words(document.getElementById(id))).join(" ");
  const nameOf = (n) => byId(n) || n.getAttribute("aria-label") || [...(n.labels ?? [])].map(words).join(" ") || (n.matches("input, select, textarea") ? "" : words(n));
  const all = [...document.querySelectorAll("#settings-main :is(input, select, textarea, button, [role=radiogroup])")].filter((n) => n.checkVisibility());
  return { seen: all.map((n) => n.getAttribute("name") ?? n.tagName), nameless: all.filter((n) => nameOf(n).trim() === "").map((n) => n.outerHTML.slice(0, 160)) };
})()`;

test("every control on every Settings tab has a name tied to it", async () => {
  const e = (engine = await Engine.start({ savedAnthropicKey: true, settings: {
    version: 1, agent: "llm", models: { brain: null, fast: null, memory: null },
    endpoints: { studio: { baseUrl: "http://127.0.0.1:9/v1", profile: "generic", tools: true } },
    voice: { tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } },
  } }));
  const cors = { "access-control-allow-origin": "*" };
  await e.context.route((u) => u.pathname === "/connectors", (r) => (r.request().method() === "GET" ? r.fulfill({ headers: cors, json: { connectors: [
    { id: "notes", name: "Notes", enabled: true, source: "manual", status: "ready", transport: { type: "http", url: "https://notes.example/mcp" }, tools: [{ name: "find", title: "Find", policy: "ask", read_only: false, has_app: false }], default_tools: [] },
  ] } }) : r.fallback()));
  await e.context.route((u) => u.pathname === "/settings/rules", (r) => (r.request().method() === "GET" ? r.fulfill({ headers: cors, json: { rules: ["Be short"], unused: 0, notices: [] } }) : r.fallback()));
  const s = await e.open("settings", "settings.html");
  await s.getByText("Engine connected").waitFor();
  const buttons = s.locator("#settings-sidebar [data-id]");
  const seen = new Set<string>();
  const check = async (where: string): Promise<void> => {
    const found = (await s.evaluate(NAMELESS)) as { seen: string[]; nameless: string[] };
    for (const name of found.seen) seen.add(name);
    expect({ where, nameless: found.nameless }).toEqual({ where, nameless: [] });
  };
  for (let i = 0; i < (await buttons.count()); i++) {
    await buttons.nth(i).click();
    const tab = (await buttons.nth(i).getAttribute("data-id")) ?? "";
    if (tab === "connectors") await s.locator(".cx-enable").waitFor();
    await check(tab);
    if (tab !== "model") continue;
    await s.getByRole("button", { name: "Connect another service" }).click();
    await s.locator('[data-choice="custom"]').click();
    await s.locator('input[name="custom-tools"]').waitFor();
    await check("model, another server");
  }
  for (const name of ["voice-enabled", "speakFirst", "private-place", "quiet-start", "theme", "pill-position", "tasks-mode", "custom-tools", "custom-key", "endpoint-name-studio", "tts-uk"]) expect(seen).toContain(name);
}, T);

import { afterEach, expect, test } from "bun:test";
import type { SettingsApiDeps } from "./api.js";
import { sampleView } from "./fixtures.test-util.js";
import { mountInstalledModels, type InstalledModels } from "./installed-models.js";
import { createMacRow, type MacRow } from "./mac-row.js";
import type { EngineModelState, EngineModelsView } from "./types.js";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const entry = (id: string) => ({ id, name: `Model ${id}`, file: `${id}.gguf`, url: `https://example.test/${id}`, bytes: 4e9, sha256: "0".repeat(64), licence: "Apache-2.0", licenceUrl: "https://example.test/l", recommended: false, note: "Quick." });

function fakeEngine(models: EngineModelsView | null, local: Record<string, unknown>) {
  const posts: { path: string; body: unknown }[] = [];
  let current = models;
  const view = sampleView();
  view.catalog.localServers = [
    { name: "engine", label: "Engine", baseUrl: "http://127.0.0.1:47781/v1", profile: "generic", tools: true },
    { name: "ollama", label: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", profile: "ollama" },
    { name: "lmstudio", label: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", profile: "generic" },
  ];
  const fetchFn: SettingsApiDeps["fetchFn"] = async (url, init) => {
    const u = new URL(url);
    if (u.pathname === "/settings/engine-models") return current === null ? json(404, {}) : json(200, current);
    if (u.pathname === "/settings/engine-models/remove") {
      const body = JSON.parse(String(init?.body)) as { model: string };
      posts.push({ path: u.pathname, body });
      if (current !== null) current = { ...current, states: { ...current.states, [body.model]: { state: "missing", bytes: 0 } }, usedBytes: (current.usedBytes ?? 0) - 4e9 };
      return json(200, current);
    }
    if (u.pathname === "/settings/local-models") return json(200, local[u.searchParams.get("endpoint") ?? ""] ?? { reachable: false, reason: "unreachable" });
    return json(200, view);
  };
  return { posts, api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 } };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 40; i++) await Promise.resolve();
}

let mounted: InstalledModels | null = null;
let host: HTMLElement;
afterEach(() => {
  mounted?.destroy();
  mounted = null;
  host?.remove();
});

let mac: MacRow;
let row: HTMLElement;
const says = (): (string | null | undefined)[] => [row.querySelector(".hint")?.textContent, row.querySelector("button")?.textContent];
const shownModels = (): (string | undefined)[] => [...host.querySelectorAll<HTMLElement>(".em-row[data-model]")].map((r) => r.dataset["model"]);
const more = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('[data-action="download-another"]')!;

function mount(api: SettingsApiDeps) {
  mac = createMacRow();
  row = mac.draw(false);
  host = document.createElement("section");
  document.body.appendChild(host);
  mounted = mountInstalledModels(host, { api, schedule: () => () => {}, onUse: mac.use });
}

test("the model in use says so; another installed one can be removed; other apps' models are listed read only", async () => {
  const e = fakeEngine(
    { canDownload: true, inUse: ["a"], server: "engine", models: [entry("a"), entry("b")], states: { a: { state: "installed", bytes: 4e9 }, b: { state: "installed", bytes: 4e9 } } },
    { ollama: { reachable: true, models: ["gemma:4b"] } },
  );
  mount(e.api);
  await mounted!.refresh();
  await flush();
  mounted!.inUse(true);
  expect(host.hidden).toBe(false);
  expect(host.querySelector('[data-model="a"] .vm-ok')?.textContent).toBe("✓ In use");
  expect(host.querySelector('[data-model="a"] [data-action="engine-remove"]')).toBeNull();
  expect(host.querySelector('[data-server="ollama"]')?.textContent).toContain("gemma:4b");
  expect(host.querySelector('[data-server="ollama"] button')).toBeNull();
  host.querySelector<HTMLButtonElement>('[data-model="b"] [data-action="engine-remove"]')!.click();
  await flush();
  expect(e.posts).toEqual([{ path: "/settings/engine-models/remove", body: { model: "b" } }]);
  expect(shownModels()).toEqual(["a"]);
  more().click();
  expect(host.querySelector('[data-model="b"] [data-action="engine-download"]')?.textContent).toBe("Download");
  more().click();
  expect(shownModels()).toEqual(["a"]);
});

const oneModel = (state: EngineModelState, usedBytes?: number): EngineModelsView => ({
  canDownload: true, inUse: [], server: "engine", models: [entry("a"), entry("b")], states: { a: state, b: { state: "missing", bytes: 0 } }, ...(usedBytes !== undefined ? { usedBytes } : {}),
});
const INSTALLED: EngineModelState = { state: "installed", bytes: 4e9 };
const MISSING: EngineModelState = { state: "missing", bytes: 0 };

async function shown(models: EngineModelsView | null, local: Record<string, unknown> = {}): Promise<void> {
  mounted?.destroy();
  host?.remove();
  mount(fakeEngine(models, local).api);
  await mounted!.refresh();
  await flush();
}

test("while a cloud model thinks there is no block and no offer, whatever is on the disk", async () => {
  for (const [models, local] of [[null, {}], [oneModel(MISSING), {}], [oneModel(INSTALLED), {}], [oneModel(MISSING), { ollama: { reachable: true, models: ["gemma:4b"] } }]] as const) {
    await shown(models, local);
    expect(host.hidden).toBe(true);
    expect(shownModels()).toEqual(models === null || models.states["a"]?.state === "missing" ? [] : ["a"]);
  }
});

test("a local model that thinks brings the block with what is downloaded only, and switching to the cloud takes it away", async () => {
  await shown(oneModel(INSTALLED, 4_600_000_000));
  mounted!.inUse(true);
  expect([host.hidden, shownModels(), more().textContent]).toEqual([false, ["a"], "Download another"]);
  expect(host.querySelector(".card-body > .hint")?.textContent).toBe("They take 4.6 GB.");
  mounted!.inUse(false);
  expect(host.hidden).toBe(true);
});

test("Manage opens the block while the cloud thinks; leaving the page closes it", async () => {
  await shown(oneModel(INSTALLED));
  mounted!.open();
  more().click();
  expect([host.hidden, shownModels()]).toEqual([false, ["a", "b"]]);
  mounted!.close();
  expect([host.hidden, shownModels()]).toEqual([true, ["a"]]);
});

test("the row says what is on the disk and what its button does, and follows a Remove", async () => {
  await shown(oneModel(MISSING, 0));
  expect(says()).toEqual(["Free and private. Nothing downloaded by Engine", "Set up"]);
  expect(row.querySelector("button")?.dataset).toMatchObject({ manage: "setup", open: "local" });
  await shown(oneModel({ state: "downloading", bytes: 4e9, done: 1 }));
  expect(says()).toEqual(["Downloading a model", "Manage"]);
  await shown(oneModel({ state: "failed", bytes: 0, detail: "Stopped." }));
  expect(says()).toEqual(["A download did not finish", "Manage"]);
  await shown(oneModel(INSTALLED, 300_000_000));
  expect(says()).toEqual(["Downloaded models take 300 MB", "Manage"]);
  await shown(oneModel(INSTALLED, 4e9));
  expect(says()).toEqual(["Downloaded models take 4.0 GB", "Manage"]);
  expect(row.querySelector("button")?.dataset["manage"]).toBe("mac-models");
  mounted!.open();
  host.querySelector<HTMLButtonElement>('[data-action="engine-remove"]')!.click();
  await flush();
  expect(says()).toEqual(["Free and private. Nothing downloaded by Engine", "Set up"]);
  expect([host.hidden, more().textContent]).toEqual([false, "Download a model"]);
});

test("a local model whose app is closed: Manage opens a block that says where to look, never nothing", async () => {
  await shown(null);
  mounted!.open();
  expect([host.hidden, more().hidden]).toEqual([false, true]);
  expect(host.querySelector(".card-body > .hint")?.textContent).toBe("None found right now. If yours are in another app, open that app.");
});

test("a model of another app that is in My models needs no download", () => {
  row = createMacRow().draw(true);
  expect(says()).toEqual(["Free and private. No key needed", "Manage"]);
});

test("what an interrupted download left is called that, not a downloaded model", async () => {
  await shown(oneModel(MISSING, 1.2e9));
  expect(says()).toEqual(["An unfinished download takes 1.2 GB", "Manage"]);
  mounted!.open();
  expect(host.querySelector(".card-body > .hint")?.textContent).toBe("An unfinished download takes 1.2 GB. Download that model again to replace it.");
});

test("a recheck with no news leaves the block as it is, so nothing loses focus", async () => {
  await shown(oneModel(INSTALLED));
  mounted!.open();
  const remove = host.querySelector<HTMLButtonElement>('[data-action="engine-remove"]')!;
  remove.focus();
  mounted!.recheck();
  await flush();
  expect(document.activeElement).toBe(remove);
});

test("after a refused Remove the reason stays, and a recheck does not redraw the block under the person's hands", async () => {
  const e = fakeEngine(oneModel(INSTALLED), {});
  const { fetchFn } = e.api;
  mounted?.destroy();
  mount({ ...e.api, fetchFn: (url, init) => (url.endsWith("/remove") ? Promise.resolve(json(400, { detail: "In use." })) : fetchFn(url, init)) });
  await mounted!.refresh();
  await flush();
  mounted!.open();
  host.querySelector<HTMLButtonElement>('[data-action="engine-remove"]')!.click();
  await flush();
  const remove = host.querySelector<HTMLButtonElement>('[data-action="engine-remove"]')!;
  remove.focus();
  mounted!.recheck();
  await flush();
  expect([document.activeElement === remove, host.querySelector('[data-note="engine-models"]')?.textContent]).toEqual([true, "In use."]);
});

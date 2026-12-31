import { afterEach, expect, test } from "bun:test";
import type { SettingsApiDeps } from "./api.js";
import { sampleView } from "./fixtures.test-util.js";
import { mountInstalledModels, type InstalledModels } from "./installed-models.js";
import { macLine, macManages, NOTHING_HERE, type MacUse } from "./mac-row.js";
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

let use: MacUse;
const says = (listed = false): [string, string] => [macLine(use, listed), macManages(use, listed) ? "Manage" : "Set up"];
const shownModels = (): (string | undefined)[] => [...host.querySelectorAll<HTMLElement>(".em-row[data-model]")].map((r) => r.dataset["model"]);
const more = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('[data-action="download-another"]')!;

function mount(api: SettingsApiDeps) {
  use = NOTHING_HERE;
  host = document.createElement("section");
  document.body.appendChild(host);
  mounted = mountInstalledModels(host, { api, schedule: () => () => {}, onUse: (next) => { use = next; } });
}

test("the model in use says so; another installed one can be removed; other apps' models are listed read only", async () => {
  const e = fakeEngine(
    { canDownload: true, inUse: ["a"], server: "engine", models: [entry("a"), entry("b")], states: { a: { state: "installed", bytes: 4e9 }, b: { state: "installed", bytes: 4e9 } } },
    { ollama: { reachable: true, models: ["gemma:4b"] } },
  );
  mount(e.api);
  await mounted!.refresh();
  await flush();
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

test("what is not on the disk is not listed, whatever other apps have", async () => {
  for (const [models, local] of [[null, {}], [oneModel(MISSING), {}], [oneModel(INSTALLED), {}], [oneModel(MISSING), { ollama: { reachable: true, models: ["gemma:4b"] } }]] as const) {
    await shown(models, local);
    expect(shownModels()).toEqual(models === null || models.states["a"]?.state === "missing" ? [] : ["a"]);
  }
});

test("the block lists what is downloaded only, says how much room it takes and offers another", async () => {
  await shown(oneModel(INSTALLED, 4_600_000_000));
  expect([shownModels(), more().textContent]).toEqual([["a"], "Download another"]);
  expect(host.querySelector(".card-body > .hint")?.textContent).toBe("They take 4.6 GB.");
});

test("leaving the page puts the offer of other models away", async () => {
  await shown(oneModel(INSTALLED));
  more().click();
  expect(shownModels()).toEqual(["a", "b"]);
  mounted!.close();
  expect(shownModels()).toEqual(["a"]);
});

test("the row says what is on the disk and whether its page manages or sets up, and follows a Remove", async () => {
  await shown(oneModel(MISSING, 0));
  expect(says()).toEqual(["Free and private. Nothing downloaded by Engine", "Set up"]);
  await shown(oneModel({ state: "downloading", bytes: 4e9, done: 1 }));
  expect(says()).toEqual(["Downloading a model", "Manage"]);
  await shown(oneModel({ state: "failed", bytes: 0, detail: "Stopped." }));
  expect(says()).toEqual(["A download did not finish", "Manage"]);
  await shown(oneModel(INSTALLED, 300_000_000));
  expect(says()).toEqual(["Downloaded models take 300 MB", "Manage"]);
  await shown(oneModel(INSTALLED, 4e9));
  expect(says()).toEqual(["Downloaded models take 4.0 GB", "Manage"]);
  host.querySelector<HTMLButtonElement>('[data-action="engine-remove"]')!.click();
  await flush();
  expect(says()).toEqual(["Free and private. Nothing downloaded by Engine", "Set up"]);
  expect(more().textContent).toBe("Download a model");
});

test("a local model whose app is closed: the block says where to look, never nothing", async () => {
  await shown(null);
  expect(more().hidden).toBe(true);
  expect(host.querySelector(".card-body > .hint")?.textContent).toBe("None found right now. If yours are in another app, open that app.");
});

test("a model of another app that is in My models needs no download", () => {
  use = NOTHING_HERE;
  expect(says(true)).toEqual(["Free and private. No key needed", "Manage"]);
});

test("what an interrupted download left is called that, not a downloaded model", async () => {
  await shown(oneModel(MISSING, 1.2e9));
  expect(says()).toEqual(["An unfinished download takes 1.2 GB", "Manage"]);
  expect(host.querySelector(".card-body > .hint")?.textContent).toBe("An unfinished download takes 1.2 GB. Download that model again to replace it.");
});

test("a recheck with no news leaves the block as it is, so nothing loses focus", async () => {
  await shown(oneModel(INSTALLED));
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
  host.querySelector<HTMLButtonElement>('[data-action="engine-remove"]')!.click();
  await flush();
  const remove = host.querySelector<HTMLButtonElement>('[data-action="engine-remove"]')!;
  remove.focus();
  mounted!.recheck();
  await flush();
  expect([document.activeElement === remove, host.querySelector('[data-note="engine-models"]')?.textContent]).toEqual([true, "In use."]);
});

import { afterEach, expect, test } from "bun:test";
import type { SettingsApiDeps } from "./api.js";
import { mountDiskLine } from "./disk-line.js";
import { sampleView } from "./fixtures.test-util.js";
import { mountInstalledModels, type InstalledModels } from "./installed-models.js";
import type { EngineModelsView } from "./types.js";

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

let disk: HTMLElement;
let asked = 0;
const line = (): string | null => (disk.hidden ? null : (disk.querySelector("p")?.textContent ?? null));

function mount(api: SettingsApiDeps) {
  disk = document.createElement("section");
  host = document.createElement("section");
  document.body.appendChild(host);
  mounted = mountInstalledModels(host, { api, schedule: () => () => {}, onDisk: mountDiskLine(disk, () => asked++) });
}

test("the model in use says so; another installed one can be removed; other apps' models are listed read only", async () => {
  const e = fakeEngine(
    { canDownload: true, inUse: ["a"], server: "engine", models: [entry("a"), entry("b")], states: { a: { state: "installed", bytes: 4e9 }, b: { state: "installed", bytes: 4e9 } } },
    { ollama: { reachable: true, models: ["gemma:4b"] } },
  );
  mount(e.api);
  await mounted!.refresh();
  await flush();
  expect(host.hidden).toBe(false);
  expect(host.querySelector('[data-model="a"] .vm-ok')?.textContent).toBe("✓ In use");
  expect(host.querySelector('[data-model="a"] [data-action="engine-remove"]')).toBeNull();
  expect(host.querySelector('[data-server="ollama"]')?.textContent).toContain("gemma:4b");
  expect(host.querySelector('[data-server="ollama"] button')).toBeNull();
  host.querySelector<HTMLButtonElement>('[data-model="b"] [data-action="engine-remove"]')!.click();
  await flush();
  expect(e.posts).toEqual([{ path: "/settings/engine-models/remove", body: { model: "b" } }]);
  expect(host.querySelector('[data-model="b"] [data-action="engine-download"]')?.textContent).toBe("Download");
});

test("no card when the build has no model server and no other app has models", async () => {
  const e = fakeEngine(null, {});
  mount(e.api);
  await mounted!.refresh();
  await flush();
  expect(host.hidden).toBe(true);
});

const oneModel = (usedBytes?: number, canDownload = true): EngineModelsView => ({
  canDownload, inUse: [], server: "engine", models: [entry("a")], states: { a: { state: usedBytes === undefined || usedBytes === 0 ? "missing" : "installed", bytes: 4e9 } }, ...(usedBytes !== undefined ? { usedBytes } : {}),
});

async function shown(models: EngineModelsView | null, local: Record<string, unknown> = {}): Promise<void> {
  mounted?.destroy();
  mount(fakeEngine(models, local).api);
  await mounted!.refresh();
  await flush();
}

test("the disk line says what the daemon measured, leads to the list, and changes after a Remove", async () => {
  await shown(oneModel(9_041_000_000));
  expect(line()).toBe("Models take 9.0 GB on this Mac.");
  disk.querySelector("button")!.click();
  expect(asked).toBe(1);
  host.querySelector<HTMLButtonElement>('[data-action="engine-remove"]')!.click();
  await flush();
  expect(line()).toBe("Models take 5.0 GB on this Mac.");
});

test("the disk line with little, with nothing, with models of another app only, and with an older daemon", async () => {
  await shown(oneModel(300_000_000));
  expect(line()).toBe("Models take 300 MB on this Mac.");
  await shown(oneModel(0));
  expect(line()).toBe("No models on this Mac yet.");
  await shown(oneModel(0), { ollama: { reachable: true, models: ["gemma:4b"] } });
  expect(line()).toBe("Engine has no models of its own on this Mac yet.");
  await shown(oneModel(0, false));
  expect([line(), disk.querySelector("button")?.hidden]).toEqual(["No models on this Mac yet.", true]);
  await shown(oneModel());
  expect(line()).toBeNull();
});

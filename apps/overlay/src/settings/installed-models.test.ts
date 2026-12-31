import { afterEach, expect, test } from "bun:test";
import type { SettingsApiDeps } from "./api.js";
import { sampleView } from "./fixtures.test-util.js";
import { mountInstalledModels, stopsThinking, voiceHere, type InstalledModels, type MoreOf } from "./installed-models.js";
import { answer, asked } from "../ui/ask/ask.test-util.js";
import { VOICE_MODELS } from "@agentic/contracts";
import { macLine, NOTHING_HERE, type MacUse } from "./mac-row.js";
import type { EngineModelState, EngineModelsView, VoiceModelsView } from "./types.js";
import type { VoiceModelsStore } from "./voice/models-store.js";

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
  voices = null;
  removed.length = 0;
  failed = {};
  document.querySelector("dialog")?.remove();
});

let use: MacUse;
let went: MoreOf[] = [];
let voices: VoiceModelsView | null = null;
const removed: string[] = [];
let failed: Record<string, string> = {};
const says = (listed = false): string => macLine(use, listed);
const lead = (): string | null | undefined => host.querySelector('[data-note="disk"]')?.textContent;
const note = (): string => host.querySelector<HTMLElement>('[data-note="thinking"]:not([hidden])')?.textContent ?? "";
const shownModels = (): (string | undefined)[] => [...host.querySelectorAll<HTMLElement>(".em-row[data-model]")].map((r) => r.dataset["model"]);
const more = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('[data-action="more-think"]')!;
const press = (label: string): void => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label") === label)!.click();

function store(): VoiceModelsStore {
  const nothing = (): Promise<void> => Promise.resolve();
  return { view: () => voices, note: () => "", asked: () => new Set(), refresh: nothing, download: nothing, stop: nothing, failed: (id) => failed[id] ?? "", remove: (ids) => { removed.push(...ids); return nothing(); }, destroy: () => undefined };
}

function mount(api: SettingsApiDeps) {
  use = NOTHING_HERE;
  host = document.createElement("section");
  document.body.appendChild(host);
  went = [];
  const view = sampleView();
  view.catalog.voiceModels = [...VOICE_MODELS];
  view.settings.voice = { ...view.settings.voice, mode: "manual", stt: "engine-parakeet", tts: { default: "macos-say", languages: { en: "kokoro-en" } } };
  view.settings.myModels = [{ ref: "openai-compat:b@engine", name: "My B" }];
  mounted = mountInstalledModels(host, {
    api, schedule: () => () => {}, onUse: (next) => { use = next; }, onMore: (kind) => went.push(kind), stops: (m) => stopsThinking(view, m),
    voice: () => voiceHere({ models: store(), island: (_read, draw) => draw(), stops: () => "", isInUse: () => false }, view),
  });
}

test("the model in use says so and can't be deleted; another one is deleted only after a yes that names what stops; other apps' models are read only", async () => {
  const e = fakeEngine(
    { canDownload: true, inUse: ["a"], server: "engine", models: [entry("a"), entry("b")], states: { a: { state: "installed", bytes: 4e9 }, b: { state: "installed", bytes: 4e9 } } },
    { ollama: { reachable: true, models: ["gemma:4b"] } },
  );
  mount(e.api);
  await mounted!.refresh();
  await flush();
  expect(host.querySelector('[data-model="a"]')?.textContent).toContain("In use. Choose another model before you delete it");
  expect(host.querySelector('[data-model="a"] [data-action="engine-remove"]')).toBeNull();
  expect(host.querySelector('[data-server="ollama"]')?.textContent).toContain("gemma:4b");
  expect(host.querySelector('[data-server="ollama"] button')).toBeNull();
  press("Delete Model b");
  expect([asked(), e.posts]).toEqual(["My B stays in your list, but it can't answer you until you download it again. This frees 4.0 GB.", []]);
  answer("Cancel");
  await flush();
  expect([shownModels(), e.posts]).toEqual([["a", "b"], []]);
  press("Delete Model b");
  answer("Delete");
  await flush();
  expect(e.posts).toEqual([{ path: "/settings/engine-models/remove", body: { model: "b" } }]);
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

test("the page lists what is downloaded only, says how much room it takes, and Get more leads to another page: nothing unfolds here", async () => {
  await shown(oneModel(INSTALLED, 4_600_000_000));
  expect([shownModels(), more().textContent, lead()]).toEqual([["a"], "Get more", "Free and private. These models take 4.6 GB."]);
  more().click();
  expect([went, shownModels()]).toEqual([["think"], ["a"]]);
});

const ear = "engine-parakeet";
const heard = (states: VoiceModelsView["states"], usedBytes: number): VoiceModelsView => ({ canDownload: true, inUse: [], models: [...VOICE_MODELS], helpers: [], states: { "macos-say": { state: "builtin" }, ...states }, usedBytes });

test("thinking and voice downloads stand in their own parts and add up to one total, here and on the row", async () => {
  voices = heard({ [ear]: { state: "installed", bytes: 1.3e9 }, "kokoro-en": { state: "installed", bytes: 345e6 }, pokka: { state: "installed", bytes: 497e6 } }, 2.4e9);
  await shown(oneModel(INSTALLED, 4.6e9));
  const part = (kind: MoreOf): (string | undefined)[] => [...host.querySelectorAll<HTMLElement>(`[data-kind="${kind}"] .em-row`)].map((r) => r.dataset["model"]);
  expect([part("think"), part("stt"), part("tts")]).toEqual([["a"], [ear], ["kokoro-en", "pokka"]]);
  expect([lead(), says()]).toEqual(["Free and private. These models take 7.0 GB.", "Downloaded models take 7.0 GB"]);
  const line = (id: string): string | null | undefined => host.querySelector(`[data-model="${id}"] .hint`)?.textContent;
  expect([line(ear)?.startsWith("In use. "), line("kokoro-en"), line("pokka")?.startsWith("In use")]).toEqual([true, "In use. Choose another model before you delete it. English", false]);
  for (const kind of ["stt", "tts"]) host.querySelector<HTMLButtonElement>(`[data-action="more-${kind}"]`)!.click();
  expect(went).toEqual(["stt", "tts"]);
});

const labelOf = (id: string): string => VOICE_MODELS.find((m) => m.id === id)!.label;
const row = (id: string): HTMLElement => host.querySelector<HTMLElement>(`[data-model="${id}"]`)!;

test("a voice download in use has no Delete and says why; one that nothing uses is deleted after a yes", async () => {
  voices = heard({ [ear]: { state: "installed", bytes: 1.3e9 }, pokka: { state: "installed", bytes: 497e6 } }, 1.8e9);
  await shown(oneModel(MISSING, 0));
  expect(row(ear).textContent).toStartWith(`${labelOf(ear)}In use. Choose another model before you delete it. `);
  expect(row(ear).querySelector("button")).toBeNull();
  press(`Delete ${labelOf("pokka")}`);
  expect([asked(), removed]).toEqual(["Nothing you chose uses it. This frees 497 MB.", []]);
  answer("Delete");
  expect(removed).toEqual(["pokka"]);
});

test("a voice delete that Engine refused says why on the row", async () => {
  voices = heard({ pokka: { state: "installed", bytes: 497e6 } }, 497e6);
  await shown(oneModel(MISSING, 0));
  expect(row("pokka").querySelector(".error")).toBeNull();
  failed = { pokka: "this model is downloading" };
  mounted!.redraw();
  expect(row("pokka").querySelector('.error[role="alert"]')?.textContent).toBe("this model is downloading");
});

test("the row says what is on the disk and follows a Delete", async () => {
  await shown(oneModel(MISSING, 0));
  expect(says()).toBe("Free and private. Nothing downloaded by Engine");
  await shown(oneModel({ state: "downloading", bytes: 4e9, done: 1 }));
  expect(says()).toBe("Downloading a model");
  await shown(oneModel({ state: "failed", bytes: 0, detail: "Stopped." }));
  expect(says()).toBe("A download did not finish");
  await shown(oneModel(INSTALLED, 300_000_000));
  expect(says()).toBe("Downloaded models take 300 MB");
  await shown(oneModel(INSTALLED, 4e9));
  expect(says()).toBe("Downloaded models take 4.0 GB");
  press("Delete Model a");
  answer("Delete");
  await flush();
  expect(says()).toBe("Free and private. Nothing downloaded by Engine");
});

test("a local model whose app is closed: the block says where to look, never nothing", async () => {
  await shown(null);
  expect(more().hidden).toBe(true);
  expect(note()).toBe("Nothing here yet. If yours are in another app, open that app.");
});

test("a model of another app that is in My models needs no download", () => {
  use = NOTHING_HERE;
  expect(says(true)).toBe("Free and private. No key needed");
});

test("what an interrupted download left is called that, not a downloaded model", async () => {
  await shown(oneModel(MISSING, 1.2e9));
  expect(says()).toBe("An unfinished download takes 1.2 GB");
  expect(lead()).toBe("Free and private.");
  expect(note()).toBe("An unfinished download takes 1.2 GB. Download that model again to replace it.");
});

test("a recheck with no news leaves the block as it is, so nothing loses focus", async () => {
  await shown(oneModel(INSTALLED));
  const remove = host.querySelector<HTMLButtonElement>('[data-action="engine-remove"]')!;
  remove.focus();
  mounted!.recheck();
  await flush();
  expect(document.activeElement).toBe(remove);
});

test("after a refused Delete the reason stays, and a recheck does not redraw the block under the person's hands", async () => {
  const e = fakeEngine(oneModel(INSTALLED), {});
  const { fetchFn } = e.api;
  mounted?.destroy();
  mount({ ...e.api, fetchFn: (url, init) => (url.endsWith("/remove") ? Promise.resolve(json(400, { detail: "In use." })) : fetchFn(url, init)) });
  await mounted!.refresh();
  await flush();
  press("Delete Model a");
  answer("Delete");
  await flush();
  const remove = host.querySelector<HTMLButtonElement>('[data-action="engine-remove"]')!;
  remove.focus();
  mounted!.recheck();
  await flush();
  expect([document.activeElement === remove, host.querySelector('[data-note="engine-models"]')?.textContent]).toEqual([true, "In use."]);
});

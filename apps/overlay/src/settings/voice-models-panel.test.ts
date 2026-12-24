import { afterEach, expect, test } from "bun:test";
import { loadVoiceModels, requestVoiceDownload, type SettingsApiDeps } from "./api.js";
import { sampleView } from "./fixtures.test-util.js";
import type { ModelState, VoiceModelsView } from "./types.js";
import { mountVoiceModelsPanel, type VoiceModelsPanel } from "./voice-models-panel.js";

function viewWith(states: Record<string, ModelState>, canDownload = true): VoiceModelsView {
  return {
    canDownload,
    inUse: ["parakeet-tdt-0.6b-v3-uk", "holos-uk", "kokoro-en", "qwen3-tts-ru"],
    models: sampleView().catalog.voiceModels.map((m) => (m.id === "macos-say" ? m : { ...m, source: { repo: `org/${m.id}` } })),
    helpers: [{ id: "silero-vad", label: "Silero VAD", sizeMb: 0, license: "MIT" }],
    states: {
      "parakeet-tdt-0.6b-v3-uk": { state: "installed", bytes: 640_000_000 },
      "whisper-large-v3-turbo": { state: "missing", bytes: 0 },
      "holos-uk": { state: "installed", bytes: 1 },
      "kokoro-en": { state: "missing", bytes: 0 },
      "qwen3-tts-ru": { state: "missing", bytes: 0 },
      "macos-say": { state: "builtin" },
      "silero-vad": { state: "installed", bytes: 1 },
      ...states,
    },
  };
}

interface Req { method: string; path: string; body: unknown; auth: string | null }

function fakeDaemon(script: { get: () => Response; post?: (body: unknown) => Response }) {
  const reqs: Req[] = [];
  const fetchFn: SettingsApiDeps["fetchFn"] = async (url, init) => {
    const path = new URL(url).pathname;
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    reqs.push({ method, path, body, auth: (init?.headers as Record<string, string>)["Authorization"] ?? null });
    if (method === "POST" && script.post) return script.post(body);
    return script.get();
  };
  return { reqs, api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 } };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function manualTimers() {
  const pending: (() => void)[] = [];
  return {
    pending,
    setTimer: (fn: () => void) => {
      pending.push(fn);
      return pending.length;
    },
    clearTimer: () => {
      pending.length = 0;
    },
    async fire() {
      const fn = pending.shift();
      if (!fn) throw new Error("no timer pending");
      fn();
      await flush();
    },
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

let panel: VoiceModelsPanel | null = null;
let host: HTMLElement;
afterEach(() => {
  panel?.destroy();
  panel = null;
  host?.remove();
});

function mount(api: SettingsApiDeps, timers = manualTimers()) {
  host = document.createElement("section");
  document.body.appendChild(host);
  panel = mountVoiceModelsPanel(host, { api, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  return timers;
}

const row = (id: string) => host.querySelector<HTMLElement>(`[data-model="${id}"]`);
const stateOf = (id: string) => row(id)?.querySelector<HTMLElement>(".vm-state")?.dataset["state"];

test("lists models by group with state, In use badge and a Download button for missing ones", async () => {
  const d = fakeDaemon({ get: () => json(200, viewWith({})) });
  mount(d.api);
  await panel!.refresh();
  const groups = [...host.querySelectorAll("h3")].map((x) => x.textContent);
  expect(groups).toEqual(["Used now", "Speech recognition", "Voices"]);
  const used = host.querySelector(".vm-used");
  expect([...used!.querySelectorAll("[data-model]")].map((e) => (e as HTMLElement).dataset["model"])).toEqual([
    "parakeet-tdt-0.6b-v3-uk", "holos-uk", "kokoro-en", "qwen3-tts-ru", "silero-vad",
  ]);
  const other = host.querySelector<HTMLDetailsElement>("details.vm-other");
  expect(other?.open).toBe(false);
  expect(other?.querySelector("summary")?.textContent).toBe("Other models (3) · none on this Mac");
  expect(other?.querySelector('[data-model="parakeet-tdt-0.6b-v3-uk"]')).toBeNull();
  expect(stateOf("parakeet-tdt-0.6b-v3-uk")).toBe("installed");
  expect(row("parakeet-tdt-0.6b-v3-uk")?.querySelector(".badge")?.textContent).toBe("In use");
  expect(stateOf("macos-say")).toBe("builtin");
  const b = host.querySelector<HTMLButtonElement>('[data-download="whisper-large-v3-turbo"]');
  expect(b?.textContent).toBe("Download");
  expect(b?.disabled).toBe(false);
  expect(d.reqs[0]).toStrictEqual({ method: "GET", path: "/settings/voice-models", body: undefined, auth: "Bearer TOK" });
});

test("Download posts the id, shows progress, polls while busy, stops polling when done", async () => {
  let current = viewWith({});
  const d = fakeDaemon({
    get: () => json(200, current),
    post: () => {
      current = viewWith({ "whisper-large-v3-turbo": { state: "downloading", bytes: 400_000_000 } });
      return json(202, current);
    },
  });
  const timers = mount(d.api);
  await panel!.refresh();
  expect(timers.pending.length).toBe(0);
  host.querySelector<HTMLButtonElement>('[data-download="whisper-large-v3-turbo"]')!.click();
  await flush();
  expect(d.reqs.at(-1)).toMatchObject({ method: "POST", path: "/settings/voice-models/download", body: { model: "whisper-large-v3-turbo" } });
  expect(stateOf("whisper-large-v3-turbo")).toBe("downloading");
  const bar = row("whisper-large-v3-turbo")!.querySelector("progress")!;
  expect(bar.value).toBe(400_000_000);
  expect(row("whisper-large-v3-turbo")!.textContent).toContain("400 MB of 1600 MB");
  expect(timers.pending.length).toBe(1);

  current = viewWith({ "whisper-large-v3-turbo": { state: "installed", bytes: 1_600_000_000 } });
  await timers.fire();
  expect(stateOf("whisper-large-v3-turbo")).toBe("installed");
  expect(timers.pending.length).toBe(0);
});

test("a failed download shows its reason and a Retry button", async () => {
  const d = fakeDaemon({ get: () => json(200, viewWith({ "kokoro-en": { state: "failed", bytes: 0, detail: "uv is not installed (brew install uv)" } })) });
  mount(d.api);
  await panel!.refresh();
  expect(row("kokoro-en")!.querySelector(".error")?.textContent).toBe("uv is not installed (brew install uv)");
  expect(host.querySelector('[data-download="kokoro-en"]')?.textContent).toBe("Retry");
});

test("without downloads (not macOS) the buttons are disabled and the panel says why", async () => {
  const d = fakeDaemon({ get: () => json(200, viewWith({}, false)) });
  mount(d.api);
  await panel!.refresh();
  expect(host.querySelector<HTMLButtonElement>('[data-download="kokoro-en"]')!.disabled).toBe(true);
  expect(host.textContent).toContain("Downloads are available on macOS only.");
});

test("an unreachable engine and a refused request are shown, not thrown", async () => {
  const down = fakeDaemon({ get: () => json(500, {}) });
  mount(down.api);
  await panel!.refresh();
  expect(host.textContent).toContain("Engine unreachable");
  panel!.destroy();
  host.remove();

  const refused = fakeDaemon({ get: () => json(200, viewWith({})), post: () => json(409, { error: "downloads_off", detail: "downloads are not available on this platform" }) });
  mount(refused.api);
  await panel!.refresh();
  host.querySelector<HTMLButtonElement>('[data-download="kokoro-en"]')!.click();
  await flush();
  expect(host.textContent).toContain("downloads are not available on this platform");
});

test("destroy clears the poll timer and the DOM", async () => {
  const d = fakeDaemon({ get: () => json(200, viewWith({ "kokoro-en": { state: "queued", bytes: 0 } })) });
  const timers = mount(d.api);
  await panel!.refresh();
  expect(timers.pending.length).toBe(1);
  panel!.destroy();
  expect(timers.pending.length).toBe(0);
  expect(host.childElementCount).toBe(0);
  panel = null;
});

test("api: a body that is not a models view reads as unreachable; 401 as unauthorized", async () => {
  const bad = fakeDaemon({ get: () => json(200, { nope: 1 }) });
  expect((await loadVoiceModels(bad.api)).kind).toBe("unreachable");
  const unauth = fakeDaemon({ get: () => json(401, {}), post: () => json(401, {}) });
  expect((await requestVoiceDownload(unauth.api, "kokoro-en")).kind).toBe("unauthorized");
});

test("a slow older reply never overwrites a newer one", async () => {
  const replies: ((r: Response) => void)[] = [];
  const api: SettingsApiDeps = {
    fetchFn: () => new Promise<Response>((resolve) => replies.push(resolve)),
    baseUrl: "http://127.0.0.1:7777",
    token: "TOK",
    timeoutMs: 1000,
  };
  mount(api);
  const first = panel!.refresh();
  const second = panel!.refresh();
  replies[1]!(json(200, viewWith({ "kokoro-en": { state: "installed", bytes: 1 } })));
  await second;
  replies[0]!(json(200, viewWith({})));
  await first;
  expect(stateOf("kokoro-en")).toBe("installed");
});

test("polling stops after repeated failures and resumes on the next refresh", async () => {
  let up = true;
  const d = fakeDaemon({ get: () => (up ? json(200, viewWith({ "kokoro-en": { state: "downloading", bytes: 0 } })) : json(500, {})) });
  const timers = mount(d.api);
  await panel!.refresh();
  up = false;
  for (let i = 0; i < 5; i++) await timers.fire();
  expect(timers.pending.length).toBe(0);
  expect(host.textContent).toContain("Engine unreachable");
  up = true;
  await panel!.refresh();
  expect(timers.pending.length).toBe(1);
});

test("Remove: only on installed models not in use and not helpers; the first click asks, the second deletes", async () => {
  let removed: unknown = null;
  const d = fakeDaemon({
    get: () => json(200, viewWith({ "whisper-large-v3-turbo": { state: "installed", bytes: 1_600_000_000 } })),
    post: (body) => {
      removed = body;
      return json(200, viewWith({ "whisper-large-v3-turbo": { state: "missing", bytes: 0 } }));
    },
  });
  mount(d.api);
  await panel!.refresh();
  expect(row("parakeet-tdt-0.6b-v3-uk")?.querySelector("[data-remove]")).toBeNull();
  expect(row("silero-vad")?.querySelector("[data-remove]")).toBeNull();
  const btn = () => row("whisper-large-v3-turbo")?.querySelector<HTMLButtonElement>("[data-remove]");
  btn()!.click();
  await flush();
  expect(removed).toBeNull();
  expect(btn()!.textContent).toBe("Remove 1600 MB?");
  btn()!.click();
  await flush();
  expect(removed).toEqual({ model: "whisper-large-v3-turbo" });
  expect(d.reqs.at(-1)?.path).toBe("/settings/voice-models/remove");
  expect(stateOf("whisper-large-v3-turbo")).toBe("missing");
});

test("a model the settings use but that is not on this Mac says so instead of a plain In use", async () => {
  const d = fakeDaemon({ get: () => json(200, viewWith({})) });
  mount(d.api);
  await panel!.refresh();
  expect(row("kokoro-en")?.querySelector(".badge")?.textContent).toBe("Chosen, not downloaded");
  expect(row("holos-uk")?.querySelector(".badge")?.textContent).toBe("In use");
});

test("Other models: opens while a download in it runs, and stays open across re-renders once opened", async () => {
  let states: Record<string, ModelState> = { "whisper-large-v3-turbo": { state: "downloading", bytes: 1 } };
  const d = fakeDaemon({ get: () => json(200, viewWith(states)) });
  mount(d.api);
  await panel!.refresh();
  const other = () => host.querySelector<HTMLDetailsElement>("details.vm-other")!;
  expect(other().open).toBe(true);
  states = {};
  await panel!.refresh();
  expect(other().open).toBe(false);
  other().open = true;
  other().dispatchEvent(new window.Event("toggle"));
  await panel!.refresh();
  expect(other().open).toBe(true);
});

test("a voice being tried again keeps the polling on, and every view reaches onView", async () => {
  const f = { lang: "en", model: "kokoro-en", fallback: "macos-say", why: "OSError", during: "loading" as const };
  let trying = true;
  const { reqs, api } = fakeDaemon({ get: () => json(200, { ...viewWith({}), fallbacks: trying ? [{ ...f, trying }] : [] }) });
  const timers = manualTimers();
  const seen: (boolean | undefined)[] = [];
  host = document.createElement("section");
  document.body.appendChild(host);
  panel = mountVoiceModelsPanel(host, { api, setTimer: timers.setTimer, clearTimer: timers.clearTimer, onView: (v) => { seen.push(v.fallbacks?.[0]?.trying); } });
  await panel.download("kokoro-en");
  expect(reqs.map((r) => [r.method, r.body])).toEqual([["POST", { model: "kokoro-en" }]]);
  expect(timers.pending).toHaveLength(1);
  trying = false;
  await timers.fire();
  expect(seen).toStrictEqual([true, undefined]);
  expect(timers.pending).toHaveLength(0);
});

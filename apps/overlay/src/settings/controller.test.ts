/**
 * Settings controller + renderer (happy-dom). Fake fetch: GET returns the sample view,
 * PUT echoes the body back as the saved settings (or a scripted 400).
 */
import { test, expect, afterEach } from "bun:test";
import { createSettingsController } from "./controller.js";
import { sampleView } from "./fixtures.test-util.js";
import { DOWNLOADS_NOTE, REPLY_LANGUAGE_NOTE } from "./sections-voice.js";
import type { EngineSettings, SettingsView } from "./types.js";

type Put = { body: EngineSettings };
let root: HTMLElement | null = null;
afterEach(() => {
  root?.remove();
  root = null;
});

function setup(opts: { putStatus?: number; putIssues?: string[]; view?: SettingsView; onSaved?: (s: EngineSettings) => void } = {}) {
  const puts: Put[] = [];
  const view = opts.view ?? sampleView();
  const fetchFn = (_url: string, init?: RequestInit): Promise<Response> => {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as EngineSettings;
      puts.push({ body });
      if (opts.putStatus === 400) {
        return Promise.resolve(new Response(JSON.stringify({ error: "invalid", issues: opts.putIssues ?? [] }), { status: 400 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ ...view, settings: body }), { status: 200 }));
    }
    return Promise.resolve(new Response(JSON.stringify(view), { status: 200 }));
  };
  root = document.createElement("div");
  document.body.appendChild(root);
  const copied: string[] = [];
  const c = createSettingsController({
    api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 },
    root,
    copy: (t) => { copied.push(t); return Promise.resolve(); },
    onSaved: opts.onSaved,
  });
  return { c, puts, copied, root };
}

function q<T extends Element>(r: HTMLElement, sel: string): T {
  const n = r.querySelector<T>(sel);
  if (!n) throw new Error(`missing ${sel}`);
  return n;
}
function change(r: HTMLElement, name: string, value: string): void {
  const s = q<HTMLSelectElement | HTMLInputElement>(r, `[name="${name}"]`);
  s.value = value;
  s.dispatchEvent(new window.Event("change") as unknown as Event);
}
function type(r: HTMLElement, name: string, value: string): void {
  const s = q<HTMLInputElement>(r, `[name="${name}"]`);
  s.value = value;
  s.dispatchEvent(new window.Event("input") as unknown as Event);
}
const saveBtn = (r: HTMLElement) => q<HTMLButtonElement>(r, "[data-action=save]");

async function loaded(): Promise<ReturnType<typeof setup>> {
  const s = setup();
  await s.c.load();
  return s;
}

/** Click Save and wait (bounded) until the controller leaves the saving state. */
async function clickSave(r: HTMLElement): Promise<void> {
  saveBtn(r).click();
  for (let i = 0; i < 50 && saveBtn(r).textContent === "Saving…"; i++) await new Promise((res) => setTimeout(res, 0));
  expect(saveBtn(r).textContent).toBe("Save");
}

test("Save is disabled until something changes", async () => {
  const { root: r } = await loaded();
  expect(saveBtn(r).disabled).toBe(true);
  change(r, "replyLanguage", "uk");
  expect(saveBtn(r).disabled).toBe(false);
});

test("choosing a provider builds vendor:model; Engine default is null", async () => {
  const { c, root: r } = await loaded();
  change(r, "provider-brain", "anthropic");
  expect(c.draft()!.models.brain).toBe("anthropic:claude-sonnet-4-6");
  type(r, "model-brain", "claude-opus-5-5");
  expect(c.draft()!.models.brain).toBe("anthropic:claude-opus-5-5");
  change(r, "provider-brain", "");
  expect(c.draft()!.models.brain).toBeNull();
});

test("openai-compat builds model@endpoint and follows an endpoint rename", async () => {
  const { c, root: r } = await loaded();
  change(r, "provider-memory", "openai-compat");
  expect(c.draft()!.models.memory).toBe("openai-compat:qwen3:8b@ollama");
  change(r, "endpoint-name-ollama", "local");
  expect(Object.keys(c.draft()!.endpoints)).toEqual(["local"]);
  expect(c.draft()!.models.memory).toBe("openai-compat:qwen3:8b@local");
});

test("a typed model survives a later endpoint change (review: stale render closure)", async () => {
  const view = sampleView();
  view.settings.endpoints = { ...view.settings.endpoints, lmstudio: { baseUrl: "http://127.0.0.1:1234/v1", profile: "generic" } };
  const s = setup({ view });
  await s.c.load();
  change(s.root, "provider-brain", "openai-compat");
  type(s.root, "model-brain", "llama3.2:3b");
  change(s.root, "endpoint-brain", "lmstudio");
  expect(s.c.draft()!.models.brain).toBe("openai-compat:llama3.2:3b@lmstudio");
});

test("edits are refused while a save is in flight", async () => {
  const { c, root: r } = await loaded();
  change(r, "replyLanguage", "uk");
  saveBtn(r).click();
  change(r, "replyLanguage", "ru");
  expect(c.draft()!.voice.replyLanguage).toBe("uk");
  for (let i = 0; i < 50 && saveBtn(r).textContent === "Saving…"; i++) await new Promise((res) => setTimeout(res, 0));
  expect(c.draft()!.voice.replyLanguage).toBe("uk");
});

test("coming-soon providers are shown but not selectable", async () => {
  const { root: r } = await loaded();
  const opt = q<HTMLOptionElement>(r, '[name="provider-brain"] option[value="chatgpt"]');
  expect(opt.disabled).toBe(true);
  expect(opt.textContent).toContain("(soon)");
});

test("character select is enabled only when presence mode is character", async () => {
  const { root: r } = await loaded();
  expect(q<HTMLSelectElement>(r, '[name="presence-character"]').disabled).toBe(true);
  change(r, "presence-mode", "character");
  expect(q<HTMLSelectElement>(r, '[name="presence-character"]').disabled).toBe(false);
});

test("a missing key shows its keychain-set command with Copy; a present key does not", async () => {
  const { root: r, copied } = await loaded();
  const google = q<HTMLElement>(r, '[data-key="GOOGLE_API_KEY"]');
  expect(google.querySelector("code")?.textContent).toBe("bun run --cwd packages/daemon keychain-set google");
  google.querySelector("button")!.click();
  expect(copied).toEqual(["bun run --cwd packages/daemon keychain-set google"]);
  expect(q<HTMLElement>(r, '[data-key="ANTHROPIC_API_KEY"]').querySelector("code")).toBeNull();
});

test("the reply-language note says input is never locked", async () => {
  const { root: r } = await loaded();
  expect(q<HTMLElement>(r, '[data-note="reply-language"]').textContent).toBe(REPLY_LANGUAGE_NOTE);
});

test("TTS choices per language only list voices that speak it", async () => {
  const { root: r } = await loaded();
  const ids = [...r.querySelectorAll<HTMLOptionElement>('[name="tts-uk"] option')].map((o) => o.value);
  expect(ids).toEqual(["holos-uk", "macos-say"]);
});

test("the form only chooses models; downloads live in the Voice models panel", async () => {
  const { root: r } = await loaded();
  expect(r.querySelector("[data-download]")).toBeNull();
  expect(q<HTMLElement>(r, '[data-note="downloads"]').textContent).toBe(DOWNLOADS_NOTE);
});

test("save sends the draft and shows Saved; the engine's 400 issues are listed", async () => {
  const ok = await loaded();
  change(ok.root, "speakFirst", "once");
  await clickSave(ok.root);
  expect(ok.puts[0]!.body.proactivity.speakFirst).toBe("once");
  expect(ok.root.querySelector(".saved")?.textContent).toBe("Saved");
  expect(saveBtn(ok.root).disabled).toBe(true);
  ok.root.remove();

  const bad = setup({ putStatus: 400, putIssues: ["models.brain: endpoint \"x\" is not defined"] });
  root = bad.root;
  await bad.c.load();
  change(bad.root, "agent", "llm");
  await clickSave(bad.root);
  expect(q<HTMLElement>(bad.root, "[data-issues]").textContent).toContain("is not defined");
  expect(saveBtn(bad.root).disabled).toBe(false);
});

test("revert restores the saved settings", async () => {
  const { c, root: r } = await loaded();
  change(r, "agent", "llm");
  q<HTMLButtonElement>(r, "[data-action=revert]").click();
  expect(c.draft()!.agent).toBe("default");
  expect(saveBtn(r).disabled).toBe(true);
});

test("restart note appears when the engine says a restart is required", async () => {
  const view = sampleView();
  view.status.restartRequired = true;
  const s = setup({ view });
  await s.c.load();
  expect(s.root.querySelector('[data-note="restart"]')).not.toBeNull();
});

test("key entry: the value goes only in the POST body, the input is cleared, the row turns present", async () => {
  const view = sampleView();
  view.keyEntry = true;
  const posts: { url: string; body: string; auth: string }[] = [];
  const fetchFn = (url: string, init?: RequestInit): Promise<Response> => {
    if (init?.method === "POST") {
      const headers = init.headers as Record<string, string>;
      posts.push({ url, body: String(init.body), auth: headers["Authorization"] ?? "" });
      const keys = view.status.keys.map((k) => (k.name === "GOOGLE_API_KEY" ? { ...k, state: "present" as const } : k));
      return Promise.resolve(new Response(JSON.stringify({ ...view, status: { ...view.status, keys } }), { status: 200 }));
    }
    return Promise.resolve(new Response(JSON.stringify(view), { status: 200 }));
  };
  root = document.createElement("div");
  document.body.appendChild(root);
  const c = createSettingsController({ api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 }, root });
  await c.load();
  change(root, "replyLanguage", "uk"); // an unsaved edit must survive storing a key
  const input = q<HTMLInputElement>(root, '[name="key-GOOGLE_API_KEY"]');
  expect(input.type).toBe("password");
  input.value = "AIza-test-key";
  q<HTMLButtonElement>(root, '[data-key="GOOGLE_API_KEY"] [data-action=store-key]').click();
  expect(input.value).toBe("");
  for (let i = 0; i < 50 && !root.textContent?.includes("Saved to the Keychain."); i++) await new Promise((res) => setTimeout(res, 0));
  expect(posts).toHaveLength(1);
  expect(posts[0]!.url).toBe("http://127.0.0.1:7777/settings/key");
  expect(JSON.parse(posts[0]!.body)).toEqual({ provider: "google", value: "AIza-test-key" });
  expect(posts[0]!.auth).toBe("Bearer TOK");
  expect(q(root, '[data-key="GOOGLE_API_KEY"] .key-state').textContent).toBe("✓ Saved");
  expect(c.draft()!.voice.replyLanguage).toBe("uk");
  expect(root.textContent).not.toContain("AIza-test-key");
});

test("key entry off (not macOS): the keychain-set command is shown instead of an input", async () => {
  const { root: r } = await loaded();
  expect(r.querySelector('[name="key-GOOGLE_API_KEY"]')).toBeNull();
  expect(r.textContent).toContain("keychain-set google");
});

test("Save keeps a presence change made elsewhere while another field was being edited; onSaved gets the saved copy", async () => {
  let server = sampleView();
  const puts: EngineSettings[] = [];
  const fetchFn = (_url: string, init?: RequestInit): Promise<Response> => {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as EngineSettings;
      puts.push(body);
      server = { ...server, settings: body };
    }
    return Promise.resolve(new Response(JSON.stringify(server), { status: 200 }));
  };
  root = document.createElement("div");
  document.body.appendChild(root);
  const saved: EngineSettings[] = [];
  const c = createSettingsController({
    api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 },
    root,
    onSaved: (s) => saved.push(s),
  });
  await c.load();
  change(root, "replyLanguage", "uk");
  // Meanwhile the panel switches presence through the engine.
  server = { ...server, settings: { ...server.settings, presence: { ...server.settings.presence, mode: "voice-only" } } };
  await clickSave(root);
  expect(puts).toHaveLength(1);
  expect(puts[0]!.voice.replyLanguage).toBe("uk");
  expect(puts[0]!.presence.mode).toBe("voice-only");
  expect(saved).toHaveLength(1);
  expect(saved[0]!.presence.mode).toBe("voice-only");
});

test("Save does not PUT when the fresh GET fails (no blind overwrite)", async () => {
  let failGet = false;
  const puts: string[] = [];
  const view = sampleView();
  const fetchFn = (_url: string, init?: RequestInit): Promise<Response> => {
    if (init?.method === "PUT") {
      puts.push(String(init.body));
      return Promise.resolve(new Response(JSON.stringify(view), { status: 200 }));
    }
    return failGet ? Promise.reject(new Error("down")) : Promise.resolve(new Response(JSON.stringify(view), { status: 200 }));
  };
  root = document.createElement("div");
  document.body.appendChild(root);
  const c = createSettingsController({ api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 }, root });
  await c.load();
  change(root, "replyLanguage", "uk");
  failGet = true;
  await clickSave(root);
  expect(puts).toHaveLength(0);
  expect(c.draft()!.voice.replyLanguage).toBe("uk");
});

test("a rejected merged save shows the merged settings, including the field changed elsewhere", async () => {
  let server = sampleView();
  const fetchFn = (_url: string, init?: RequestInit): Promise<Response> => {
    if (init?.method === "PUT") {
      return Promise.resolve(new Response(JSON.stringify({ error: "invalid", issues: ['models.fast: endpoint "ollama" is not defined'] }), { status: 400 }));
    }
    return Promise.resolve(new Response(JSON.stringify(server), { status: 200 }));
  };
  root = document.createElement("div");
  document.body.appendChild(root);
  const c = createSettingsController({ api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 }, root });
  await c.load();
  q<HTMLButtonElement>(root, '[data-endpoint="ollama"] button.secondary').click();
  server = { ...server, settings: { ...server.settings, models: { ...server.settings.models, fast: "openai-compat:qwen3:8b@ollama" } } };
  await clickSave(root);
  expect(c.draft()!.models.fast).toBe("openai-compat:qwen3:8b@ollama");
  expect(c.draft()!.endpoints).toEqual({});
  expect(root.textContent).toContain('endpoint "ollama" is not defined');
});

test("onSaved reports what the Engine stored (presence repaints live), and not on a rejected save", async () => {
  const saved: EngineSettings[] = [];
  const ok = setup({ onSaved: (st) => saved.push(st) });
  await ok.c.load();
  change(ok.root, "presence-mode", "voice-only");
  await clickSave(ok.root);
  expect(saved.map((x) => x.presence.mode)).toEqual(["voice-only"]);
  ok.root.remove();

  const bad = setup({ putStatus: 400, putIssues: ["nope"], onSaved: (st) => saved.push(st) });
  await bad.c.load();
  change(bad.root, "presence-mode", "character");
  await clickSave(bad.root);
  expect(saved.length).toBe(1);
});

test("the Voice section turns voice conversation on in the draft (off by default)", async () => {
  const { c, root: r } = await loaded();
  expect(c.draft()!.voice.enabled).toBe(false);
  change(r, "voice-enabled", "on");
  expect(c.draft()!.voice.enabled).toBe(true);
  change(r, "voice-enabled", "off");
  expect(c.draft()!.voice.enabled).toBe(false);
});

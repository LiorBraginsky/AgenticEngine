import { test, expect, afterEach } from "bun:test";
import { createSettingsController, SAVE_DELAY_TYPING_MS, TOAST_MS, type Timers } from "./controller.js";
import { RECORDING_TEXT } from "../hotkeys/recorder.js";
import { revisioned, sampleView } from "./fixtures.test-util.js";
import { REPLY_LANGUAGE_NOTE } from "./voice/answers.js";
import { DOWNLOADS_NOTE } from "./voice/manual.js";
import { pointsIn } from "../ui/tooltip/tooltip.test-util.js";
import { voiceLive } from "./voice/voice-page.test-util.js";
import { serverPages } from "./server-card.test-util.js";
import { listOn } from "../ui/dropdown/dropdown.test-util.js";
import type { SettingsApiDeps } from "./api.js";
import type { EngineSettings, SettingsView } from "./types.js";

type Put = { body: EngineSettings };
let root: HTMLElement | null = null;

const withVoice = (api: SettingsApiDeps) => ({ api, voice: voiceLive(api) });

function fakeTimers() {
  let now = 0;
  let seq = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const t: Timers & { run(ms: number): void; count(): number } = {
    set: (fn, ms) => { pending.set(++seq, { at: now + ms, fn }); return seq; },
    clear: (h) => { pending.delete(h as number); },
    run(ms) {
      now += ms;
      for (const [id, p] of [...pending].sort((a, b) => a[1].at - b[1].at)) {
        if (p.at > now || !pending.has(id)) continue;
        pending.delete(id);
        p.fn();
      }
    },
    count: () => pending.size,
  };
  return t;
}
afterEach(() => {
  root?.remove();
  root = null;
});

function setup(opts: { putStatus?: number; putIssues?: string[]; view?: SettingsView; onSaved?: (s: EngineSettings) => void } = {}) {
  const puts: Put[] = [];
  const view = opts.view ?? sampleView();
  let stored = view;
  const fetchFn = (_url: string, init?: RequestInit): Promise<Response> => {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as EngineSettings;
      puts.push({ body });
      if (opts.putStatus === 400) {
        return Promise.resolve(new Response(JSON.stringify({ error: "invalid", issues: opts.putIssues ?? [] }), { status: 400 }));
      }
      stored = { ...view, settings: body };
      return Promise.resolve(new Response(JSON.stringify(stored), { status: 200 }));
    }
    return Promise.resolve(new Response(JSON.stringify(stored), { status: 200 }));
  };
  root = document.createElement("div");
  document.body.appendChild(root);
  const copied: string[] = [];
  const timers = fakeTimers();
  const c = createSettingsController({
    ...withVoice({ fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 }),
    root,
    copy: (t) => { copied.push(t); return Promise.resolve(); },
    onSaved: opts.onSaved,
    timers,
    models: serverPages(() => c.draft()),
  });
  return { c, puts, copied, root, timers };
}

function q<T extends Element>(r: HTMLElement, sel: string): T {
  const n = r.querySelector<T>(sel);
  if (!n) throw new Error(`missing ${sel}`);
  return n;
}
function change(r: HTMLElement, name: string, value: string): void {
  const s = q<HTMLInputElement>(r, `[name="${name}"]`);
  if (s.type === "radio") return pick(r, name, value);
  s.value = value;
  s.dispatchEvent(new window.Event("change") as unknown as Event);
}
function pick(r: HTMLElement, name: string, value: string): void {
  const s = q<HTMLInputElement>(r, `[name="${name}"][value="${value}"]`);
  s.checked = true;
  s.dispatchEvent(new window.Event("change") as unknown as Event);
}
function flip(r: HTMLElement, name: string, on: boolean): void {
  const s = q<HTMLInputElement>(r, `input[type="checkbox"][role="switch"][name="${name}"]`);
  s.checked = on;
  s.dispatchEvent(new window.Event("change") as unknown as Event);
}
function type(r: HTMLElement, name: string, value: string): void {
  const s = q<HTMLInputElement>(r, `[name="${name}"]`);
  s.value = value;
  s.dispatchEvent(new window.Event("input") as unknown as Event);
}

async function loaded(): Promise<ReturnType<typeof setup>> {
  const s = setup();
  await s.c.load();
  return s;
}

async function settle(c: { flush(): Promise<void> }): Promise<void> {
  await c.flush();
}

const toastText = (r: HTMLElement) => r.querySelector<HTMLElement>("[data-toast]")?.textContent ?? "";

test("there is no Save or Revert: a choice is saved on its own, with Saved · Undo", async () => {
  const s = await loaded();
  expect(s.root.querySelector("[data-action=save], [data-action=revert]")).toBeNull();
  listOn(s.root, "replyLanguage").pick("Ukrainian");
  s.timers.run(0);
  await settle(s.c);
  expect(s.puts).toHaveLength(1);
  expect(s.puts[0]!.body.voice.replyLanguage).toBe("uk");
  expect(toastText(s.root)).toContain("Saved");
  expect(s.root.querySelector("[data-toast] [data-action=undo]")).not.toBeNull();
  s.timers.run(TOAST_MS);
  expect(s.root.querySelector<HTMLElement>("[data-toast]")!.hidden).toBe(true);
});

test("the notice goes with its page, also when its save ends after the page is left; the next change brings one again", async () => {
  const s = await loaded();
  const isShown = (): boolean => !s.root.querySelector<HTMLElement>("[data-toast]")!.hidden;
  listOn(s.root, "replyLanguage").pick("Ukrainian");
  await settle(s.c);
  expect(isShown()).toBe(true);
  s.c.leave();
  expect(isShown()).toBe(false);
  listOn(s.root, "replyLanguage").pick("English");
  s.c.leave();
  await settle(s.c);
  expect([s.puts.length, isShown()]).toEqual([2, false]);
  change(s.root, "agent", "llm");
  await settle(s.c);
  expect([s.puts.length, isShown()]).toEqual([3, true]);
});

test("typing is saved once, after a pause, and keeps focus in the field", async () => {
  const s = await loaded();
  listOn(s.root, "provider-brain").pick("Anthropic (Claude)");
  s.timers.run(0);
  await settle(s.c);
  expect(s.puts).toHaveLength(1);
  const input = q<HTMLInputElement>(s.root, '[name="model-brain"]');
  input.focus();
  type(s.root, "model-brain", "claude-opus");
  type(s.root, "model-brain", "claude-opus-5-5");
  s.timers.run(SAVE_DELAY_TYPING_MS - 1);
  expect(s.puts).toHaveLength(1);
  s.timers.run(1);
  await settle(s.c);
  expect(s.puts).toHaveLength(2);
  expect(s.puts[1]!.body.models.brain).toBe("anthropic:claude-opus-5-5");
  expect(document.activeElement?.getAttribute("name")).toBe("model-brain");
});

test("typing something and taking it back does not stop later edits from being saved", async () => {
  const s = await loaded();
  const was = q<HTMLInputElement>(s.root, '[name="endpoint-url-ollama"]').value;
  type(s.root, "endpoint-url-ollama", `${was}x`);
  type(s.root, "endpoint-url-ollama", was);
  s.timers.run(SAVE_DELAY_TYPING_MS);
  expect(s.puts).toHaveLength(0);
  listOn(s.root, "replyLanguage").pick("Ukrainian");
  s.timers.run(0);
  for (let i = 0; i < 60; i++) await Promise.resolve();
  expect(s.puts.map((p) => p.body.voice.replyLanguage)).toEqual(["uk"]);
});

test("an edit made while a save is in flight is kept and saved right after", async () => {
  const s = await loaded();
  listOn(s.root, "replyLanguage").pick("Ukrainian");
  s.timers.run(0);
  change(s.root, "speakFirst", "once");
  expect(s.c.draft()!.proactivity.speakFirst).toBe("once");
  s.timers.run(0);
  await settle(s.c);
  const last = s.puts[s.puts.length - 1]!.body;
  expect(last.voice.replyLanguage).toBe("uk");
  expect(last.proactivity.speakFirst).toBe("once");
  expect(s.c.draft()!.proactivity.speakFirst).toBe("once");
});

test("Undo puts back the last saved change and says Undone", async () => {
  const s = await loaded();
  change(s.root, "agent", "llm");
  await settle(s.c);
  expect(s.puts[0]!.body.agent).toBe("llm");
  q<HTMLButtonElement>(s.root, "[data-toast] [data-action=undo]").click();
  await settle(s.c);
  expect(s.puts).toHaveLength(2);
  expect(s.puts[1]!.body.agent).toBe("default");
  expect(s.c.draft()!.agent).toBe("default");
  expect(toastText(s.root)).toContain("Undone");
  expect(s.c.undo()).toBe(false);
});

test("Undo restores only the fields that save changed, keeping a change made elsewhere", async () => {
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
  const c = createSettingsController({ ...withVoice({ fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 }), root, timers: fakeTimers() });
  await c.load();
  listOn(root, "replyLanguage").pick("Ukrainian");
  await c.flush();
  server = { ...server, settings: { ...server.settings, presence: { ...server.settings.presence, mode: "voice-only" } } };
  await c.load();
  expect(c.undo()).toBe(true);
  await c.flush();
  const last = puts[puts.length - 1]!;
  expect(last.voice.replyLanguage).toBe("auto");
  expect(last.presence.mode).toBe("voice-only");
});

test("choosing a provider builds vendor:model; Engine default is null", async () => {
  const { c, root: r } = await loaded();
  listOn(r, "provider-brain").pick("Anthropic (Claude)");
  expect(c.draft()!.models.brain).toBe("anthropic:claude-sonnet-4-6");
  type(r, "model-brain", "claude-opus-5-5");
  expect(c.draft()!.models.brain).toBe("anthropic:claude-opus-5-5");
  listOn(r, "provider-brain").pick("Engine default");
  expect(c.draft()!.models.brain).toBeNull();
});

test("openai-compat builds model@endpoint and follows an endpoint rename", async () => {
  const { c, root: r } = await loaded();
  listOn(r, "provider-memory").pick("Local model");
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
  listOn(s.root, "provider-brain").pick("Local model");
  type(s.root, "model-brain", "llama3.2:3b");
  listOn(s.root, "endpoint-brain").pick("lmstudio");
  expect(s.c.draft()!.models.brain).toBe("openai-compat:llama3.2:3b@lmstudio");
});

test("coming-soon providers are shown but not selectable", async () => {
  const { root: r } = await loaded();
  const provider = listOn(r, "provider-brain");
  provider.pick("Sign in with ChatGPT (soon)");
  expect(provider.row("Sign in with ChatGPT (soon)").getAttribute("aria-disabled")).toBe("true");
  expect([provider.isOpen(), provider.trigger.value]).toEqual([true, ""]);
});

test("the reply-language note says input is never locked", async () => {
  const { root: r } = await loaded();
  expect(q<HTMLElement>(r, '[data-setting="reply-language"] .hint').textContent).toBe(REPLY_LANGUAGE_NOTE);
});

test("each language row lists only voices that speak that language", async () => {
  const { root: r } = await loaded();
  q<HTMLElement>(r, '[name="menu speak en"]').click();
  const ids = [...r.querySelectorAll<HTMLElement>(".dd-panel[data-open] .dd-list:not(.dd-pinned) [data-pick]")].map((o) => o.dataset["pick"]);
  expect(ids).toEqual(["kokoro-en", "zonos3-mini", "macos-say"]);
});

test("the page says that picking a model downloads it, and offers no download before the engine told what is here", async () => {
  const { root: r } = await loaded();
  expect(r.querySelector('[data-load="missing"]')).toBeNull();
  expect(pointsIn(q<HTMLElement>(r, '[data-note="languages"]')).map((x) => x.text)).toContain(DOWNLOADS_NOTE);
});

test("a save the engine rejects lists its issues, keeps the edit, and is not retried until the next edit", async () => {
  const bad = setup({ putStatus: 400, putIssues: ["models.brain: endpoint \"x\" is not defined"] });
  root = bad.root;
  await bad.c.load();
  change(bad.root, "agent", "llm");
  await settle(bad.c);
  expect(q<HTMLElement>(bad.root, "[data-issues]").textContent).toContain("is not defined");
  expect(toastText(bad.root)).toContain("Not saved");
  expect(bad.c.draft()!.agent).toBe("llm");
  expect(bad.puts).toHaveLength(1);
  bad.timers.run(TOAST_MS);
  expect(toastText(bad.root)).toContain("Not saved");
  await bad.c.load();
  expect(bad.puts).toHaveLength(1);
  expect(bad.c.draft()!.agent).toBe("llm");
  change(bad.root, "agent", "mock");
  await settle(bad.c);
  expect(bad.puts).toHaveLength(2);
});

test("restart note appears when the engine says a restart is required", async () => {
  const view = sampleView();
  view.status.restartRequired = true;
  const s = setup({ view });
  await s.c.load();
  expect(s.root.querySelector('[data-note="restart"]')).not.toBeNull();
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
    ...withVoice({ fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 }),
    root,
    onSaved: (s) => saved.push(s),
    timers: fakeTimers(),
  });
  await c.load();
  listOn(root, "replyLanguage").pick("Ukrainian");
  server = { ...server, settings: { ...server.settings, presence: { ...server.settings.presence, mode: "voice-only" } } };
  await c.flush();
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
  const c = createSettingsController({ ...withVoice({ fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 }), root, timers: fakeTimers() });
  await c.load();
  failGet = true;
  listOn(root, "replyLanguage").pick("Ukrainian");
  await c.flush();
  expect(puts).toHaveLength(0);
  expect(c.draft()!.voice.replyLanguage).toBe("uk");
  expect(root.querySelector("[data-toast]")?.textContent).toContain("not reachable");
  failGet = false;
  await c.load();
  expect(puts).toHaveLength(1);
  expect(JSON.parse(puts[0]!).voice.replyLanguage).toBe("uk");
});

test("a refused change, edited again while Engine was away, is sent once Engine is back and stays as typed; the page says connected", async () => {
  let isDown = false;
  const puts: string[] = [];
  const states: string[] = [];
  const view = sampleView();
  const fetchFn = (_url: string, init?: RequestInit): Promise<Response> => {
    if (isDown) return Promise.reject(new Error("down"));
    if (init?.method !== "PUT") return Promise.resolve(new Response(JSON.stringify(view), { status: 200 }));
    puts.push(String(init.body));
    return Promise.resolve(new Response(JSON.stringify({ error: "invalid", issues: ["not allowed"] }), { status: 400 }));
  };
  root = document.createElement("div");
  document.body.appendChild(root);
  const c = createSettingsController({ ...withVoice({ fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 }), root, timers: fakeTimers(), onConn: (s) => { states.push(s); } });
  await c.load();
  listOn(root, "replyLanguage").pick("Ukrainian");
  await c.flush();
  isDown = true;
  c.edit((d) => { d.presence.mode = "voice-only"; });
  await c.flush();
  expect(states.at(-1)).toBe("unreachable");
  isDown = false;
  await c.load();
  expect(puts).toHaveLength(2);
  expect(states.at(-1)).toBe("connected");
  expect(c.draft()!.voice.replyLanguage).toBe("uk");
  await c.load();
  expect(puts).toHaveLength(2);
});

test("an automatic refresh paints nothing when the person got busy while the answer was on its way, and waits", async () => {
  const view = sampleView();
  let isBusy = false;
  let answer: (() => void) | undefined;
  let reads = 0;
  const fetchFn = (): Promise<Response> => {
    reads += 1;
    const reply = new Response(JSON.stringify(view), { status: 200 });
    return reads === 1 ? Promise.resolve(reply) : new Promise((r) => { answer = () => r(reply); });
  };
  root = document.createElement("div");
  document.body.appendChild(root);
  const c = createSettingsController({ ...withVoice({ fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 }), root, timers: fakeTimers(), isBusy: () => isBusy });
  await c.load();
  view.settings.voice.replyLanguage = "uk";
  const follow = c.follow();
  for (let i = 0; answer === undefined && i < 50; i += 1) await Promise.resolve();
  isBusy = true;
  answer!();
  expect(await follow).toBe(false);
  expect(c.draft()!.voice.replyLanguage).not.toBe("uk");
  expect([await c.follow(), reads]).toEqual([false, 2]);
  isBusy = false;
  const again = c.follow();
  for (let i = 0; reads < 3 && i < 50; i += 1) await Promise.resolve();
  answer!();
  expect(await again).toBe(true);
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
  const c = createSettingsController({ ...withVoice({ fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 }), root, timers: fakeTimers(), models: serverPages(() => c.draft()) });
  await c.load();
  server = { ...server, settings: { ...server.settings, models: { ...server.settings.models, fast: "openai-compat:qwen3:8b@ollama" } } };
  q<HTMLButtonElement>(root, '[data-endpoint="ollama"] button.secondary').click();
  await c.flush();
  expect(c.draft()!.models.fast).toBe("openai-compat:qwen3:8b@ollama");
  expect(c.draft()!.endpoints).toEqual({});
  expect(root.textContent).toContain('endpoint "ollama" is not defined');
});

test("onSaved reports what the Engine stored (presence repaints live), and not on a rejected save", async () => {
  const saved: EngineSettings[] = [];
  const ok = setup({ onSaved: (st) => saved.push(st) });
  await ok.c.load();
  ok.c.edit((d) => { d.presence.mode = "voice-only"; });
  await ok.c.flush();
  expect(saved.map((x) => x.presence.mode)).toEqual(["voice-only"]);
  ok.root.remove();

  const bad = setup({ putStatus: 400, putIssues: ["nope"], onSaved: (st) => saved.push(st) });
  await bad.c.load();
  bad.c.edit((d) => { d.presence.mode = "voice-only"; });
  await bad.c.flush();
  expect(saved.length).toBe(1);
});

test("the Voice section turns voice conversation on in the draft (off by default)", async () => {
  const { c, root: r } = await loaded();
  expect(c.draft()!.voice.enabled).toBe(false);
  flip(r, "voice-enabled", true);
  expect(c.draft()!.voice.enabled).toBe(true);
  flip(r, "voice-enabled", false);
  expect(c.draft()!.voice.enabled).toBe(false);
});

test("Shortcuts: with voice off the Talk row says so, and its button turns voice on and saves it", async () => {
  const s = await loaded();
  expect(s.c.draft()!.voice.enabled).toBe(false);
  expect(q(s.root, "[data-hotkey-off=voice] .hint").textContent).toBe("Voice is off.");
  q<HTMLButtonElement>(s.root, "[data-voice-on=voice]").click();
  expect(s.c.draft()!.voice.enabled).toBe(true);
  expect(s.root.querySelector("[data-hotkey-off=voice]")).toBeNull();
  await settle(s.c);
  expect(s.puts.at(-1)!.body.voice.enabled).toBe(true);
});

test("a focus reload whose GET left before a save does not put the old copy back (review)", async () => {
  let server = sampleView();
  let releaseSlowGet: (() => void) | null = null;
  let slowNext = false;
  const fetchFn = (_url: string, init?: RequestInit): Promise<Response> => {
    if (init?.method === "PUT") {
      server = { ...server, settings: JSON.parse(String(init.body)) as EngineSettings };
      return Promise.resolve(new Response(JSON.stringify(server), { status: 200 }));
    }
    const snapshot = JSON.stringify(server);
    if (slowNext) {
      slowNext = false;
      return new Promise((res) => { releaseSlowGet = () => res(new Response(snapshot, { status: 200 })); });
    }
    return Promise.resolve(new Response(snapshot, { status: 200 }));
  };
  root = document.createElement("div");
  document.body.appendChild(root);
  const c = createSettingsController({ ...withVoice({ fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 }), root, timers: fakeTimers() });
  await c.load();
  slowNext = true;
  const reload = c.load();
  listOn(root, "replyLanguage").pick("Ukrainian");
  await c.flush();
  releaseSlowGet!();
  await reload;
  expect(server.settings.voice.replyLanguage).toBe("uk");
  expect(c.draft()!.voice.replyLanguage).toBe("uk");
});

test("a rejected edit: changing the field back clears the problem; Discard throws the edit away (review)", async () => {
  const bad = setup({ putStatus: 400, putIssues: ["nope"] });
  root = bad.root;
  await bad.c.load();
  change(bad.root, "agent", "llm");
  await bad.c.flush();
  expect(bad.root.querySelector("[data-issues]")).not.toBeNull();
  change(bad.root, "agent", "default");
  expect(bad.root.querySelector("[data-issues]")).toBeNull();
  expect(toastText(bad.root)).not.toContain("Not saved");

  change(bad.root, "agent", "mock");
  await bad.c.flush();
  expect(toastText(bad.root)).toContain("Not saved");
  q<HTMLButtonElement>(bad.root, "[data-toast] [data-action=discard]").click();
  expect(bad.c.draft()!.agent).toBe("default");
  expect(bad.root.querySelector("[data-issues]")).toBeNull();
  await bad.c.load();
  expect(bad.puts).toHaveLength(2);
});

function withEngine(e: ReturnType<typeof revisioned>) {
  root = document.createElement("div");
  document.body.appendChild(root);
  const saved: EngineSettings[] = [];
  const c = createSettingsController({
    ...withVoice({ fetchFn: e.fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 }),
    root,
    onSaved: (s) => saved.push(s),
    timers: fakeTimers(),
  });
  return { c, root, saved };
}

test("a write that lands between the save's GET and its PUT is kept: the save is refused once, merged again and stored", async () => {
  const e = revisioned();
  const s = withEngine(e);
  await s.c.load();
  listOn(s.root, "replyLanguage").pick("Ukrainian");
  let once = true;
  e.hooks.beforePut = () => {
    if (!once) return;
    once = false;
    e.set({ ...e.get(), presence: { ...e.get().presence, mode: "voice-only" } });
  };
  await s.c.flush();
  expect(e.puts.map((p) => p.status)).toEqual([412, 200]);
  expect(e.puts.every((p) => p.ifMatch !== undefined)).toBe(true);
  expect(e.get().voice.replyLanguage).toBe("uk");
  expect(e.get().presence.mode).toBe("voice-only");
  expect(s.saved).toHaveLength(1);
  expect(s.saved[0]!.presence.mode).toBe("voice-only");
  expect(toastText(s.root)).toContain("Saved");

  q<HTMLButtonElement>(s.root, "[data-toast] [data-action=undo]").click();
  await s.c.flush();
  expect(e.get().voice.replyLanguage).toBe("auto");
  expect(e.get().presence.mode).toBe("voice-only");
});

test("when every try is refused the edit stays in the form, nothing is overwritten, and the next save sends it", async () => {
  const e = revisioned();
  const s = withEngine(e);
  await s.c.load();
  listOn(s.root, "replyLanguage").pick("Ukrainian");
  let n = 0;
  e.hooks.beforePut = () => e.set({ ...e.get(), presence: { ...e.get().presence, character: n++ % 2 === 0 ? "bit" : "ember" } });
  await s.c.flush();
  expect(e.puts.map((p) => p.status)).toEqual([412, 412, 412]);
  expect(e.get().voice.replyLanguage).toBe("auto");
  expect(toastText(s.root)).toContain("Not saved yet");
  expect(listOn(s.root, "replyLanguage").trigger.value).toBe("uk");
  expect(s.saved).toHaveLength(0);

  e.hooks.beforePut = undefined;
  await s.c.load();
  expect(e.get().voice.replyLanguage).toBe("uk");
  expect(e.get().presence.character).toBe("bit");
});

test("a choice made on segments is saved, and the picked segment keeps the keyboard focus after the repaint", async () => {
  const s = await loaded();
  const before = q<HTMLInputElement>(s.root, '[name="speakFirst"][value="once"]');
  before.focus();
  pick(s.root, "speakFirst", "once");
  await settle(s.c);
  expect(s.puts.at(-1)!.body.proactivity.speakFirst).toBe("once");
  const after = q<HTMLInputElement>(s.root, '[name="speakFirst"][value="once"]');
  expect(after === before).toBe(false);
  expect(after.checked).toBe(true);
  expect(document.activeElement === after).toBe(true);
});

test("a shortcut being recorded survives a save that finishes meanwhile; what the save has to say shows after it", async () => {
  const s = setup();
  await s.c.load();
  q<HTMLButtonElement>(s.root, "[data-hotkey=voice]").click();
  s.c.setHotkeyNotes({ palette: "Taken." });
  expect(q(s.root, "[data-hotkey=voice]").textContent).toBe(RECORDING_TEXT);
  document.body.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, code: "KeyJ", altKey: true }));
  expect(s.c.draft()?.hotkeys?.voice).toBe("Alt+J");
  expect(q(s.root, "[data-hotkey=voice]").textContent).toBe("⌥J");
  expect(q(s.root, "[data-hotkey-problem=palette]").textContent).toBe("Taken.");

  q<HTMLButtonElement>(s.root, "[data-hotkey=voice]").click();
  s.c.setHotkeyNotes({});
  document.body.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape", code: "Escape" }));
  await Promise.resolve();
  expect(q(s.root, "[data-hotkey-problem=palette]").textContent).toBe("");
});

test("a page's own change shows in the same notice: its Undo and the shortcut call the page, and leaving takes it away", async () => {
  const s = await loaded();
  const undone: string[] = [];
  const box = (): HTMLElement => q<HTMLElement>(s.root, "[data-toast]");
  s.c.tell("thinks", { text: "House is paused.", undo: () => undone.push("pause") });
  expect([box().hidden, toastText(s.root)]).toEqual([false, "House is paused.Undo"]);
  q<HTMLButtonElement>(s.root, "[data-toast] [data-action=undo]").click();
  expect(s.c.undo()).toBe(true);
  expect(undone).toEqual(["pause", "pause"]);
  s.c.tell("tasks", null);
  expect(box().hidden).toBe(false);
  s.c.tell("thinks", { text: "Undone" });
  expect([toastText(s.root), s.c.undo()]).toEqual(["Undone", false]);
  s.c.leave();
  expect(box().hidden).toBe(true);
});

test("a page's own change is told over a Not saved notice, which comes back after it", async () => {
  const s = setup({ putStatus: 400, putIssues: ["limits: too low"] });
  await s.c.load();
  const error = (): string | undefined => q<HTMLElement>(s.root, "[data-toast]").dataset["kind"];
  change(s.root, "agent", "llm");
  await settle(s.c);
  const failed = toastText(s.root);
  expect(error()).toBe("error");
  s.c.tell("thinks", { text: "House is removed.", undo: () => undefined });
  expect([failed.includes("limits: too low"), toastText(s.root)]).toEqual([true, "House is removed.Undo"]);
  s.c.tell("thinks", null);
  expect([error(), toastText(s.root)]).toEqual(["error", failed]);
  s.c.tell("thinks", { text: "House is removed." });
  s.c.leave();
  expect(error()).toBe("error");
});

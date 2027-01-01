import { afterEach, expect, test } from "bun:test";
import type { SettingsApiDeps } from "./api.js";
import { revisioned, sampleView } from "./fixtures.test-util.js";
import { CHATGPT_SIGN_IN, LOCAL_SUGGESTED_PULL, currentChoice, mountProviderSetup, rolesFor, setupOptions, type ProviderSetup, type SetupResult } from "./provider-setup.js";
import type { EngineSettings, SettingsView } from "./types.js";

interface Req { method: string; path: string; body: unknown; auth: string | null }

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function fakeEngine(opts: { local?: () => Response; key?: () => Response; putStatus?: number; restartRequired?: boolean; view?: SettingsView } = {}) {
  const reqs: Req[] = [];
  let view: SettingsView = opts.view ?? sampleView();
  const fetchFn: SettingsApiDeps["fetchFn"] = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    reqs.push({ method, path: u.pathname + u.search, body, auth: (init?.headers as Record<string, string>)["Authorization"] ?? null });
    if (u.pathname === "/settings/local-models") return (opts.local ?? (() => json(200, { reachable: true, models: ["llama3.2:3b", "qwen3:8b"] })))();
    if (u.pathname === "/settings/key") return (opts.key ?? (() => json(200, view)))();
    if (method === "PUT") {
      if (opts.putStatus === 400) return json(400, { error: "invalid", issues: ["models.brain: bad"] });
      view = { ...view, settings: body as EngineSettings, status: { ...view.status, restartRequired: opts.restartRequired ?? false } };
      return json(200, view);
    }
    return json(200, view);
  };
  return { reqs, api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 }, current: () => view };
}

const nothingChosen = (v: SettingsView = sampleView()): SettingsView => {
  v.status.keys = v.status.keys.map((k) => ({ ...k, state: "missing" as const }));
  v.status.running.brain = { ref: null, error: "no key" };
  return v;
};

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

let setup: ProviderSetup | null = null;
let host: HTMLElement;
afterEach(() => {
  setup?.destroy();
  setup = null;
  host?.remove();
});

function mount(api: SettingsApiDeps, done: SetupResult[] = [], embedded = false) {
  host = document.createElement("section");
  document.body.appendChild(host);
  setup = mountProviderSetup(host, { api, embedded, onDone: (r) => done.push(r) });
  return done;
}

const click = async (sel: string) => {
  const b = host.querySelector<HTMLButtonElement>(sel);
  if (!b) throw new Error(`no ${sel}`);
  b.click();
  await flush();
};

const open = async (choice: string): Promise<void> => {
  expect(setup!.open(choice)).toBe(true);
  await flush();
};

const rows = (): string[] => [...host.querySelectorAll<HTMLElement>(".ml-row")].map((r) => r.dataset["model"] ?? "");
const pickRow = (id: string): Promise<void> => click(`.ml-row[data-model="${id}"]`);

test("the services there are: one ChatGPT, this Mac next to another server; inside ChatGPT the subscription is disabled while the engine marks it coming soon", async () => {
  const options = setupOptions(sampleView());
  expect(options.map((o) => [o.choice, o.disabled])).toEqual([["anthropic", false], ["chatgpt", false], ["local", false], ["custom", false]]);
  expect(options[1]?.ways?.map((w) => [w.choice, w.name, w.disabled])).toEqual([["chatgpt", "Subscription", true], ["openai", "API key", false]]);
  mount(fakeEngine().api);
  await flush();
  expect([setup!.open("chatgpt"), host.dataset["screen"]]).toEqual([false, "choose"]);
  expect([setup!.open("openai"), host.dataset["screen"]]).toEqual([true, "key"]);
});

test("first run: ChatGPT asks which way first, and Back returns there", async () => {
  mount(fakeEngine().api, [], true);
  await flush();
  expect(setup!.open("chatgpt")).toBe(true);
  const ways = [...host.querySelectorAll<HTMLButtonElement>("[data-choice]")];
  expect(ways.map((c) => [c.dataset["choice"], c.querySelector(".qs-choice-title")?.textContent, c.disabled])).toEqual([["chatgpt", "Subscription", true], ["openai", "API key", false]]);
  await click('[data-choice="chatgpt"]');
  expect(host.dataset["screen"]).toBe("ways");
  await click('[data-choice="openai"]');
  expect(host.dataset["screen"]).toBe("key");
  expect([setup!.back(), host.dataset["screen"]]).toEqual([true, "ways"]);
});

test("ChatGPT sign-in, when the engine offers it: shows the Terminal command, then points the roles at chatgpt", async () => {
  const e = fakeEngine();
  const base = e.api.fetchFn;
  const api = {
    ...e.api,
    fetchFn: async (u: string, i?: RequestInit) => {
      const res = await base(u, i);
      if (new URL(u).pathname !== "/settings" || (i?.method ?? "GET") !== "GET") return res;
      const v = (await res.json()) as SettingsView;
      v.catalog.providers = v.catalog.providers.map((p) =>
        p.vendor === "chatgpt" ? { vendor: "chatgpt", label: "Sign in with ChatGPT (your plan)", connection: "sign-in" as const, suggestedModels: ["gpt-x"] } : p,
      );
      return json(200, v);
    },
  };
  const done = mount(api);
  await flush();
  await open("chatgpt");
  expect(host.querySelector("code")?.textContent).toBe(CHATGPT_SIGN_IN);
  await click('[data-action="use-chatgpt"]');
  const put = e.reqs.find((r) => r.method === "PUT")!.body as EngineSettings;
  expect(put.models).toEqual({ brain: "chatgpt:gpt-x", fast: "chatgpt:gpt-x", memory: null });
  expect(done[0]?.choice).toBe("chatgpt");
  expect(host.querySelector('[data-note="done"]')?.textContent).toBe("✓ Engine thinks with ChatGPT (your plan).");
});

test("local: lists pulled models; using one points every role at it and turns the real agent on", async () => {
  const e = fakeEngine();
  const done = mount(e.api);
  await open("local");
  expect(e.reqs.some((r) => r.path === "/settings/local-models?endpoint=ollama" && r.auth === "Bearer TOK")).toBe(true);
  expect(rows()).toEqual(["llama3.2:3b@ollama", "qwen3:8b@ollama"]);
  await pickRow("qwen3:8b@ollama");
  await click('[data-action="use-local"]');
  const put = e.reqs.find((r) => r.method === "PUT")!.body as EngineSettings;
  expect(put.agent).toBe("llm");
  expect(put.models).toEqual({ brain: "openai-compat:qwen3:8b@ollama", fast: "openai-compat:qwen3:8b@ollama", memory: null });
  expect(put.voice).toEqual(sampleView().settings.voice);
  expect(host.querySelector('[data-note="done"]')?.textContent).toBe("✓ Engine thinks with On this Mac: qwen3:8b.");
  expect(host.querySelector('[data-note="live"]')?.textContent).toBe("In use now, no restart needed.");
  expect(host.textContent).not.toContain("quit it");
  expect(done).toEqual([{ choice: "local", brain: "openai-compat:qwen3:8b@ollama", restartRequired: false }]);
});

test("local: if the engine reports the change is not in use yet, the card says how to restart", async () => {
  const e = fakeEngine({ restartRequired: true });
  mount(e.api);
  await open("local");
  await pickRow("qwen3:8b@ollama");
  await click('[data-action="use-local"]');
  expect(host.querySelector('[data-note="live"]')).toBeNull();
  expect(host.textContent).toContain("quit it from the menu bar icon and open it again");
});

test("local: Ollama not running → install hint and Check again; no models → the pull command", async () => {
  let reply = json(200, { reachable: false, reason: "unreachable" });
  const e = fakeEngine({ local: () => reply });
  mount(e.api);
  await open("local");
  expect(host.querySelector('[data-note="local"]')?.textContent).toContain("Ollama is not running");
  reply = json(200, { reachable: true, models: [] });
  await click('[data-action="recheck"]');
  expect(host.querySelector("code")?.textContent).toBe(LOCAL_SUGGESTED_PULL);
  expect(e.reqs.some((r) => r.method === "PUT")).toBe(false);
});

test("Claude key: stored through the Keychain route, input cleared, and with no model chosen yet Claude starts thinking", async () => {
  const e = fakeEngine({ view: nothingChosen() });
  const done = mount(e.api);
  await open("anthropic");
  const input = host.querySelector<HTMLInputElement>('[name="setup-key"]')!;
  expect(input.type).toBe("password");
  input.value = "  sk-ant-test-not-a-key  ";
  await click('[data-action="save-key"]');
  const key = e.reqs.find((r) => r.path === "/settings/key")!;
  expect(key.body).toEqual({ provider: "anthropic", value: "sk-ant-test-not-a-key" });
  expect(input.value).toBe("");
  const put = e.reqs.find((r) => r.method === "PUT")!.body as EngineSettings;
  expect(put.agent).toBe("llm");
  expect(put.models).toEqual({ brain: "anthropic:claude-sonnet-4-6", fast: "anthropic:claude-sonnet-4-6", memory: null });
  expect(done[0]?.choice).toBe("anthropic");
  expect(host.textContent).not.toContain("sk-ant-test");
});

test("a second service: its key is stored, and the model in use stays", async () => {
  const e = fakeEngine({ view: withExtraKeyProvider() });
  const done = mount(e.api);
  await flush();
  await open("google");
  host.querySelector<HTMLInputElement>('[name="setup-key"]')!.value = "k-1";
  await click('[data-action="save-key"]');
  expect(e.reqs.find((r) => r.path === "/settings/key")?.body).toEqual({ provider: "google", value: "k-1" });
  expect(e.reqs.some((r) => r.method === "PUT")).toBe(false);
  expect([host.dataset["screen"], done]).toEqual(["choose", [{ choice: "google", brain: null, restartRequired: false }]]);
});

test("first run: a key already in the Keychain asks for no other; nothing is pasted or sent to the key route", async () => {
  const e = fakeEngine();
  const done = mount(e.api, [], true);
  await flush();
  setup!.open("anthropic");
  await flush();
  expect([host.dataset["screen"], host.querySelector('[name="setup-key"]') === null]).toEqual(["remote", true]);
  expect(setup!.submit()).toBe(true);
  await flush();
  expect(e.reqs.some((r) => r.path === "/settings/key")).toBe(false);
  const put = e.reqs.find((r) => r.method === "PUT")!.body as EngineSettings;
  expect(put.agent).toBe("llm");
  expect(put.models).toEqual({ brain: null, fast: null, memory: null });
  expect(done[0]?.choice).toBe("anthropic");
});

test.each([["no key yet", "openai", "Connect"], ["a key is there", "anthropic", "Save key"]])("%s: one field and one button to save it", async (_name, choice, label) => {
  mount(fakeEngine().api);
  await flush();
  await open(choice);
  expect([host.querySelectorAll("input").length, [...host.querySelectorAll("button")].map((b) => b.textContent)]).toEqual([1, [label]]);
});

test("a key the Keychain refuses is reported and nothing is saved; an empty key is not sent", async () => {
  const e = fakeEngine({ key: () => json(422, { error: "not_stored", detail: "the Keychain did not accept the key" }) });
  mount(e.api);
  await open("openai");
  await click('[data-action="save-key"]');
  expect(host.querySelector('[data-note="key"]')?.textContent).toBe("Paste a key first.");
  expect(e.reqs.some((r) => r.path === "/settings/key")).toBe(false);
  host.querySelector<HTMLInputElement>('[name="setup-key"]')!.value = "sk-test-not-a-key";
  await click('[data-action="save-key"]');
  expect(host.querySelector('[data-note="key"]')?.textContent).toBe("the Keychain did not accept the key");
  expect(e.reqs.some((r) => r.method === "PUT")).toBe(false);
});

test("the engine's validation error is shown", async () => {
  const e = fakeEngine({ putStatus: 400 });
  mount(e.api);
  await open("local");
  await click('[data-action="use-local"]');
  expect(host.textContent).toContain("models.brain: bad");
});

test("rolesFor: OpenAI uses its first suggested model; unknown vendor list gives null", () => {
  const providers = [{ vendor: "openai", label: "OpenAI", connection: "api-key" as const, suggestedModels: ["gpt-a", "gpt-b"] }];
  expect(rolesFor("openai", providers)).toEqual({ brain: "openai:gpt-a", fast: "openai:gpt-a", memory: null });
  expect(rolesFor("openai", [])).toEqual({ brain: null, fast: null, memory: null });
});

test("OpenAI with no suggested model is an error, never a silent switch to Claude", async () => {
  const e = fakeEngine({ view: nothingChosen() });
  const base = e.api.fetchFn;
  const api = {
    ...e.api,
    fetchFn: async (u: string, i?: RequestInit) => {
      const res = await base(u, i);
      if (new URL(u).pathname !== "/settings" || (i?.method ?? "GET") !== "GET") return res;
      const v = (await res.json()) as SettingsView;
      v.catalog.providers = v.catalog.providers.filter((p) => p.vendor !== "openai");
      return json(200, v);
    },
  };
  mount(api);
  await open("openai");
  host.querySelector<HTMLInputElement>('[name="setup-key"]')!.value = "sk-test-not-a-key";
  await click('[data-action="save-key"]');
  expect(host.textContent).toContain("offers no model for this choice");
  expect(e.reqs.some((r) => r.method === "PUT")).toBe(false);
});

test("model ids that cannot form a ref are not offered", async () => {
  const e = fakeEngine({ local: () => json(200, { reachable: true, models: ["ok:1b", "bad@x", "has space"] }) });
  mount(e.api);
  await open("local");
  expect(rows()).toEqual(["ok:1b@ollama"]);
});

test("when every local model name is unusable, the card says so instead of suggesting a pull", async () => {
  const e = fakeEngine({ local: () => json(200, { reachable: true, models: ["bad@x", "é"] }) });
  mount(e.api);
  await open("local");
  expect(host.querySelector('[data-note="local"]')?.textContent).toContain("names Engine can't use");
  expect(host.querySelector("code")).toBeNull();
});

test("reset while saving is ignored, so a second write cannot start", async () => {
  let releasePut: (() => void) | null = null;
  const e = fakeEngine();
  const base = e.api.fetchFn;
  const api = {
    ...e.api,
    fetchFn: async (u: string, i?: RequestInit) => {
      if ((i?.method ?? "GET") === "PUT") await new Promise<void>((r) => (releasePut = r));
      return base(u, i);
    },
  };
  const done = mount(api);
  await open("local");
  await click('[data-action="use-local"]');
  expect(host.dataset["screen"]).toBe("working");
  setup!.reset();
  expect(host.dataset["screen"]).toBe("working");
  releasePut!();
  await flush();
  expect(host.dataset["screen"]).toBe("done");
  expect(done.length).toBe(1);
});

test("currentChoice maps the settings to the way of thinking in use (mirrors rolesFor)", () => {
  const llm = (brain: string | null) => ({ agent: "llm" as const, models: { brain, fast: brain, memory: null } });
  expect(currentChoice(llm(null))).toBe("anthropic");
  expect(currentChoice({ ...llm(null), models: rolesFor("anthropic", []) })).toBe("anthropic");
  expect(currentChoice(llm("openai-compat:qwen3:8b@ollama"))).toBe("local");
  expect(currentChoice(llm("openai-compat:llama@groq"))).toBeNull();
  expect(currentChoice(llm("anthropic:claude-sonnet-4-6"))).toBe("anthropic");
  expect(currentChoice(llm("openai:gpt-5"))).toBe("openai");
  expect(currentChoice(llm("chatgpt:gpt-5"))).toBe("chatgpt");
  expect(currentChoice(llm("google:gemini"))).toBeNull();
  expect(currentChoice({ agent: "mock", models: { brain: null, fast: null, memory: null } })).toBeNull();
  expect(currentChoice({ agent: "default", models: { brain: "openai:gpt-5", fast: null, memory: null } })).toBe("openai");
  expect(currentChoice({ agent: "default", models: { brain: null, fast: null, memory: null } })).toBe("anthropic");
});

test("after a choice is applied Change opens it again, and see() follows an edit made elsewhere", async () => {
  const e = fakeEngine();
  mount(e.api);
  await flush();
  await open("local");
  await click('[data-action="use-local"]');
  expect(setup!.modelName()).toBe("llama3.2:3b");
  [...host.querySelectorAll("button")].find((b) => b.textContent === "Change")!.click();
  await flush();
  expect([host.dataset["screen"], host.querySelector<HTMLElement>('.ml-row[aria-checked="true"]')?.dataset["model"]]).toEqual(["local", "llama3.2:3b@ollama"]);
  setup!.see({ ...e.current(), settings: { ...e.current().settings, models: { brain: "openai-compat:qwen3:8b@ollama", fast: null, memory: null } } });
  await open("local");
  expect(host.querySelector<HTMLElement>('.ml-row[aria-checked="true"]')?.dataset["model"]).toBe("qwen3:8b@ollama");
});

test("one service at a time is in use", () => {
  const v = sampleView();
  v.settings = { ...v.settings, agent: "llm", models: { brain: "anthropic:claude-sonnet-4-6", fast: null, memory: null } };
  expect(setupOptions(v).filter((o) => o.inUse).map((o) => o.choice)).toEqual(["anthropic"]);
});

test("a setting changed elsewhere between the card's read and its write is kept (stale write refused, redone)", async () => {
  const e = revisioned();
  const base = e.fetchFn;
  const fetchFn: SettingsApiDeps["fetchFn"] = (url, init) =>
    new URL(url).pathname === "/settings/local-models"
      ? Promise.resolve(json(200, { reachable: true, models: ["qwen3:8b"] }))
      : base(url, init);
  const done = mount({ fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 });
  await open("local");
  let once = true;
  e.hooks.beforePut = () => {
    if (!once) return;
    once = false;
    e.set({ ...e.get(), presence: { ...e.get().presence, mode: "voice-only" } });
  };
  await click('[data-action="use-local"]');
  await flush();
  expect(e.puts.map((p) => p.status)).toEqual([412, 200]);
  expect(e.get().models.brain).toBe("openai-compat:qwen3:8b@ollama");
  expect(e.get().agent).toBe("llm");
  expect(e.get().presence.mode).toBe("voice-only");
  expect(done).toEqual([{ choice: "local", brain: "openai-compat:qwen3:8b@ollama", restartRequired: false }]);
});

function withExtraKeyProvider(): SettingsView {
  const v = sampleView();
  v.catalog.providers.push({ vendor: "google", label: "Google (Gemini)", name: "Gemini", connection: "api-key", keyProvider: "google", keyHelp: "keys.example → API keys", suggestedModels: ["gem-1"] });
  return v;
}

test("a key provider the catalogue lists beyond the fixed two is a service of its own, with a key screen and roles", async () => {
  const e = fakeEngine({ view: nothingChosen(withExtraKeyProvider()) });
  const done = mount(e.api);
  await flush();
  const options = setupOptions(e.current());
  expect(options.map((o) => o.choice)).toEqual(["anthropic", "chatgpt", "google", "local", "custom"]);
  expect(options.find((o) => o.choice === "google")?.name).toBe("Gemini");
  await open("google");
  expect(host.querySelector(".hint")?.textContent).toBe("Create a key at keys.example → API keys. It is stored in your macOS Keychain, never in a file.");
  host.querySelector<HTMLInputElement>('input[name="setup-key"]')!.value = "k-1";
  await click('[data-action="save-key"]');
  expect(e.reqs.find((r) => r.path === "/settings/key")?.body).toEqual({ provider: "google", value: "k-1" });
  const put = e.reqs.find((r) => r.method === "PUT")!.body as EngineSettings;
  expect(put.models).toEqual({ brain: "google:gem-1", fast: "google:gem-1", memory: null });
  expect(done).toEqual([{ choice: "google", brain: "google:gem-1", restartRequired: false }]);
  expect(host.textContent).toContain("Gemini");
  expect(currentChoice(e.current().settings, e.current().catalog.providers)).toBe("google");
});

test("a vendor the catalogue does not list as a key provider is no choice", () => {
  const v = sampleView();
  v.settings.models = { brain: "google:gem-1", fast: null, memory: null };
  expect(currentChoice(v.settings, v.catalog.providers)).toBeNull();
});

function withServerProvider(): SettingsView {
  const v = sampleView();
  v.catalog.providers.push({
    vendor: "openai-compat",
    label: "Router (one key, many models)",
    name: "Router",
    connection: "api-key",
    keyProvider: "compat:router",
    endpoint: { name: "router", baseUrl: "https://router.example/api/v1", profile: "generic" },
    suggestedModels: ["maker/model-1"],
  });
  return v;
}

test("a key provider reached through a server: the server is added first, then the key is stored, then the roles point at it", async () => {
  const e = fakeEngine({ view: nothingChosen(withServerProvider()) });
  const done = mount(e.api);
  await flush();
  await open("compat:router");
  host.querySelector<HTMLInputElement>('input[name="setup-key"]')!.value = "k-2";
  await click('[data-action="save-key"]');
  await flush();
  const writes = e.reqs.filter((r) => r.method === "PUT" || r.path === "/settings/key");
  expect(writes.map((r) => r.path)).toEqual(["/settings", "/settings/key", "/settings"]);
  const first = writes[0]!.body as EngineSettings;
  expect(first.endpoints["router"]).toEqual({ baseUrl: "https://router.example/api/v1", profile: "generic" });
  expect(first.models).toEqual(sampleView().settings.models);
  expect(writes[1]!.body).toEqual({ provider: "compat:router", value: "k-2", address: "https://router.example/api/v1" });
  const ref = "openai-compat:maker/model-1@router";
  expect((writes[2]!.body as EngineSettings).models).toEqual({ brain: ref, fast: ref, memory: null });
  expect(done).toEqual([{ choice: "compat:router", brain: ref, restartRequired: false }]);
  expect(currentChoice(e.current().settings, e.current().catalog.providers)).toBe("compat:router");
});

test("a server name already taken by another address is never overwritten, and no key is sent there", async () => {
  const v = withServerProvider();
  v.settings.endpoints["router"] = { baseUrl: "https://elsewhere.example/v1", profile: "generic" };
  const e = fakeEngine({ view: v });
  mount(e.api);
  await flush();
  await open("compat:router");
  host.querySelector<HTMLInputElement>('input[name="setup-key"]')!.value = "k-3";
  await click('[data-action="save-key"]');
  expect(e.reqs.some((r) => r.method === "PUT" || r.path === "/settings/key")).toBe(false);
  expect(host.querySelector(".error")?.textContent).toContain("already have a server with this name");
});

const typeInto = (name: string, value: string): void => {
  const i = host.querySelector<HTMLInputElement>(`input[name="${name}"]`);
  if (!i) throw new Error(`no input ${name}`);
  i.value = value;
};

test("Other: a server online with a key and tools on; the warning shows only while tools are on; server, then key, then roles", async () => {
  const e = fakeEngine();
  const done = mount(e.api);
  await flush();
  await open("custom");
  const tools = host.querySelector<HTMLInputElement>('input[name="custom-tools"]')!;
  const warning = host.querySelector<HTMLElement>('[data-note="tools-warning"]')!;
  expect(tools.checked).toBe(false);
  expect(warning.hidden).toBe(true);
  tools.checked = true;
  tools.dispatchEvent(new window.Event("change"));
  expect(warning.hidden).toBe(false);
  expect(warning.textContent).toContain("Memory it asks for and connector results are sent to this server");
  typeInto("custom-url", "https://llm.example.net/v1");
  typeInto("custom-model", "big-model-7b");
  typeInto("custom-key", "sk-other-1");
  await click('[data-action="use-custom"]');
  await flush();
  const writes = e.reqs.filter((r) => r.method !== "GET");
  expect(writes.map((r) => `${r.method} ${r.path}`)).toEqual(["PUT /settings", "POST /settings/key", "PUT /settings"]);
  expect((writes[0]!.body as EngineSettings).endpoints["custom"]).toEqual({ baseUrl: "https://llm.example.net/v1", profile: "generic", tools: true });
  expect(writes[1]!.body).toEqual({ provider: "compat:custom", value: "sk-other-1", address: "https://llm.example.net/v1" });
  const ref = "openai-compat:big-model-7b@custom";
  expect((writes[2]!.body as EngineSettings).models).toEqual({ brain: ref, fast: ref, memory: null });
  expect((writes[2]!.body as EngineSettings).agent).toBe("llm");
  expect(done.at(-1)).toMatchObject({ choice: "custom", brain: ref });
  expect(host.querySelector('[data-note="done"]')?.textContent).toBe("✓ Engine thinks with big-model-7b on your server.");
  expect(currentChoice(e.current().settings)).toBe("custom");
});

test("Other: the key leaves its input as soon as the form is submitted", async () => {
  const e = fakeEngine();
  mount(e.api);
  await flush();
  await open("custom");
  typeInto("custom-url", "https://llm.example.net/v1");
  typeInto("custom-model", "big-model-7b");
  const typed = ["other", "server", "key"].join("-");
  typeInto("custom-key", typed);
  const input = host.querySelector<HTMLInputElement>('input[name="custom-key"]')!;
  await click('[data-action="use-custom"]');
  expect(e.reqs.find((r) => r.path === "/settings/key")?.body).toEqual({ provider: "compat:custom", value: typed, address: "https://llm.example.net/v1" });
  expect(input.value).toBe("");
});

test("Other: a server outside this Mac without a key is refused before anything is written; the typed fields stay", async () => {
  const e = fakeEngine();
  mount(e.api);
  await flush();
  await open("custom");
  typeInto("custom-url", "https://llm.example.net/v1");
  typeInto("custom-model", "big-model-7b");
  await click('[data-action="use-custom"]');
  expect(e.reqs.filter((r) => r.method !== "GET")).toEqual([]);
  expect(host.querySelector('[data-note="custom"]')?.textContent).toBe("A server outside this Mac needs a key.");
  expect(host.querySelector<HTMLInputElement>('input[name="custom-url"]')!.value).toBe("https://llm.example.net/v1");
  expect(host.querySelector<HTMLInputElement>('input[name="custom-model"]')!.value).toBe("big-model-7b");
});

test("Other: a server on this Mac needs no key, and tools stay off unless ticked", async () => {
  const e = fakeEngine();
  mount(e.api);
  await flush();
  await open("custom");
  typeInto("custom-url", "http://127.0.0.1:1234/v1");
  typeInto("custom-model", "qwen3-8b");
  await click('[data-action="use-custom"]');
  expect(e.reqs.some((r) => r.path === "/settings/key")).toBe(false);
  expect(e.current().settings.endpoints["custom"]).toEqual({ baseUrl: "http://127.0.0.1:1234/v1", profile: "generic", tools: false });
  expect(e.current().settings.models.brain).toBe("openai-compat:qwen3-8b@custom");
});

test("Other: a model id the Engine cannot use is refused with a hint", async () => {
  const e = fakeEngine();
  mount(e.api);
  await flush();
  await open("custom");
  typeInto("custom-url", "http://127.0.0.1:1234/v1");
  typeInto("custom-model", "bad model");
  await click('[data-action="use-custom"]');
  expect(e.reqs.filter((r) => r.method !== "GET")).toEqual([]);
  expect(host.querySelector('[data-note="custom"]')?.textContent).toContain("model's id");
});

test("Other: an address the Engine refuses shows its reason and stores no key", async () => {
  const e = fakeEngine({ putStatus: 400 });
  mount(e.api);
  await flush();
  await open("custom");
  typeInto("custom-url", "http://llm.example.net/v1");
  typeInto("custom-model", "m");
  typeInto("custom-key", "sk-x");
  await click('[data-action="use-custom"]');
  expect(e.reqs.some((r) => r.path === "/settings/key")).toBe(false);
  expect(host.querySelector('[data-note="custom"]')?.textContent).toBe("models.brain: bad");
  expect(host.querySelector<HTMLInputElement>('input[name="custom-key"]')!.value).toBe("");
});

test("Other: a saved server is shown filled in, and the service reads in use", async () => {
  const start = sampleView();
  start.settings.endpoints["custom"] = { baseUrl: "https://llm.example.net/v1", profile: "generic", tools: true };
  start.settings.agent = "llm";
  start.settings.models = { brain: "openai-compat:m-2@custom", fast: null, memory: null };
  const e = fakeEngine({ view: start });
  mount(e.api);
  await flush();
  expect(setupOptions(start).find((o) => o.choice === "custom")?.inUse).toBe(true);
  await open("custom");
  expect(host.querySelector<HTMLInputElement>('input[name="custom-url"]')!.value).toBe("https://llm.example.net/v1");
  expect(host.querySelector<HTMLInputElement>('input[name="custom-model"]')!.value).toBe("m-2");
  expect(host.querySelector<HTMLInputElement>('input[name="custom-tools"]')!.checked).toBe(true);
  expect(host.querySelector<HTMLElement>('[data-note="tools-warning"]')!.hidden).toBe(false);
});

const twoServers = (): SettingsView => {
  const v = sampleView();
  v.catalog.localServers = [
    { name: "ollama", label: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", profile: "ollama" },
    { name: "lmstudio", label: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", profile: "generic" },
  ];
  return v;
};

function perServer(view: SettingsView, answers: Record<string, unknown>) {
  const e = fakeEngine({ view });
  const base = e.api.fetchFn;
  const api = {
    ...e.api,
    fetchFn: async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      if (u.pathname !== "/settings/local-models") return base(url, init);
      e.reqs.push({ method: "GET", path: u.pathname + u.search, body: undefined, auth: null });
      return json(200, answers[u.searchParams.get("endpoint") ?? ""] ?? { reachable: false, reason: "unknown_endpoint" });
    },
  };
  return { ...e, api };
}

test("local: asks every server on this Mac; a model from LM Studio saves its server and points the roles at it", async () => {
  const e = perServer(twoServers(), { ollama: { reachable: false, reason: "unreachable" }, lmstudio: { reachable: true, models: ["qwen-7b"] } });
  const done = mount(e.api);
  await flush();
  await open("local");
  expect(e.reqs.filter((r) => r.path.startsWith("/settings/local-models")).map((r) => r.path).sort()).toEqual([
    "/settings/local-models?endpoint=lmstudio",
    "/settings/local-models?endpoint=ollama",
  ]);
  expect(host.querySelector(".hint")?.textContent).toBe("LM Studio is running. Pick a model; Engine uses it for everything.");
  expect(host.querySelector(".ml-facts")).toBeNull();
  await click('[data-action="use-local"]');
  const s = e.current().settings;
  expect(s.endpoints["lmstudio"]).toEqual({ baseUrl: "http://127.0.0.1:1234/v1", profile: "generic" });
  expect(s.endpoints["ollama"]).toEqual({ baseUrl: "http://127.0.0.1:11434/v1", profile: "ollama" });
  expect(s.models.brain).toBe("openai-compat:qwen-7b@lmstudio");
  expect(done.at(-1)).toMatchObject({ choice: "local", brain: "openai-compat:qwen-7b@lmstudio" });
  expect(currentChoice(s, [], twoServers().catalog.localServers)).toBe("local");
});

test("local: models on two servers name their server, and the pick keeps its server", async () => {
  const e = perServer(twoServers(), { ollama: { reachable: true, models: ["gemma:4b"] }, lmstudio: { reachable: true, models: ["qwen-7b"] } });
  mount(e.api);
  await flush();
  await open("local");
  expect([...host.querySelectorAll(".ml-row")].map((r) => [r.querySelector(".ml-name")?.textContent, r.querySelector(".ml-facts")?.textContent])).toEqual([["gemma:4b", "Ollama"], ["qwen-7b", "LM Studio"]]);
  expect(host.querySelector(".hint")?.textContent).toBe("Ollama and LM Studio are running. Pick a model; Engine uses it for everything.");
  await pickRow("qwen-7b@lmstudio");
  await click('[data-action="use-local"]');
  expect(e.current().settings.models.brain).toBe("openai-compat:qwen-7b@lmstudio");
});

test("local: when no app is running the card names every server it looked for", async () => {
  const e = perServer(twoServers(), { ollama: { reachable: false, reason: "unreachable" }, lmstudio: { reachable: false, reason: "unreachable" } });
  mount(e.api);
  await flush();
  await open("local");
  expect(host.querySelector('[data-note="local"]')?.textContent).toBe("No model app is running on this Mac. Engine looked for Ollama or LM Studio: open one, then check again.");
  expect(e.reqs.some((r) => r.method === "PUT")).toBe(false);
});

test("local: Ollama running with nothing pulled while LM Studio is off shows the pull command", async () => {
  const e = perServer(twoServers(), { ollama: { reachable: true, models: [] }, lmstudio: { reachable: false, reason: "unreachable" } });
  mount(e.api);
  await flush();
  await open("local");
  expect(host.querySelector('[data-note="local"]')?.textContent).toBe("Ollama is running but has no models yet. In Terminal, run:");
  expect(host.querySelector("code")?.textContent).toBe(LOCAL_SUGGESTED_PULL);
});

const withEngine = (): SettingsView => {
  const v = twoServers();
  v.catalog.localServers = [{ name: "engine", label: "Engine", baseUrl: "http://127.0.0.1:47781/v1", profile: "generic", tools: true }, ...(v.catalog.localServers ?? [])];
  return v;
};

function withEngineModels(answers: Record<string, unknown>) {
  const e = perServer(withEngine(), answers);
  const base = e.api.fetchFn;
  const engineModels = {
    canDownload: true,
    inUse: [],
    server: "engine",
    models: [{ id: "small", name: "Small model", file: "small.gguf", url: "https://example.test/small.gguf", bytes: 4e9, sha256: "0".repeat(64), licence: "Apache-2.0", licenceUrl: "https://example.test/l", recommended: true, note: "Quick." }],
    states: { small: { state: "missing", bytes: 0 } },
  };
  const api = { ...e.api, fetchFn: async (url: string, init?: RequestInit) => (new URL(url).pathname === "/settings/engine-models" ? json(200, engineModels) : base(url, init)) };
  return { ...e, api };
}

test("local: no model app running and nothing in Engine yet → the problem names the apps, and Engine's models are offered below", async () => {
  const e = withEngineModels({ engine: { reachable: true, models: [] }, ollama: { reachable: false, reason: "unreachable" }, lmstudio: { reachable: false, reason: "unreachable" } });
  mount(e.api);
  await flush();
  await open("local");
  await flush();
  expect(host.querySelector('[data-note="local"]')?.textContent).toBe("No model app is running on this Mac. Engine looked for Ollama or LM Studio: open one, then check again.");
  expect(host.querySelector('[data-panel="engine-models"] [data-model="small"] [data-action="engine-download"]')?.textContent).toBe("Download");
});

test("local: a model already in Engine is picked like any other and saves Engine's server with tools on", async () => {
  const e = withEngineModels({ engine: { reachable: true, models: ["small"] }, ollama: { reachable: false, reason: "unreachable" }, lmstudio: { reachable: false, reason: "unreachable" } });
  mount(e.api);
  await flush();
  await open("local");
  expect(host.querySelector(".hint")?.textContent).toBe("Engine is running. Pick a model; Engine uses it for everything.");
  await click('[data-action="use-local"]');
  const s = e.current().settings;
  expect(s.endpoints["engine"]).toEqual({ baseUrl: "http://127.0.0.1:47781/v1", profile: "generic", tools: true });
  expect(s.models.brain).toBe("openai-compat:small@engine");
});

const withRemote = (): SettingsView => {
  const v = sampleView();
  v.catalog.providers = [
    ...v.catalog.providers,
    { vendor: "openai-compat", label: "Router", name: "Router", connection: "api-key", keyProvider: "compat:router", endpoint: { name: "router", baseUrl: "https://router.example/api/v1", profile: "generic" }, suggestedModels: ["lab/big", "lab/small"] } as SettingsView["catalog"]["providers"][number],
  ];
  return v;
};

function remoteEngine(list: unknown, view = withRemote()) {
  const e = fakeEngine({ view });
  const base = e.api.fetchFn;
  const api = {
    ...e.api,
    fetchFn: async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      if (u.pathname !== "/settings/remote-models") return base(url, init);
      e.reqs.push({ method: "GET", path: u.pathname + u.search, body: undefined, auth: null });
      return json(200, list);
    },
  };
  return { ...e, api };
}

const remoteList = { reachable: true, models: [{ id: "other/free-one", name: "Free one", free: true }, { id: "lab/small", name: "Small", free: false }, { id: "lab/big", name: "Big", free: false }] };

async function keyFor(e: ReturnType<typeof remoteEngine>, choice = "compat:router", embedded = true) {
  mount(e.api, [], embedded);
  await flush();
  setup!.open(choice);
  await flush();
  host.querySelector<HTMLInputElement>('input[name="setup-key"]')!.value = "sk-test";
  setup!.submit();
  await flush();
  await flush();
}

test("remote server: after the key, its tool models are offered, suggested first; a suggested one is used as is", async () => {
  const e = remoteEngine(remoteList);
  await keyFor(e);
  expect(e.reqs.some((r) => r.path === "/settings/remote-models?endpoint=router")).toBe(true);
  expect([...host.querySelectorAll(".ml-group")].map((g) => g.textContent)).toEqual(["Suggested", "All models · 1"]);
  expect(rows()).toEqual(["lab/big", "lab/small", "other/free-one"]);
  expect(host.querySelector('[name="remote-tools"]')!.closest<HTMLElement>(".check")!.hidden).toBe(true);
  setup!.submit();
  await flush();
  const s = e.current().settings;
  expect(s.models.brain).toBe("openai-compat:lab/big@router");
  expect(s.endpoints["router"]).toEqual({ baseUrl: "https://router.example/api/v1", profile: "generic" });
});

test("remote server: another model gets tools only with the switch on, after the warning; a free one says it may keep data", async () => {
  const e = remoteEngine(remoteList);
  await keyFor(e);
  await pickRow("other/free-one");
  expect(host.querySelector('[name="remote-tools"]')!.closest<HTMLElement>(".check")!.hidden).toBe(false);
  expect(host.querySelector<HTMLElement>('[data-note="tools-warning"]')!.hidden).toBe(true);
  expect(host.querySelector<HTMLElement>('[data-note="free"]')!.hidden).toBe(false);
  const box = host.querySelector<HTMLInputElement>('[name="remote-tools"]')!;
  box.checked = true;
  box.dispatchEvent(new window.Event("change") as unknown as Event);
  expect(host.querySelector<HTMLElement>('[data-note="tools-warning"]')!.hidden).toBe(false);
  setup!.submit();
  await flush();
  const s = e.current().settings;
  expect(s.models.brain).toBe("openai-compat:other/free-one@router");
  expect(s.endpoints["router"]?.tools).toBe(true);
});

test("remote server: another model gets no tools while the switch is off", async () => {
  const e = remoteEngine(remoteList);
  await keyFor(e);
  await pickRow("other/free-one");
  expect(host.querySelector<HTMLInputElement>('[name="remote-tools"]')!.checked).toBe(false);
  setup!.submit();
  await flush();
  const s = e.current().settings;
  expect(s.models.brain).toBe("openai-compat:other/free-one@router");
  expect(s.endpoints["router"]?.tools).toBe(false);
});

test("remote server: when its list can't be had, the first suggestion is used", async () => {
  const e = remoteEngine({ reachable: false, reason: "unreachable" }, nothingChosen(withRemote()));
  await keyFor(e, "compat:router", false);
  expect(e.current().settings.models.brain).toBe("openai-compat:lab/big@router");
});

test("remote server: a model that could not be saved stays picked in the list, with the reason under it", async () => {
  const e = remoteEngine(remoteList);
  await keyFor(e);
  const base = e.api.fetchFn;
  e.api.fetchFn = (url, init) => (init?.method === "PUT" ? Promise.resolve(json(400, { error: "invalid", issues: ["models.brain: bad"] })) : base(url, init));
  setup!.destroy();
  setup = mountProviderSetup(host, { api: e.api, embedded: true });
  await flush();
  const v = e.current();
  v.status.keys = [...v.status.keys, { name: "ROUTER_KEY", label: "Router", provider: "compat:router", setCommand: "", state: "present" }];
  setup.refresh();
  await flush();
  setup.open("compat:router");
  await flush();
  await pickRow("other/free-one");
  expect(setup.submit()).toBe(true);
  await flush();
  expect(host.querySelector('[data-note="failed"]')?.textContent).toBe("models.brain: bad");
  expect(host.querySelector<HTMLElement>('.ml-row[aria-checked="true"]')?.dataset["model"]).toBe("other/free-one");
  expect(setup.canSubmit()).toBe(true);
});

const withOwnList = (): SettingsView => {
  const v = sampleView();
  v.catalog.providers = [...v.catalog.providers, { vendor: "xai", label: "xAI (Grok)", name: "Grok", connection: "api-key", keyProvider: "model:xai", suggestedModels: ["grok-4.7", "grok-4.3"], modelNames: { "grok-4.7": "Grok 4.7", "grok-4.3": "Grok 4.3" } }];
  return v;
};

test("a connection with a list of its own: after the key any of its models can be chosen, and no switch asks about tools", async () => {
  const e = remoteEngine({ reachable: true, models: [{ id: "grok-9", name: "grok-9", free: false, inPrice: 3, outPrice: 9 }, { id: "grok-4.7", name: "Grok 4.7", free: false, inPrice: 2, outPrice: 6 }] }, withOwnList());
  await keyFor(e, "model:xai");
  expect(e.reqs.filter((r) => r.path.startsWith("/settings/remote-models") || r.path === "/settings/key").map((r) => [r.path, r.body])).toStrictEqual([
    ["/settings/key", { provider: "model:xai", value: "sk-test" }],
    ["/settings/remote-models?provider=xai", undefined],
  ]);
  expect(rows()).toEqual(["grok-4.7", "grok-9"]);
  expect(host.textContent).toContain("Prices are per 1M tokens, as Grok lists them.");
  await pickRow("grok-9");
  expect(host.querySelector('[name="remote-tools"]')!.closest<HTMLElement>(".check")!.hidden).toBe(true);
  setup!.submit();
  await flush();
  const s = e.current().settings;
  expect(s.models).toEqual({ brain: "xai:grok-9", fast: "xai:grok-9", memory: null });
  expect(s.endpoints).toEqual(sampleView().settings.endpoints);
  expect(currentChoice(s, e.current().catalog.providers)).toBe("model:xai");
  expect(host.querySelector('[data-note="done"]')?.textContent).toBe("✓ Engine thinks with Grok.");
});

test("a connection with a list of its own: when the list can't be had, the first suggestion is used", async () => {
  const e = remoteEngine({ reachable: false, reason: "unreachable" }, nothingChosen(withOwnList()));
  await keyFor(e, "model:xai", false);
  expect(e.reqs.some((r) => r.path === "/settings/remote-models?provider=xai")).toBe(true);
  expect(e.current().settings.models.brain).toBe("xai:grok-4.7");
});

const withDataCondition = (): SettingsView => {
  const v = withOwnList();
  v.catalog.providers.unshift({ vendor: "google", label: "Google (Gemini)", name: "Gemini", connection: "api-key", keyProvider: "google", suggestedModels: ["g"] });
  v.catalog.providers.at(-1)!.dataCondition = { company: "xAI", setting: "Zero Data Retention", keptDays: 30, changeIn: "xAI Console", changeAt: "https://console.example/team" };
  return v;
};

test.each([["Settings", false], ["first run", true]])("where a key is typed in %s, a service with a data condition says so under the field, and no other does", async (_where, embedded) => {
  const e = fakeEngine({ view: withDataCondition() });
  host = document.createElement("section");
  document.body.appendChild(host);
  setup = mountProviderSetup(host, { api: e.api, embedded });
  setup.refresh();
  await flush();
  const notice = (): HTMLElement | null => host.querySelector('[data-note="data"]');
  setup.open("google");
  expect([host.dataset["screen"], notice() === null]).toEqual(["key", true]);
  setup.open("model:xai");
  expect(notice()?.textContent).toBe("xAI asks you not to send personal data unless Zero Data Retention is on. Engine checks this once the key is saved. About this setting");
  expect(host.querySelector('input[name="setup-key"]')!.compareDocumentPosition(notice()!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  notice()!.querySelector("button")!.click();
  await flush();
  expect(e.reqs.at(-1)).toMatchObject({ path: "/connectors/open-link", body: { url: "https://console.example/team" } });
});

test.each([
  ["it keeps requests", { reachable: true, models: [{ id: "grok-4.7", name: "Grok 4.7", free: false }], retention: "kept" }, "xAI keeps your requests for 30 days. Zero Data Retention is off, so leave personal data out. Turn it on in xAI Console"],
  ["it keeps none", { reachable: true, models: [{ id: "grok-4.7", name: "Grok 4.7", free: false }], retention: "not_kept" }, "Zero Data Retention is on: xAI doesn't save what you send."],
  ["the list does not say", { reachable: true, models: [{ id: "grok-4.7", name: "Grok 4.7", free: false }] }, "xAI asks you not to send personal data unless Zero Data Retention is on. About this setting"],
  ["the list can't be reached", { reachable: false, reason: "unreachable" }, "xAI asks you not to send personal data unless Zero Data Retention is on. About this setting"],
])("first run: once the key is saved, the model screen says what the service does with requests when %s", async (_name, reply, line) => {
  const e = remoteEngine(reply, withDataCondition());
  host = document.createElement("section");
  document.body.appendChild(host);
  setup = mountProviderSetup(host, { api: e.api, embedded: true });
  setup.refresh();
  await flush();
  setup.open("model:xai");
  host.querySelector<HTMLInputElement>('input[name="setup-key"]')!.value = "only a test";
  setup.submit();
  await flush();
  expect([host.dataset["screen"], host.querySelector('[data-note="data"]')?.textContent]).toEqual(["remote", line]);
});

test.each([["Settings", false], ["first run", true]])("%s: a key the service refuses leaves the person at the field, told why, and no model is chosen", async (_where, embedded) => {
  const view = withDataCondition();
  view.catalog.providers.at(-1)!.account = { company: "xAI", place: "xAI Console", keysAt: "https://console.example/keys" };
  const reply: Record<string, unknown> = { reachable: false, reason: "key_refused" };
  const e = remoteEngine(reply, view);
  const brain = e.current().settings.models.brain;
  host = document.createElement("section");
  document.body.appendChild(host);
  setup = mountProviderSetup(host, { api: e.api, embedded });
  setup.refresh();
  await flush();
  setup.open("model:xai");
  const save = async (): Promise<unknown[]> => {
    host.querySelector<HTMLInputElement>('input[name="setup-key"]')!.value = "only a test";
    setup!.submit();
    await flush();
    await flush();
    return [host.dataset["screen"], host.querySelector(".error")?.textContent, e.current().settings.models.brain];
  };
  expect(await save()).toEqual(["key", "xAI didn't accept this key. Create a new one, copy it whole and paste it here.", brain]);
  reply["otherKey"] = "Management Key";
  expect(await save()).toEqual(["key", "This is a Management Key, and Engine needs an API key. Create one under API keys and paste it here.", brain]);
});

test.each([["Settings", false], ["first run", true]])("%s: the key of a service whose list is not offered here is checked too; a good one goes on as before", async (_where, embedded) => {
  const view = nothingChosen(withDataCondition());
  view.catalog.providers.find((p) => p.keyProvider === "google")!.account = { company: "Google", place: "Google AI Studio", keysAt: "https://console.example/keys" };
  const reply: Record<string, unknown> = { reachable: false, reason: "key_refused" };
  const e = remoteEngine(reply, view);
  const brain = e.current().settings.models.brain;
  host = document.createElement("section");
  document.body.appendChild(host);
  setup = mountProviderSetup(host, { api: e.api, embedded });
  setup.refresh();
  await flush();
  setup.open("google");
  const save = async (): Promise<unknown> => {
    host.querySelector<HTMLInputElement>('input[name="setup-key"]')!.value = "only a test";
    setup!.submit();
    await flush();
    await flush();
    return host.dataset["screen"];
  };
  expect([await save(), host.querySelector(".error")?.textContent, e.current().settings.models.brain]).toEqual(["key", "Google didn't accept this key. Create a new one, copy it whole and paste it here.", brain]);
  expect(e.reqs.some((r) => r.path === "/settings/remote-models?provider=google")).toBe(true);
  Object.assign(reply, { reachable: true, reason: undefined, models: [{ id: "g-2", name: "G two", free: false }] });
  expect([await save(), host.textContent!.includes("G two")]).toEqual([embedded ? "remote" : "done", false]);
});

test("first run: a key with no credit goes on to the models, and the line says so", async () => {
  const view = withDataCondition();
  view.catalog.providers.at(-1)!.account = { company: "xAI", place: "xAI Console", keysAt: "https://console.example/keys", creditAt: "https://console.example/billing" };
  const e = remoteEngine({ reachable: false, reason: "no_credit" }, view);
  host = document.createElement("section");
  document.body.appendChild(host);
  setup = mountProviderSetup(host, { api: e.api, embedded: true });
  setup.refresh();
  await flush();
  setup.open("model:xai");
  host.querySelector<HTMLInputElement>('input[name="setup-key"]')!.value = "only a test";
  setup.submit();
  await flush();
  expect([host.dataset["screen"], host.querySelector('[data-note="data"]')?.textContent]).toEqual(["remote", "The key works, but your xAI account has no credit or reached its spending limit. Add credit in xAI Console"]);
});

test.each([
  ["the first suggestion its list has", ["grok-9", "grok-4.3"], "xai:grok-4.3"],
  ["no other when a model is chosen already", ["grok-4.7"], "google:g"],
])("Settings: a new key makes Engine think with %s", async (_name, ids, brain) => {
  const view = withDataCondition();
  const e = remoteEngine({ reachable: true, models: ids.map((id) => ({ id, name: id, free: false })) }, brain === "google:g" ? { ...view, settings: { ...view.settings, models: { brain, fast: brain, memory: null } } } : nothingChosen(view));
  await keyFor(e, "model:xai", false);
  expect(e.current().settings.models.brain).toBe(brain);
});

test("in Settings a list with none of the suggestions is offered to pick from, and the service's page keeps what is said about data", async () => {
  const e = remoteEngine({ reachable: true, models: [{ id: "grok-9", name: "Grok 9", free: false }], retention: "not_kept" }, nothingChosen(withDataCondition()));
  await keyFor(e, "model:xai", false);
  expect([host.dataset["screen"], host.querySelector('[data-note="data"]')]).toEqual(["remote", null]);
});

test("a new key is told at once, before a model is picked; a refused one is not", async () => {
  const changed: string[] = [];
  const save = async (api: SettingsApiDeps): Promise<void> => {
    host = document.createElement("section");
    document.body.appendChild(host);
    setup = mountProviderSetup(host, { api, onKeyChanged: (provider) => changed.push(provider) });
    await flush();
    setup.open("model:xai");
    host.querySelector<HTMLInputElement>('input[name="setup-key"]')!.value = "only a test";
    await click('[data-action="save-key"]');
    await flush();
  };
  await save(fakeEngine({ view: withDataCondition(), key: () => json(422, { detail: "no" }) }).api);
  expect([host.querySelector('.error')?.textContent, changed]).toEqual(["no", []]);
  setup!.destroy();
  host.remove();
  await save(remoteEngine(remoteList, withDataCondition()).api);
  expect([host.dataset["screen"], changed]).toEqual(["remote", ["model:xai"]]);
});

test("a provider whose key was never given is not in use, though the settings start out naming it", () => {
  const v = sampleView();
  v.settings.models = { brain: null, fast: null, memory: null };
  v.status.keys = v.status.keys.map((k) => ({ ...k, state: "missing" as const }));
  expect(setupOptions(v).filter((o) => o.inUse || o.ways?.some((w) => w.inUse) === true)).toEqual([]);
});

test("rolesFor: a model picked for Claude is saved by name; its first suggestion stays the default", () => {
  const providers = sampleView().catalog.providers.map((p) => (p.vendor === "anthropic" ? { ...p, suggestedModels: ["c-1", "c-2"] } : p));
  expect(rolesFor("anthropic", providers, "c-2")).toEqual({ brain: "anthropic:c-2", fast: "anthropic:c-2", memory: null });
  expect(rolesFor("anthropic", providers, "c-1")).toEqual({ brain: null, fast: null, memory: null });
});

test("starting to use this Mac adds its model to my models, keeps the one before, and leaves the memory choice alone", async () => {
  const view = sampleView();
  view.settings.agent = "llm";
  view.settings.models = { brain: null, fast: null, memory: "anthropic:claude-haiku-5-5" };
  const e = fakeEngine({ view });
  mount(e.api);
  await flush();
  await open("local");
  await click('[data-action="use-local"]');
  const put = e.reqs.find((r) => r.method === "PUT")!.body as EngineSettings;
  expect(put.myModels?.map((m) => m.ref)).toEqual(["anthropic:claude-sonnet-4-6", "openai-compat:llama3.2:3b@ollama"]);
  expect(put.models).toEqual({ brain: "openai-compat:llama3.2:3b@ollama", fast: "openai-compat:llama3.2:3b@ollama", memory: "anthropic:claude-haiku-5-5" });
});

test("another server whose key was refused gives the model still in use no tools", async () => {
  const view = sampleView();
  const old = "openai-compat:old@custom";
  view.settings.endpoints["custom"] = { baseUrl: "https://llm.example.net/v1", profile: "generic", tools: false };
  view.settings.models = { brain: old, fast: old, memory: null };
  const e = fakeEngine({ view, key: () => json(422, { detail: "refused" }) });
  mount(e.api);
  await flush();
  await open("custom");
  for (const [name, value] of [["custom-model", "new"], ["custom-key", "k-3"]] as const) host.querySelector<HTMLInputElement>(`input[name="${name}"]`)!.value = value;
  host.querySelector<HTMLInputElement>('input[name="custom-tools"]')!.checked = true;
  await click('[data-action="use-custom"]');
  await flush();
  expect(e.current().settings.models.brain).toBe(old);
  expect(e.current().settings.endpoints["custom"]?.tools).toBe(false);
});

test("a brain set up before with a key or with the subscription is in use under the one ChatGPT, on its own way", () => {
  for (const [brain, way] of [["openai:gpt-a", "openai"], ["chatgpt:gpt-a", "chatgpt"]] as const) {
    const v = sampleView();
    v.settings = { ...v.settings, agent: "llm", models: { brain, fast: brain, memory: null } };
    const used = setupOptions(v).filter((o) => o.inUse);
    expect(used.map((o) => o.choice)).toEqual(["chatgpt"]);
    expect(used[0]?.ways?.filter((w) => w.inUse).map((w) => w.choice)).toEqual([way]);
    expect(used[0]?.ways?.find((w) => w.choice === "chatgpt")?.note).toBe(way === "chatgpt" ? "Your ChatGPT plan" : "Soon");
  }
});

test("someone signed in to ChatGPT before can go back to the subscription", async () => {
  const v = sampleView();
  v.catalog.providers = v.catalog.providers.map((p) => (p.connection === "sign-in" ? { ...p, comingSoon: false } : p));
  v.settings = { ...v.settings, agent: "llm", models: { brain: "anthropic:claude-sonnet-4-6", fast: null, memory: null } };
  expect(setupOptions(v)[1]?.ways?.[0]).toMatchObject({ choice: "chatgpt", note: "Sign in with your ChatGPT plan", disabled: false });
  mount(fakeEngine({ view: v }).api);
  await flush();
  await open("chatgpt");
  expect(host.querySelector('[data-action="use-chatgpt"]') === null).toBe(false);
});

test("the first run keeps its own form markup; the same form in Settings has rows and a switch", async () => {
  const form = async (embedded: boolean): Promise<string[]> => {
    host = document.createElement("section");
    document.body.appendChild(host);
    setup = mountProviderSetup(host, { api: fakeEngine().api, embedded });
    await flush();
    setup.open("custom");
    await flush();
    const seen = [...host.querySelectorAll<HTMLInputElement>("input")].map((i) => {
      const row = i.parentElement!;
      return `${i.name}: ${row.tagName}.${row.className} > ${[...row.children].map((c) => [c.tagName, ...c.classList].join(".")).join(" + ")}`;
    });
    setup.destroy();
    host.remove();
    return seen;
  };
  expect(await form(true)).toStrictEqual([
    "custom-url: LABEL.field > SPAN.field-label + INPUT",
    "custom-model: LABEL.field > SPAN.field-label + INPUT",
    "custom-key: LABEL.field > SPAN.field-label + INPUT",
    "custom-tools: LABEL.check > INPUT + SPAN",
  ]);
  expect(await form(false)).toStrictEqual([
    "custom-url: LABEL.field wide > SPAN.field-text + INPUT.ds-field",
    "custom-model: LABEL.field wide > SPAN.field-text + INPUT.ds-field",
    "custom-key: LABEL.field wide > SPAN.field-text + INPUT.ds-field",
    "custom-tools: LABEL.field > SPAN.field-text + INPUT.ds-switch",
  ]);
});

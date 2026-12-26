import { afterEach, expect, test } from "bun:test";
import type { SettingsApiDeps } from "../settings/api.js";
import { sampleView } from "../settings/fixtures.test-util.js";
import type { EngineSettings, SettingsView } from "../settings/types.js";
import { DEFAULT_PRESENCE } from "../presence/prefs.js";
import { renderOnboarding, type OnboardingHandle } from "./onboarding.js";

interface Req { method: string; path: string; body: unknown }

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function fakeEngine(start: SettingsView = sampleView(), remote: unknown = { reachable: false, reason: "unreachable" }) {
  const refuse = { put: false };
  const reqs: Req[] = [];
  let view = start;
  const fetchFn: SettingsApiDeps["fetchFn"] = (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    reqs.push({ method, path: u.pathname, body });
    if (u.pathname === "/settings/local-models") return Promise.resolve(json(200, { reachable: true, models: ["small:3b", "big:8b"] }));
    if (u.pathname === "/settings/remote-models") return Promise.resolve(json(200, remote));
    if (u.pathname === "/settings/key") {
      const { provider } = body as { provider: string };
      const known = view.status.keys.filter((k) => k.provider !== provider);
      view = { ...view, status: { ...view.status, keys: [...known, { name: provider, label: provider, provider, setCommand: "", state: "present" }] } };
      return Promise.resolve(json(200, view));
    }
    if (method === "PUT" && refuse.put) return Promise.resolve(json(400, { error: "invalid", issues: ["models.brain: bad"] }));
    if (method === "PUT") view = { ...view, settings: body as EngineSettings };
    return Promise.resolve(json(200, view));
  };
  const api: SettingsApiDeps = { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 };
  return { reqs, api, refuse, puts: () => reqs.filter((r) => r.method === "PUT").map((r) => r.body as EngineSettings) };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

let host: HTMLElement;
let handle: OnboardingHandle | undefined;
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  host?.remove();
});

async function open(api: SettingsApiDeps): Promise<void> {
  host = document.createElement("div");
  document.body.appendChild(host);
  handle = renderOnboarding(host, { presence: DEFAULT_PRESENCE, thinking: { api: () => Promise.resolve(api) } }, { onDone: () => {} });
  for (let i = 0; i < 3; i++) host.querySelector<HTMLElement>(".ob-next")!.click();
  await flush();
}

const tiles = (): HTMLButtonElement[] => [...host.querySelectorAll<HTMLButtonElement>(".ob-prov")];
const tile = (choice: string): HTMLButtonElement => host.querySelector<HTMLButtonElement>(`.ob-prov[data-choice="${choice}"]`)!;
const way = (choice: string): HTMLButtonElement => host.querySelector<HTMLButtonElement>(`.qs-choice[data-choice="${choice}"]`)!;
const note = (choice: string): string | null => tile(choice).querySelector(".ob-vkind")!.textContent;
const click = async (sel: string): Promise<void> => {
  const b = host.querySelector<HTMLElement>(sel);
  if (!b) throw new Error(`no ${sel}`);
  b.click();
  await flush();
};

const title = (): string | null => host.querySelector(".ob-title")!.textContent;
const next = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>(".ob-next")!;
const rows = (): string[] => [...host.querySelectorAll<HTMLElement>(".ml-row")].map((r) => r.dataset["model"] ?? "");
const picked = (): string | undefined => host.querySelector<HTMLElement>('.ml-row[aria-checked="true"]')?.dataset["model"];
const LOOK = "How should I look?";
async function connect(choice: string): Promise<void> {
  await click(`.ob-prov[data-choice="${choice}"]`);
  await click(".ob-next");
}
async function typeKey(value: string): Promise<void> {
  host.querySelector<HTMLInputElement>('.ob-flow input[name="setup-key"]')!.value = value;
  await click(".ob-next");
}

test("with the Engine's address there are eight steps and the fourth asks who thinks", async () => {
  await open(fakeEngine().api);
  expect(host.querySelectorAll(".ob-dot").length).toBe(8);
  expect(host.querySelector(".onboarding-card")!.getAttribute("data-step")).toBe("3");
  expect(host.querySelector(".ob-title")!.textContent).toBe("Who should do my thinking?");
  expect(tiles().map((t) => t.dataset["choice"])).toEqual(["anthropic", "chatgpt", "local", "custom"]);
  expect(tiles().map((t) => t.getAttribute("aria-checked"))).toEqual(["false", "false", "false", "false"]);
  expect(host.querySelector(".ob-flow")).toBeNull();
  await click(".ob-next");
  expect(host.querySelector(".ob-title")!.textContent).toBe("How should I look?");
});

test("with no model yet the step says that Engine can't answer until one is added; with one in use it does not", async () => {
  const start = sampleView();
  start.status.keys[0]!.state = "missing";
  await open(fakeEngine(start).api);
  expect(host.querySelector(".ob-text")!.textContent).toContain("Until you do, I can't answer.");
  await connect("anthropic");
  await typeKey("k-1");
  await click(".ml-row");
  await click(".ob-next");
  await click(".ob-back");
  await click('[data-action="change-service"]');
  expect(title()).toBe("Who should do my thinking?");
  expect(host.querySelector(".ob-text")!.textContent).toBe("Pick one. You can switch any time in Settings.");
});

test("ChatGPT is one tile; inside it the subscription waits while it is coming soon, and a click on API key goes on", async () => {
  await open(fakeEngine().api);
  expect(note("chatgpt")).toBe("Subscription or API key");
  await connect("chatgpt");
  expect(title()).toBe("Connect ChatGPT");
  expect(next().disabled).toBe(true);
  expect(way("chatgpt").disabled).toBe(true);
  expect(way("chatgpt").textContent).toContain("Soon");
  expect(document.activeElement).toBe(way("openai"));
  await click('.qs-choice[data-choice="openai"]');
  expect(title()).toBe("Connect ChatGPT");
  expect(document.activeElement?.getAttribute("name")).toBe("setup-key");
  await click(".ob-back");
  expect(way("openai")).not.toBeNull();
  await click(".ob-back");
  expect(title()).toBe("Who should do my thinking?");
});

test("the summary names the way ChatGPT is connected, and Change model with a key goes straight to its models", async () => {
  const start = sampleView();
  start.catalog.providers.push({ vendor: "openai", label: "OpenAI (API key)", connection: "api-key", keyProvider: "openai", suggestedModels: ["gpt-a", "gpt-b"] });
  const e = fakeEngine(start);
  await open(e.api);
  await connect("chatgpt");
  await click('.qs-choice[data-choice="openai"]');
  await typeKey("k-1");
  await click('.ml-row[data-model="gpt-b"]');
  await click(".ob-next");
  expect(e.puts().at(-1)?.models.brain).toBe("openai:gpt-b");
  await click(".ob-back");
  expect(host.querySelector(".ob-used")!.textContent).toBe("ChatGPTKey in your macOS Keychain");
  await click('[data-action="change-model"]');
  expect(title()).toBe("Pick a model");
  expect(picked()).toBe("gpt-b");
  await click(".ob-back");
  expect(title()).toBe("I think with gpt-b");
});

test("a key provider: its tile, then its key, then its models, each on a screen of its own; Continue saves and goes on", async () => {
  const start = sampleView();
  start.status.keys = start.status.keys.map((k) => ({ ...k, state: "missing" as const }));
  start.settings.models = { brain: "openai-compat:x@ollama", fast: "openai-compat:x@ollama", memory: "openai-compat:x@ollama" };
  const e = fakeEngine(start);
  await open(e.api);
  expect(note("local")).toBe("Using x");
  expect(tile("local").querySelector(".ob-inuse")).not.toBeNull();
  await click('.ob-prov[data-choice="anthropic"]');
  expect(tile("anthropic").getAttribute("aria-checked")).toBe("true");
  expect(host.querySelector(".ob-flow")).toBeNull();
  await click(".ob-next");
  expect(title()).toBe("Connect Claude");
  expect(tiles()).toEqual([]);
  expect(host.querySelectorAll(".ob-flow button").length).toBe(0);
  expect(document.activeElement?.getAttribute("name")).toBe("setup-key");
  await typeKey("sk-test-1");
  expect(e.reqs.find((r) => r.path === "/settings/key")?.body).toEqual({ provider: "anthropic", value: "sk-test-1" });
  expect(e.puts()).toEqual([]);
  expect(title()).toBe("Pick a model");
  expect(rows()).toEqual(["claude-sonnet-4-6"]);
  expect(host.querySelector('input[type="search"]')).toBeNull();
  await click(".ob-next");
  expect(e.puts().at(-1)?.models).toEqual({ brain: null, fast: null, memory: null });
  expect(title()).toBe(LOOK);
  await click(".ob-back");
  expect(title()).toBe("I think with claude-sonnet-4-6");
  await click('[data-action="change-service"]');
  expect(note("anthropic")).toBe("Using claude-sonnet-4-6");
  expect(note("local")).toBe("Free · private");
});

test("picking this Mac lists its models and uses the chosen one", async () => {
  const e = fakeEngine();
  await open(e.api);
  await connect("local");
  expect(title()).toBe("Pick a model for this Mac");
  expect(rows()).toEqual(["small:3b@ollama", "big:8b@ollama"]);
  await click('.ml-row[data-model="big:8b@ollama"]');
  await click(".ob-next");
  expect(e.puts().at(-1)?.models.brain).toBe("openai-compat:big:8b@ollama");
  expect(title()).toBe(LOOK);
  await click(".ob-back");
  expect(title()).toBe("I think with big:8b");
});

test("a typed key survives the card's redraws", async () => {
  await open(fakeEngine().api);
  await connect("chatgpt");
  await click('.qs-choice[data-choice="openai"]');
  host.querySelector<HTMLInputElement>(".ob-flow input")!.value = "typed";
  const before = host.querySelector(".onboarding-card");
  handle!.setPref(DEFAULT_PRESENCE);
  expect(host.querySelector(".onboarding-card")).not.toBe(before);
  expect(host.querySelector<HTMLInputElement>(".ob-flow input")!.value).toBe("typed");
  expect(title()).toBe("Connect ChatGPT");
});

test("arrow keys move the pick over the tiles, with one tab stop", async () => {
  await open(fakeEngine().api);
  expect(tiles().map((t) => t.tabIndex)).toEqual([0, -1, -1, -1]);
  tile("anthropic").dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  await flush();
  expect(tile("chatgpt").getAttribute("aria-checked")).toBe("true");
  expect(tiles().map((t) => t.tabIndex)).toEqual([-1, 0, -1, -1]);
  expect(document.activeElement).toBe(tile("chatgpt"));
  tile("chatgpt").dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
  await flush();
  expect(tile("anthropic").getAttribute("aria-checked")).toBe("true");
});

test("an Engine that answers after the user moved on does not redraw another step", async () => {
  const e = fakeEngine();
  let release: (api: SettingsApiDeps) => void = () => {};
  host = document.createElement("div");
  document.body.appendChild(host);
  handle = renderOnboarding(
    host,
    { presence: DEFAULT_PRESENCE, thinking: { api: () => new Promise<SettingsApiDeps>((r) => { release = r; }) } },
    { onDone: () => {} },
  );
  for (let i = 0; i < 4; i++) host.querySelector<HTMLElement>(".ob-next")!.click();
  const look = host.querySelector(".ob-body")!;
  release(e.api);
  await flush();
  expect(host.querySelector(".ob-body")).toBe(look);
  await click(".ob-back");
  expect(note("local")).toBe("Free · private");
});

test("a key provider the Engine's catalogue adds gets a tile with its short name", async () => {
  const start = sampleView();
  start.catalog.providers.push({ vendor: "google", label: "Google (Gemini)", name: "Gemini", connection: "api-key", keyProvider: "google", suggestedModels: ["gem-1"] });
  const e = fakeEngine(start);
  await open(e.api);
  expect(tiles().map((t) => t.dataset["choice"])).toEqual(["anthropic", "chatgpt", "google", "local", "custom"]);
  expect(tile("google").querySelector(".ob-tile-name")!.textContent).toBe("Gemini");
  await connect("google");
  expect(title()).toBe("Connect Gemini");
  await typeKey("k-1");
  await click(".ob-next");
  expect(e.puts().at(-1)?.models.brain).toBe("google:gem-1");
});

test("a tile shows the provider's mark from the catalogue; this Mac has its own; odd path data is not drawn", async () => {
  const start = sampleView();
  start.catalog.providers = start.catalog.providers.map((p) =>
    p.vendor === "anthropic" ? { ...p, logo: "M1 2l3 4z" } : p.vendor === "chatgpt" ? { ...p, logo: 'M0 0" onload="x' } : p,
  );
  await open(fakeEngine(start).api);
  const paths = (choice: string): (string | null)[] => [...tile(choice).querySelectorAll(".ob-logo path")].map((p) => p.getAttribute("d"));
  expect(paths("anthropic")).toEqual(["M1 2l3 4z"]);
  expect(tile("local").querySelector("svg.ob-logo")).not.toBeNull();
  expect(tiles().every((t) => t.querySelector("svg.ob-logo") !== null)).toBe(true);
  expect(paths("chatgpt")).toEqual([]);
});

test("Other…: a server typed in the step becomes the thinking model", async () => {
  const e = fakeEngine();
  await open(e.api);
  await connect("custom");
  expect(title()).toBe("Connect your server");
  const set = (name: string, v: string): void => { host.querySelector<HTMLInputElement>(`.ob-flow input[name="${name}"]`)!.value = v; };
  set("custom-url", "http://127.0.0.1:1234/v1");
  set("custom-model", "local-7b");
  await click(".ob-next");
  await flush();
  expect(e.puts().at(-1)?.models.brain).toBe("openai-compat:local-7b@custom");
  expect(e.puts().at(-1)?.endpoints["custom"]?.tools).toBe(false);
  expect(title()).toBe(LOOK);
  await click(".ob-back");
  expect(title()).toBe("I think with local-7b");
});

test("a provider's mark is drawn up to 8000 characters of path data; endless data is not drawn", async () => {
  const start = sampleView();
  const longest = `M1 2${"l3 4".repeat(1999)}`;
  start.catalog.providers = start.catalog.providers.map((p) =>
    p.vendor === "anthropic" ? { ...p, logo: longest } : p.vendor === "chatgpt" ? { ...p, logo: `${longest}z` } : p,
  );
  await open(fakeEngine(start).api);
  expect(longest.length).toBe(8000);
  const drawn = (choice: string): number[] => [...tile(choice).querySelectorAll(".ob-logo path")].map((p) => p.getAttribute("d")!.length);
  expect(drawn("anthropic")).toEqual([8000]);
  expect(tile("chatgpt").querySelector("svg.ob-logo")).not.toBeNull();
  expect(drawn("chatgpt")).toEqual([]);
});

function routed(keyed = true): SettingsView {
  const v = sampleView();
  v.catalog.providers.push({
    vendor: "openai-compat", label: "Router", name: "Router", connection: "api-key", keyProvider: "compat:router",
    endpoint: { name: "router", baseUrl: "https://router.example/api/v1", profile: "generic" },
    suggestedModels: ["lab/m1", "lab/m2"], modelNames: { "lab/m1": "Model one" },
  });
  if (keyed) v.status.keys.push({ name: "ROUTER", label: "Router", provider: "compat:router", setCommand: "", state: "present" });
  return v;
}
const many = { reachable: true, models: Array.from({ length: 20 }, (_, i) => ({ id: `lab/m${i}`, name: `Lab ${i}`, free: false, maker: "Lab" })) };

test("a service with many models: a saved key is not asked for again, and the searched and picked model is what Continue saves", async () => {
  const e = fakeEngine(routed(), many);
  await open(e.api);
  await connect("compat:router");
  expect(title()).toBe("Pick a model");
  expect(host.querySelector('[name="setup-key"]')).toBeNull();
  expect(picked()).toBe("lab/m1");
  const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  expect(document.activeElement).toBe(search);
  search.value = "lab 17";
  search.dispatchEvent(new window.Event("input") as unknown as Event);
  expect(rows()).toEqual(["lab/m17"]);
  await click('.ml-row[data-model="lab/m17"]');
  await click(".ob-next");
  expect(e.puts().at(-1)?.models.brain).toBe("openai-compat:lab/m17@router");
  expect(title()).toBe(LOOK);
  await click(".ob-back");
  expect(title()).toBe("I think with Lab 17");
  await click('[data-action="change-model"]');
  expect(picked()).toBe("lab/m17");
});

test("when the full list can't be had, the suggested models are offered and nothing is saved unseen", async () => {
  const e = fakeEngine(routed(false));
  await open(e.api);
  await connect("compat:router");
  await typeKey("k-9");
  expect(title()).toBe("Pick a model");
  expect(rows()).toEqual(["lab/m1", "lab/m2"]);
  expect(host.querySelector(".ml-name")!.textContent).toBe("Model one");
  expect(host.querySelector(".ob-flow")!.textContent).toContain("didn't load");
  expect(e.puts().every((p) => p.models.brain === null)).toBe(true);
});

test("a save the Engine refuses keeps the screen, the pick and the reason; Back leaves without a pick, so Continue moves on", async () => {
  const e = fakeEngine(routed(), many);
  await open(e.api);
  await connect("compat:router");
  await click('.ml-row[data-model="lab/m5"]');
  e.refuse.put = true;
  await click(".ob-next");
  expect(title()).toBe("Pick a model");
  expect(host.querySelector('[data-note="failed"]')!.textContent).toBe("models.brain: bad");
  expect(picked()).toBe("lab/m5");
  expect(host.querySelector(".ob-flow")!.textContent).not.toContain("In use now");
  await click(".ob-back");
  expect(title()).toBe("Who should do my thinking?");
  expect(tiles().every((t) => t.getAttribute("aria-checked") === "false")).toBe(true);
  await click(".ob-next");
  expect(title()).toBe(LOOK);
});

test("Continue waits while there is nothing to save: no model on this Mac yet", async () => {
  const e = fakeEngine();
  const base = e.api.fetchFn;
  e.api.fetchFn = (url, init) => (new URL(url).pathname === "/settings/local-models" ? Promise.resolve(json(200, { reachable: false, reason: "unreachable" })) : base(url, init));
  await open(e.api);
  await connect("local");
  expect(next().disabled).toBe(true);
  expect(host.querySelector('[data-action="recheck"]')).not.toBeNull();
  await click(".ob-back");
  expect(next().disabled).toBe(false);
});

test("another key can be given from the model screen", async () => {
  await open(fakeEngine(routed(), many).api);
  await connect("compat:router");
  await click('.ob-flow [data-action="replace-key"]');
  expect(title()).toBe("Connect Router");
  expect(host.querySelector('[name="setup-key"]')).not.toBeNull();
});

test("a refused form or key can be corrected and sent again with Continue", async () => {
  const e = fakeEngine(routed(false), many);
  await open(e.api);
  e.refuse.put = true;
  await connect("compat:router");
  await typeKey("k-1");
  expect(host.querySelector('[data-note="key"]')).not.toBeNull();
  expect(next().disabled).toBe(false);
  await click(".ob-back");
  await connect("custom");
  host.querySelector<HTMLInputElement>('[name="custom-url"]')!.value = "http://127.0.0.1:1234/v1";
  host.querySelector<HTMLInputElement>('[name="custom-model"]')!.value = "m";
  await click(".ob-next");
  expect(host.querySelector('[data-note="custom"]')!.textContent).toBe("models.brain: bad");
  expect(next().disabled).toBe(false);
  e.refuse.put = false;
  await click(".ob-next");
  expect(title()).toBe(LOOK);
});

test("a key just saved is not asked for again after Back", async () => {
  await open(fakeEngine(routed(false), many).api);
  await connect("compat:router");
  await typeKey("k-1");
  expect(title()).toBe("Pick a model");
  await click(".ob-back");
  await connect("compat:router");
  expect(title()).toBe("Pick a model");
});

test("a saved key is not asked for when the settings arrive after the tile was opened", async () => {
  const e = fakeEngine();
  const base = e.api.fetchFn;
  let release = (): void => {};
  const gate = new Promise<void>((r) => { release = r; });
  e.api.fetchFn = (url, init) => gate.then(() => base(url, init));
  await open(e.api);
  await connect("anthropic");
  expect(title()).toBe("Connect Claude");
  release();
  await flush();
  expect(title()).toBe("Pick a model");
});

test("a download that ends after the user left the local screen changes nothing", async () => {
  const e = fakeEngine();
  const base = e.api.fetchFn;
  let done = false;
  const local = { canDownload: true, inUse: [], server: "engine", models: [{ id: "small", name: "Small", file: "s.gguf", url: "https://example.test/s.gguf", bytes: 4e9, sha256: "0".repeat(64), licence: "MIT", licenceUrl: "https://example.test/l", recommended: true, note: "" }] };
  const timers: (() => void)[] = [];
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((run: () => void, ms?: number) => (ms === 1000 ? timers.push(run) : realTimeout(run, ms))) as typeof setTimeout;
  try {
    e.api.fetchFn = (url, init) =>
      new URL(url).pathname === "/settings/engine-models"
        ? Promise.resolve(json(200, { ...local, states: { small: done ? { state: "installed", bytes: 4e9 } : { state: "downloading", bytes: 4e9, done: 1 } } }))
        : base(url, init);
    e.api.timeoutMs = 5000;
    await open(e.api);
    await connect("local");
    expect(timers.length).toBeGreaterThan(0);
    await click(".ob-back");
    await connect("chatgpt");
  await click('.qs-choice[data-choice="openai"]');
    host.querySelector<HTMLInputElement>('[name="setup-key"]')!.value = "typed";
    done = true;
    for (const run of timers.splice(0)) run();
    await flush();
    expect(title()).toBe("Connect ChatGPT");
    expect(host.querySelector<HTMLInputElement>('[name="setup-key"]')!.value).toBe("typed");
  } finally {
    globalThis.setTimeout = realTimeout;
  }
});

test("tools allowed for a model that left the list are not passed on to another; pressing the picked row keeps the switch", async () => {
  const v = routed();
  v.settings.endpoints["router"] = { baseUrl: "https://router.example/api/v1", profile: "generic", tools: true };
  v.settings.models = { brain: "openai-compat:lab/gone@router", fast: null, memory: null };
  await open(fakeEngine(v, { reachable: true, models: many.models.slice(5) }).api);
  await connect("compat:router");
  const box = (): HTMLInputElement => host.querySelector<HTMLInputElement>('[name="remote-tools"]')!;
  expect(picked()).toBe("lab/m5");
  expect(box().checked).toBe(false);
  box().checked = true;
  await click('.ml-row[data-model="lab/m5"]');
  expect(box().checked).toBe(true);
});

test("a server that was stored but whose model was refused can be sent again with Continue", async () => {
  const v = sampleView();
  v.settings.endpoints["custom"] = { baseUrl: "http://127.0.0.1:1234/v1", profile: "generic", tools: false };
  const e = fakeEngine(v);
  await open(e.api);
  await connect("custom");
  host.querySelector<HTMLInputElement>('[name="custom-model"]')!.value = "m-7";
  e.refuse.put = true;
  await click(".ob-next");
  expect(host.querySelector(".ob-flow .error")!.textContent).toBe("models.brain: bad");
  expect(next().disabled).toBe(false);
  e.refuse.put = false;
  await click(".ob-next");
  expect(e.puts().at(-1)?.models.brain).toBe("openai-compat:m-7@custom");
  expect(title()).toBe(LOOK);
});

test("Back leaves the step when the model saved here is no longer one of the services", async () => {
  const e = fakeEngine();
  await open(e.api);
  await connect("local");
  await click(".ob-next");
  await click(".ob-back");
  const s = e.puts().at(-1)!;
  await e.api.fetchFn("http://127.0.0.1:7777/settings", { method: "PUT", body: JSON.stringify({ ...s, models: { brain: "openai-compat:x@elsewhere", fast: null, memory: null } }) });
  e.refuse.put = true;
  await click('[data-action="change-model"]');
  await click(".ob-next");
  await click(".ob-back");
  expect(title()).toBe("Who should do my thinking?");
  await click(".ob-back");
  expect(title()).not.toBe("Who should do my thinking?");
});

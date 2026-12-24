import { afterEach, expect, test } from "bun:test";
import type { SettingsApiDeps } from "../settings/api.js";
import { sampleView } from "../settings/fixtures.test-util.js";
import type { EngineSettings, SettingsView } from "../settings/types.js";
import { DEFAULT_PRESENCE } from "../presence/prefs.js";
import { renderOnboarding, type OnboardingHandle } from "./onboarding.js";

interface Req { method: string; path: string; body: unknown }

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function fakeEngine(start: SettingsView = sampleView()) {
  const reqs: Req[] = [];
  let view = start;
  const fetchFn: SettingsApiDeps["fetchFn"] = (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    reqs.push({ method, path: u.pathname, body });
    if (u.pathname === "/settings/local-models") return Promise.resolve(json(200, { reachable: true, models: ["small:3b", "big:8b"] }));
    if (u.pathname === "/settings/key") return Promise.resolve(json(200, view));
    if (method === "PUT") view = { ...view, settings: body as EngineSettings };
    return Promise.resolve(json(200, view));
  };
  const api: SettingsApiDeps = { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 };
  return { reqs, api, puts: () => reqs.filter((r) => r.method === "PUT").map((r) => r.body as EngineSettings) };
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
const note = (choice: string): string | null => tile(choice).querySelector(".ob-vkind")!.textContent;
const click = async (sel: string): Promise<void> => {
  const b = host.querySelector<HTMLElement>(sel);
  if (!b) throw new Error(`no ${sel}`);
  b.click();
  await flush();
};

test("with the Engine's address there are seven steps and the fourth asks who thinks", async () => {
  await open(fakeEngine().api);
  expect(host.querySelectorAll(".ob-dot").length).toBe(7);
  expect(host.querySelector(".onboarding-card")!.getAttribute("data-step")).toBe("3");
  expect(host.querySelector(".ob-title")!.textContent).toBe("Who should do my thinking?");
  expect(tiles().map((t) => t.dataset["choice"])).toEqual(["local", "chatgpt", "anthropic", "openai", "custom"]);
  expect(tiles().map((t) => t.getAttribute("aria-checked"))).toEqual(["false", "false", "false", "false", "false"]);
  expect(host.querySelector(".ob-flow")!.childElementCount).toBe(0);
  await click(".ob-next");
  expect(host.querySelector(".ob-title")!.textContent).toBe("How should I look?");
});

test("a sign-in the Engine marks as coming soon is shown but cannot be picked", async () => {
  await open(fakeEngine().api);
  expect(tile("chatgpt").disabled).toBe(true);
  expect(note("chatgpt")).toBe("Soon");
  tile("chatgpt").click();
  await flush();
  expect(tile("chatgpt").getAttribute("aria-checked")).toBe("false");
});

test("picking a key provider opens its key field; saving stores the key, points every role at it and marks the tile in use", async () => {
  const start = sampleView();
  start.status.keys = start.status.keys.map((k) => ({ ...k, state: "missing" as const }));
  start.settings.models = { brain: "openai-compat:x@ollama", fast: "openai-compat:x@ollama", memory: "openai-compat:x@ollama" };
  const e = fakeEngine(start);
  await open(e.api);
  expect(note("local")).toBe("In use");
  await click('.ob-prov[data-choice="anthropic"]');
  expect(tile("anthropic").getAttribute("aria-checked")).toBe("true");
  const input = host.querySelector<HTMLInputElement>('.ob-flow input[name="setup-key"]')!;
  expect([...host.querySelectorAll(".ob-flow button")].map((b) => b.getAttribute("data-action"))).toEqual(["save-key"]);
  input.value = "sk-test-1";
  await click('.ob-flow [data-action="save-key"]');
  expect(e.reqs.find((r) => r.path === "/settings/key")?.body).toEqual({ provider: "anthropic", value: "sk-test-1" });
  expect(e.puts().at(-1)?.models).toEqual({ brain: null, fast: null, memory: null });
  expect(host.querySelector(".ob-flow")!.getAttribute("data-screen")).toBe("done");
  expect(note("anthropic")).toBe("In use");
  expect(note("local")).toBe("Free · private");
});

test("picking this Mac lists its models and uses the chosen one", async () => {
  const e = fakeEngine();
  await open(e.api);
  await click('.ob-prov[data-choice="local"]');
  const pick = host.querySelector<HTMLSelectElement>('.ob-flow select[name="local-model"]')!;
  expect([...pick.options].map((o) => o.value)).toEqual(["small:3b", "big:8b"]);
  pick.value = "big:8b";
  await click('.ob-flow [data-action="use-local"]');
  expect(e.puts().at(-1)?.models.brain).toBe("openai-compat:big:8b@ollama");
  expect(note("local")).toBe("In use");
});

test("a typed key survives the card's redraws", async () => {
  await open(fakeEngine().api);
  await click('.ob-prov[data-choice="openai"]');
  host.querySelector<HTMLInputElement>(".ob-flow input")!.value = "typed";
  await click(".ob-next");
  await click(".ob-back");
  expect(host.querySelector<HTMLInputElement>(".ob-flow input")!.value).toBe("typed");
  expect(tile("openai").getAttribute("aria-checked")).toBe("true");
});

test("arrow keys move the pick over the tiles that can be picked, with one tab stop", async () => {
  await open(fakeEngine().api);
  expect(tiles().map((t) => t.tabIndex)).toEqual([0, -1, -1, -1, -1]);
  tile("local").dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  await flush();
  expect(tile("anthropic").getAttribute("aria-checked")).toBe("true");
  expect(tiles().map((t) => t.tabIndex)).toEqual([-1, -1, 0, -1, -1]);
  expect(document.activeElement).toBe(tile("anthropic"));
  tile("anthropic").dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
  await flush();
  expect(tile("local").getAttribute("aria-checked")).toBe("true");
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
  expect(tiles().map((t) => t.dataset["choice"])).toEqual(["local", "chatgpt", "anthropic", "openai", "google", "custom"]);
  expect(tile("google").querySelector(".ob-tile-name")!.textContent).toBe("Gemini");
  await click('.ob-prov[data-choice="google"]');
  host.querySelector<HTMLInputElement>(".ob-flow input")!.value = "k-1";
  await click('.ob-flow [data-action="save-key"]');
  expect(e.puts().at(-1)?.models.brain).toBe("google:gem-1");
  expect(note("google")).toBe("In use");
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
  expect(paths("openai")).toEqual([]);
});

test("Other…: a server typed in the step becomes the thinking model and its tile reads in use", async () => {
  const e = fakeEngine();
  await open(e.api);
  await click('.ob-prov[data-choice="custom"]');
  const set = (name: string, v: string): void => { host.querySelector<HTMLInputElement>(`.ob-flow input[name="${name}"]`)!.value = v; };
  set("custom-url", "http://127.0.0.1:1234/v1");
  set("custom-model", "local-7b");
  await click('.ob-flow [data-action="use-custom"]');
  await flush();
  expect(e.puts().at(-1)?.models.brain).toBe("openai-compat:local-7b@custom");
  expect(e.puts().at(-1)?.endpoints["custom"]?.tools).toBe(false);
  expect(note("custom")).toBe("In use");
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

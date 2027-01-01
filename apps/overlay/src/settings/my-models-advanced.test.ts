import { afterEach, expect, test } from "bun:test";
import { listOn } from "../ui/dropdown/dropdown.test-util.js";
import { createSettingsController, type SettingsController } from "./controller.js";
import { allowTools, switchModel } from "./my-models.js";
import { A, B, ROUTER, fakeEngine, flush, routerView, type FakeEngine } from "./my-models.test-util.js";
import { serverPages } from "./server-card.test-util.js";
import type { EngineSettings } from "./types.js";

let root: HTMLElement;
let controller: SettingsController;
afterEach(() => root.remove());

async function open(myModels: EngineSettings["myModels"], tools: boolean): Promise<FakeEngine> {
  const v = routerView({ models: { brain: A, fast: A, memory: null }, ...(myModels ? { myModels } : {}) });
  v.settings.endpoints["router"] = { baseUrl: ROUTER, profile: "generic", tools };
  const e = fakeEngine(v);
  root = document.createElement("div");
  document.body.appendChild(root);
  controller = createSettingsController({ api: e.api, root, timers: { set: () => 0, clear: () => {} }, models: serverPages(() => controller.draft()) });
  await controller.load();
  return e;
}

async function save(): Promise<void> {
  await controller.flush();
  await flush();
}

async function change(name: string, value: string, type: "input" | "change"): Promise<void> {
  const f = root.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  f.value = value;
  f.dispatchEvent(new window.Event(type));
  await save();
}

const tools = (e: FakeEngine, server = "router"): boolean | undefined => e.view.settings.endpoints[server]?.tools;
const allowed = [{ ref: A, name: "A", tools: true }, { ref: B, name: "B" }];

test("a new address takes the tools away", async () => {
  const e = await open(allowed, true);
  await change("endpoint-url-router", "https://other.example/v1", "input");
  expect([e.view.settings.endpoints["router"]?.baseUrl, tools(e)]).toEqual(["https://other.example/v1", false]);
  expect(root.querySelector<HTMLInputElement>('[name="endpoint-tools-router"]')!.checked).toBe(false);
});

test("a rename keeps the tools of the model in use", async () => {
  const e = await open(allowed, true);
  await change("endpoint-name-router", "mine", "change");
  expect(e.view.settings.models.brain).toBe(A.replace("@router", "@mine"));
  expect(tools(e, "mine")).toBe(true);
});

test("Undo after another brain in Advanced brings the first model back with its tools", async () => {
  const e = await open(allowed, true);
  await change("model-brain", "maker/b", "input");
  expect([e.view.settings.models.brain, tools(e)]).toEqual([B, false]);
  controller.undo();
  await save();
  expect([e.view.settings.models.brain, tools(e)]).toEqual([A, true]);
});

test("Undo of a rename keeps the tools", async () => {
  const e = await open(allowed, true);
  await change("endpoint-name-router", "mine", "change");
  controller.undo();
  await save();
  expect([e.view.settings.models.brain, tools(e)]).toEqual([A, true]);
});

test("tools turned off in My models stay off after Undo of an older edit and after a rejected one is fixed", async () => {
  const e = await open(allowed, true);
  await change("endpoint-url-ollama", "http://127.0.0.1:9999/v1", "input");
  await allowTools(e.api, A, false);
  await controller.load();
  controller.undo();
  await save();
  expect(tools(e)).toBe(false);

  await allowTools(e.api, A, true);
  await controller.load();
  const real = e.api.fetchFn;
  e.api.fetchFn = (u, i) => (i?.method === "PUT" ? Promise.resolve(new Response(JSON.stringify({ issues: ["bad"] }), { status: 400 })) : real(u, i));
  await change("endpoint-url-ollama", "nonsense", "input");
  e.api.fetchFn = real;
  await allowTools(e.api, A, false);
  await controller.load();
  await change("endpoint-url-ollama", "http://127.0.0.1:8888/v1", "input");
  expect(tools(e)).toBe(false);
});

async function rejected(e: FakeEngine, name: string, value: string, type: "input" | "change"): Promise<void> {
  const real = e.api.fetchFn;
  e.api.fetchFn = (u, i) => (i?.method === "PUT" ? Promise.resolve(new Response(JSON.stringify({ issues: ["bad"] }), { status: 400 })) : real(u, i));
  await change(name, value, type);
  e.api.fetchFn = real;
}

const granted = (e: FakeEngine): boolean => e.view.settings.myModels?.some((m) => m.tools === true) === true;

test("Undo of a rename does not bring back tools turned off since", async () => {
  const e = await open(allowed, true);
  await change("endpoint-name-router", "mine", "change");
  await allowTools(e.api, A.replace("@router", "@mine"), false);
  await controller.load();
  controller.undo();
  await save();
  expect([e.view.settings.models.brain, tools(e), granted(e)]).toEqual([A, false, false]);
});

test("a rejected rename, once fixed, does not bring back tools turned off since", async () => {
  const e = await open(allowed, true);
  await rejected(e, "endpoint-name-router", "bad name", "change");
  await allowTools(e.api, A, false);
  await controller.load();
  await change("endpoint-name-bad-name", "mine", "change");
  expect([e.view.settings.models.brain, tools(e, "mine"), granted(e)]).toEqual([A.replace("@router", "@mine"), false, false]);
});

test("a rejected address, once fixed, does not get tools allowed for the old one", async () => {
  const e = await open([{ ref: A, name: "A" }], false);
  await rejected(e, "endpoint-url-router", "nonsense", "input");
  await allowTools(e.api, A, true);
  await controller.load();
  await change("endpoint-url-router", "https://other.example/v1", "input");
  expect([e.view.settings.endpoints["router"]?.baseUrl, tools(e), granted(e)]).toEqual(["https://other.example/v1", false, false]);
});

test("Undo of an address change gives the old address only what it had", async () => {
  for (const had of [false, true]) {
    const e = await open([{ ref: A, name: "A", ...(had ? { tools: true } : {}) }], had);
    await change("endpoint-url-router", "https://other.example/v1", "input");
    if (!had) await allowTools(e.api, A, true);
    await controller.load();
    controller.undo();
    await save();
    expect([e.view.settings.endpoints["router"]?.baseUrl, tools(e), granted(e)]).toEqual([ROUTER, had, had]);
    root.remove();
  }
});

test("a server edited while a new brain is being saved gives that brain no tools", async () => {
  const e = await open(allowed, true);
  const real = e.api.fetchFn;
  let edited = false;
  e.api.fetchFn = async (u, i) => {
    if (i?.method === "PUT" && !edited) {
      edited = true;
      const f = root.querySelector<HTMLInputElement>('[name="endpoint-url-ollama"]')!;
      f.value = "http://127.0.0.1:7000/v1";
      f.dispatchEvent(new window.Event("input"));
    }
    return real(u, i);
  };
  await change("model-brain", "maker/c", "input");
  await save();
  expect(e.view.settings.models.brain).toBe("openai-compat:maker/c@router");
  expect(tools(e)).toBe(false);
});

test("Undo of an unrelated server edit leaves the tools of the model switched to since", async () => {
  const e = await open([{ ref: A, name: "A" }, { ref: B, name: "B", tools: true }], false);
  const local = Object.keys(e.view.settings.endpoints)[0]!;
  await change(`endpoint-url-${local}`, "http://127.0.0.1:9999/v1", "input");
  await switchModel(e.api, B);
  await controller.load();
  controller.undo();
  await save();
  expect([e.view.settings.models.brain, tools(e)]).toEqual([B, true]);
});

test("a remote server's tools switch waits for a model in use there", async () => {
  await open([{ ref: A, name: "A" }], false);
  expect(root.querySelector<HTMLInputElement>('[name="endpoint-tools-router"]')!.disabled).toBe(false);
  listOn(root, "provider-brain").pick("Engine default");
  await save();
  expect(root.querySelector<HTMLInputElement>('[name="endpoint-tools-router"]')!.disabled).toBe(true);
});

test("tools can be turned off with a full list too", async () => {
  const e = await open(Array.from({ length: 50 }, (_, i) => ({ ref: B.replace("maker/b", `m${i}`), name: `m${i}` })), true);
  expect((await allowTools(e.api, A, false)).kind).toBe("ok");
  expect(tools(e)).toBe(false);
});

test("Undo of a tools tick takes the tools back from a model that was not listed", async () => {
  const e = await open(undefined, false);
  root.querySelector<HTMLInputElement>('[name="endpoint-tools-router"]')!.click();
  await save();
  expect(tools(e)).toBe(true);
  controller.undo();
  await save();
  expect(tools(e)).toBe(false);
});

test("a rejected save in between does not cost the model its tools", async () => {
  const e = await open(allowed, true);
  const real = e.api.fetchFn;
  e.api.fetchFn = (u, i) => (i?.method === "PUT" && String(i.body).includes('"brain":"openai-compat:@') ? Promise.resolve(new Response(JSON.stringify({ issues: ["models.brain: bad"] }), { status: 400 })) : real(u, i));
  await change("model-brain", "", "input");
  expect(e.puts).toEqual([]);
  await change("model-brain", "maker/a", "input");
  expect([e.view.settings.models.brain, tools(e)]).toEqual([A, true]);
});

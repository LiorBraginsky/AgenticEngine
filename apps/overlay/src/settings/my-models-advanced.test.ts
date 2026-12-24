import { afterEach, expect, test } from "bun:test";
import { createSettingsController, type SettingsController } from "./controller.js";
import { allowTools, switchModel } from "./my-models.js";
import { A, B, ROUTER, fakeEngine, flush, routerView, type FakeEngine } from "./my-models.test-util.js";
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
  controller = createSettingsController({ api: e.api, root, timers: { set: () => 0, clear: () => {} } });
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

test("a new address takes the tools away, whether or not the model in use was in the list", async () => {
  for (const list of [undefined, allowed]) {
    const e = await open(list, true);
    await change("endpoint-url-router", "https://other.example/v1", "input");
    expect([e.view.settings.endpoints["router"]?.baseUrl, tools(e)]).toEqual(["https://other.example/v1", false]);
    root.remove();
  }
});

test("a rename keeps the tools of an older install's model", async () => {
  const e = await open(undefined, true);
  await change("endpoint-name-router", "mine", "change");
  expect(e.view.settings.models.brain).toBe(A.replace("@router", "@mine"));
  expect(tools(e, "mine")).toBe(true);
});

test("Undo after another brain in Advanced brings the first model back with its tools", async () => {
  const e = await open(undefined, true);
  await change("model-brain", "maker/b", "input");
  expect([e.view.settings.models.brain, tools(e)]).toEqual([B, false]);
  controller.undo();
  await save();
  expect([e.view.settings.models.brain, tools(e)]).toEqual([A, true]);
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
  await change("provider-brain", "", "change");
  expect(root.querySelector<HTMLInputElement>('[name="endpoint-tools-router"]')!.disabled).toBe(true);
});

test("tools can be turned off with a full list too", async () => {
  const e = await open(Array.from({ length: 50 }, (_, i) => ({ ref: B.replace("maker/b", `m${i}`), name: `m${i}` })), true);
  expect((await allowTools(e.api, A, false)).kind).toBe("ok");
  expect(tools(e)).toBe(false);
});

test("Undo of a tools tick takes the tools back from an older install's model", async () => {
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

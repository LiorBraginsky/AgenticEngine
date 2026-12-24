import { expect, test } from "bun:test";
import { chooseMemoryModel, forgetTools, listModel, myModels, setServer, switchModel, useModels, type ListChange } from "./my-models.js";
import { connectedServices, modelRows } from "./model-service.js";
import { A, B, DEFAULT, LOCAL, OURS, ROUTER, fakeEngine, routerView } from "./my-models.test-util.js";
import type { SettingsView } from "./types.js";

const brain = (ref: string | null) => ({ models: { brain: ref, fast: ref, memory: null } });
const refs = (v: SettingsView): string[] => myModels(v).map((m) => m.ref);
const failed = (r: ListChange): string => (r.kind === "failed" ? r.text : "");

test("an install without a list shows the model it talks with, by its proper name", () => {
  expect(myModels(routerView(brain(null)))).toEqual([{ ref: DEFAULT, name: "claude-sonnet-4-6" }]);
  expect(myModels(routerView(brain(OURS)))).toEqual([{ ref: OURS, name: "Ours" }]);
});

test("a fresh install without a key lists nothing", () => {
  const v = routerView(brain(null));
  v.status.keys = v.status.keys.map((k) => ({ ...k, state: "missing" as const }));
  expect(myModels(v)).toEqual([]);
});

test("switching keeps the model you leave in the list, moves brain and fast, and leaves the memory choice alone", async () => {
  const e = fakeEngine(routerView({ models: { brain: OURS, fast: OURS, memory: LOCAL }, myModels: [{ ref: DEFAULT, name: "Sonnet" }] }));
  expect((await switchModel(e.api, DEFAULT)).kind).toBe("ok");
  expect(e.view.settings.models).toEqual({ brain: null, fast: null, memory: LOCAL });
  expect(refs(e.view).sort()).toEqual([DEFAULT, OURS].sort());
  expect((await switchModel(e.api, OURS)).kind).toBe("ok");
  expect(e.view.settings.models.brain).toBe(OURS);
});

test("tools go only to the model they were allowed for", async () => {
  const v = routerView({ ...brain(A), myModels: [{ ref: A, name: "A", tools: true }, { ref: B, name: "B" }] });
  v.settings.endpoints["router"] = { baseUrl: ROUTER, profile: "generic", tools: true };
  const e = fakeEngine(v);
  await switchModel(e.api, B);
  expect(e.view.settings.endpoints["router"]?.tools).toBe(false);
  await switchModel(e.api, A);
  expect(e.view.settings.endpoints["router"]?.tools).toBe(true);
});

test("an older install's allowed model keeps its tools, the one you switch to does not inherit them", async () => {
  const v = routerView({ ...brain(A), myModels: [{ ref: B, name: "B" }] });
  v.settings.endpoints["router"] = { baseUrl: ROUTER, profile: "generic", tools: true };
  const e = fakeEngine(v);
  await switchModel(e.api, B);
  expect(e.view.settings.endpoints["router"]?.tools).toBe(false);
  expect(e.view.settings.myModels).toEqual([{ ref: A, name: "a", tools: true }, { ref: B, name: "B" }]);
});

test("a local server's own tools switch is never touched, and a missing local server is added", async () => {
  const v = routerView({ ...brain(null), myModels: [{ ref: LOCAL, name: "qwen" }, { ref: "openai-compat:g.gguf@engine", name: "g" }] });
  v.settings.endpoints["ollama"] = { baseUrl: "http://127.0.0.1:11434/v1", profile: "ollama", tools: true };
  const e = fakeEngine(v);
  await switchModel(e.api, LOCAL);
  expect(e.view.settings.endpoints["ollama"]?.tools).toBe(true);
  await switchModel(e.api, "openai-compat:g.gguf@engine");
  expect(e.view.settings.endpoints["engine"]).toEqual({ baseUrl: "http://127.0.0.1:47781/v1", profile: "generic", tools: true });
});

test("a model without a key or without its server is refused and nothing is saved", async () => {
  const gone = "openai-compat:x@gone";
  const e = fakeEngine(routerView({ ...brain(null), myModels: [{ ref: A, name: "A" }, { ref: gone, name: "X" }] }, "missing"));
  expect(modelRows(e.view).map((r) => r.problem)).toStrictEqual([undefined, "No key", "Not connected"]);
  expect(failed(await switchModel(e.api, A))).toContain("no key");
  expect(failed(await switchModel(e.api, gone))).toContain("not connected");
  expect(failed(await chooseMemoryModel(e.api, A))).toContain("no key");
  expect(e.puts).toEqual([]);
});

test("the model in use cannot be removed; another one leaves only the list", async () => {
  const e = fakeEngine(routerView({ ...brain(A), myModels: [{ ref: A, name: "A" }, { ref: B, name: "B" }] }));
  expect(failed(await listModel(e.api, { ref: A, name: "A" }, false))).toContain("can't be removed");
  await listModel(e.api, { ref: B, name: "B" }, false);
  expect(refs(e.view)).toEqual([A]);
  expect(e.view.settings.endpoints["router"]).toBeDefined();
});

test("a full list says so instead of dropping a model", async () => {
  const full = Array.from({ length: 50 }, (_, i) => ({ ref: i === 0 ? A : `openai-compat:m${i}@router`, name: `m${i}` }));
  const e = fakeEngine(routerView({ ...brain(A), myModels: full }));
  expect(failed(await listModel(e.api, { ref: B, name: "B" }, true))).toContain("up to 50");
  expect(e.puts).toEqual([]);
});

test("a service set up again lists its model by the name the person saw", () => {
  const before = routerView(brain(null));
  const next = structuredClone(before.settings);
  useModels(next, { brain: A, fast: A, memory: null }, before, new Map([["maker/a", "Model A"]]));
  expect(next.myModels).toEqual([{ ref: DEFAULT, name: "claude-sonnet-4-6" }, { ref: A, name: "Model A" }]);
});

test("a full list still takes the model just set up and stays within the limit", () => {
  const full = Array.from({ length: 50 }, (_, i) => ({ ref: `openai-compat:m${i}@router`, name: `m${i}` }));
  const before = routerView({ ...brain("openai-compat:m0@router"), myModels: full });
  const next = structuredClone(before.settings);
  useModels(next, { brain: A, fast: A, memory: null }, before, new Map());
  expect(next.myModels).toHaveLength(50);
  expect(next.myModels?.at(-1)?.ref).toBe(A);
});

test("another address under the same server name takes the tools away from its models", () => {
  const before = routerView({ ...brain(A), myModels: [{ ref: A, name: "A", tools: true }, { ref: OURS, name: "O" }] });
  const same = structuredClone(before.settings);
  setServer(same, before, "router", { baseUrl: ROUTER, profile: "generic", tools: true });
  expect(same.myModels?.[0]?.tools).toBe(true);
  const moved = structuredClone(before.settings);
  setServer(moved, before, "router", { baseUrl: "https://other.example/v1", profile: "generic", tools: true });
  expect(moved.myModels?.[0]).toEqual({ ref: A, name: "A" });
  forgetTools(same, "router");
  expect(same.myModels?.[0]).toEqual({ ref: A, name: "A" });
});

test("connected services: every key, and the servers that need none", () => {
  const v = routerView({ ...brain(LOCAL), myModels: [{ ref: LOCAL, name: "qwen" }] });
  expect(connectedServices(v).map((s) => [s.name, s.note])).toEqual([["Claude", "Key in your Keychain"], ["Router", "Key in your Keychain"], ["Local app", "No key needed"]]);
});

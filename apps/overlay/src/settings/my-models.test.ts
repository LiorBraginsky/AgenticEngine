import { expect, test } from "bun:test";
import { answersNow } from "./answers-now.js";
import { mergeEdits } from "./merge.js";
import { allowTools, forgetTools, listModel, myModels, rememberWith, renameServer, setServer, switchModel, useModels, type ListChange } from "./my-models.js";
import { sampleView } from "./fixtures.test-util.js";
import { connectedBy, connectRows, KEY_PROBLEMS, modelRows, OWN_SERVER, serviceRows } from "./model-service.js";
import { A, B, DEFAULT, LOCAL, OURS, ROUTER, fakeEngine, routerView } from "./my-models.test-util.js";
import type { EngineSettings, SettingsView } from "./types.js";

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
  expect(e.puts).toEqual([]);
});

test("memory gets no model without a key or without its server, and a missing local server comes with its model", () => {
  const v = routerView({ models: { brain: null, fast: null, memory: LOCAL } }, "missing");
  const s = structuredClone(v.settings);
  for (const ref of [A, "openai-compat:x@gone"]) rememberWith(s, v, ref);
  expect(s).toEqual(v.settings);
  rememberWith(s, v, "openai-compat:g.gguf@engine");
  expect([s.models.memory, s.endpoints["engine"]?.baseUrl]).toEqual(["openai-compat:g.gguf@engine", "http://127.0.0.1:47781/v1"]);
  rememberWith(s, v, null);
  expect(s.models.memory).toBeNull();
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

test("a full list refuses the model just set up and says so, instead of dropping one", () => {
  const full = Array.from({ length: 50 }, (_, i) => ({ ref: `openai-compat:m${i}@router`, name: `m${i}` }));
  const before = routerView({ ...brain("openai-compat:m0@router"), myModels: full });
  const next = structuredClone(before.settings);
  expect(useModels(next, { brain: A, fast: A, memory: null }, before, new Map())).toContain("up to 50");
  expect(next.myModels).toEqual(full);
});

test("a full list and a model in use outside it: switching and tools say the list is full, nothing is lost", async () => {
  const full = Array.from({ length: 50 }, (_, i) => ({ ref: `openai-compat:m${i}@router`, name: `m${i}` }));
  const e = fakeEngine(routerView({ ...brain(A), myModels: full }));
  expect(failed(await allowTools(e.api, A, true))).toContain("up to 50");
  expect(failed(await switchModel(e.api, "openai-compat:m1@router"))).toContain("up to 50");
  expect(e.puts).toEqual([]);
});

const withTools = (list: EngineSettings["myModels"], tools: boolean, ref = A): EngineSettings => {
  const s = routerView({ ...brain(ref), ...(list ? { myModels: list } : {}) }).settings;
  s.endpoints["router"] = { baseUrl: ROUTER, profile: "generic", tools };
  return s;
};

test("changing the brain in Advanced leaves the tools behind, listed model or not", () => {
  for (const list of [undefined, [{ ref: A, name: "A", tools: true }, { ref: B, name: "B" }]]) {
    const base = withTools(list, true);
    const draft = { ...structuredClone(base), ...brain(B) };
    const out = mergeEdits(base, draft, base);
    expect([out.models.brain, out.endpoints["router"]?.tools]).toEqual([B, false]);
  }
});

test("undoing an older edit gives no tools to the model in use now, and keeps models added since", () => {
  const before = withTools([{ ref: A, name: "A", tools: true }, { ref: B, name: "B" }], true);
  const after = withTools([{ ref: A, name: "A" }, { ref: B, name: "B" }], false);
  const now = withTools([{ ref: A, name: "A" }, { ref: B, name: "B" }, { ref: OURS, name: "O" }], false, B);
  const out = mergeEdits(after, before, now);
  expect(out.endpoints["router"]?.tools).toBe(false);
  expect(out.myModels).toEqual([{ ref: A, name: "A", tools: true }, { ref: B, name: "B" }, { ref: OURS, name: "O" }]);
  expect(mergeEdits(after, before, { ...now, ...brain(A) }).endpoints["router"]?.tools).toBe(true);
});

test("a removed model stays removed when another window added one meanwhile", () => {
  const base = withTools([{ ref: A, name: "A" }, { ref: B, name: "B" }], false);
  const draft = withTools([{ ref: A, name: "A" }], false);
  const latest = withTools([{ ref: A, name: "A" }, { ref: B, name: "B" }, { ref: OURS, name: "O" }], false);
  expect(mergeEdits(base, draft, latest).myModels?.map((m) => m.ref)).toEqual([A, OURS]);
});

test("a server set up again gives the model still in use nothing new", () => {
  const before = routerView(brain(A));
  const next = structuredClone(before.settings);
  setServer(next, before, "router", { baseUrl: ROUTER, profile: "generic", tools: true });
  expect(next.endpoints["router"]?.tools).toBe(false);
});

test("a server renamed to a removed one's name: each model once, and no old tools", () => {
  const other = B.replace("@router", "@mine");
  const s = withTools([{ ref: A, name: "old A", tools: true }, { ref: OURS, name: "O", tools: true }, { ref: A.replace("@router", "@mine"), name: "A" }, { ref: other, name: "B" }], false);
  renameServer(s, "mine", "router");
  expect(s.myModels).toEqual([{ ref: OURS, name: "O" }, { ref: A, name: "A" }, { ref: B, name: "B" }]);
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

test("services: every connected one once, no row of its own for an app on this Mac; what is not connected waits on Connect a service", () => {
  const v = routerView({ ...brain(LOCAL), myModels: [{ ref: LOCAL, name: "qwen" }] });
  expect(serviceRows(v).map((s) => [s.name, s.key?.state])).toEqual([["Claude", "present"], ["Router", "present"]]);
  expect(connectRows(v).map((s) => [s.name, s.note])).toEqual([["ChatGPT", "API key"], [OWN_SERVER, "Any OpenAI-compatible server"]]);
  v.status.keys = v.status.keys.map((k) => ({ ...k, state: "missing" as const }));
  expect([serviceRows(v), connectRows(v).map((s) => s.name)]).toEqual([[], ["Claude", "ChatGPT", "Router", OWN_SERVER]]);
});

test("a key the Keychain refuses is still a connected service; a server of your own without its key is listed with that problem", () => {
  const v = routerView(brain(A), "denied");
  v.settings.endpoints["studio"] = { baseUrl: "https://studio.example/v1", profile: "generic" };
  v.status.keys.push({ name: "STUDIO", label: "studio", provider: "compat:studio", setCommand: "", state: "missing" });
  expect(serviceRows(v).map((s) => [s.id, KEY_PROBLEMS[s.key?.state ?? "present"]])).toStrictEqual([["anthropic", undefined], ["compat:router", "Keychain denied access"], ["compat:studio", "No key"]]);
});

test("one ChatGPT, two ways: a model by key and a model by subscription say which one they use", () => {
  const v = sampleView();
  v.catalog.providers.push({ vendor: "openai", label: "OpenAI (API key)", connection: "api-key", keyProvider: "openai", suggestedModels: ["gpt-a"] });
  v.status.keys.push({ name: "OPENAI_API_KEY", label: "OpenAI", provider: "openai", setCommand: "", state: "present" });
  v.settings = { ...v.settings, agent: "llm", models: { brain: "openai:gpt-a", fast: null, memory: null }, myModels: [{ ref: "openai:gpt-a", name: "A" }, { ref: "chatgpt:gpt-a", name: "A" }] };
  expect(modelRows(v).map((r) => r.service.name)).toEqual(["ChatGPT · API key", "ChatGPT · Subscription"]);
  expect(modelRows(v).map((r) => connectedBy(v, r.ref))).toEqual(["ChatGPT, with your API key", "ChatGPT, in your subscription"]);
  expect(serviceRows(v).map((s) => [s.id, s.name])).toEqual([["anthropic", "Claude"], ["openai", "ChatGPT"]]);
  v.status.keys = v.status.keys.filter((k) => k.provider !== "openai");
  v.settings = { ...v.settings, models: { brain: "chatgpt:gpt-a", fast: null, memory: null }, myModels: [{ ref: "chatgpt:gpt-a", name: "A" }] };
  expect(serviceRows(v).map((s) => [s.id, s.name])).toEqual([["anthropic", "Claude"], ["chatgpt", "ChatGPT"]]);
});

test("while the saved choice of model cannot be read, none counts as chosen and picking the default one names it", async () => {
  const lost = (): SettingsView => {
    const v = routerView({ ...brain(null), myModels: [{ ref: DEFAULT, name: "Sonnet" }, { ref: A, name: "A" }] });
    v.status.running.brain = { ref: null, error: "choose again" };
    return v;
  };
  expect(modelRows(lost()).map((r) => r.inUse)).toStrictEqual([false, false]);
  expect(answersNow(lost())).toMatchObject({ ok: false, title: "No model yet", problem: "choose again" });
  const e = fakeEngine(lost());
  expect((await switchModel(e.api, DEFAULT)).kind).toBe("ok");
  expect(e.puts.map((p) => p.models)).toEqual([{ brain: DEFAULT, fast: DEFAULT, memory: null }]);
  const next = structuredClone(lost().settings);
  useModels(next, { brain: null, fast: null, memory: null }, lost(), new Map());
  expect(next.models).toEqual({ brain: DEFAULT, fast: DEFAULT, memory: null });
});

import { afterEach, expect, test } from "bun:test";
import type { TaskRow, VoiceServiceView } from "@agentic/contracts";
import { answer } from "../ui/ask/ask.test-util.js";
import { pointsIn } from "../ui/tooltip/tooltip.test-util.js";
import { revisioned } from "./fixtures.test-util.js";
import { change, switchModel } from "./my-models.js";
import { touchedBy } from "./one-key.js";
import { BIG, modelsView, NORTH, service, TALKING, viewWith } from "./one-key.test-util.js";
import { openModels, tick, type ModelsHarness } from "./service-page.test-util.js";
import type { EngineSettings, ModelState, SettingsView } from "./types.js";
import { undoing } from "./undo-notice.js";

const YES = "Disconnect and delete key";
const SOUTH = "model:south";
const SOUTHERN = service({ id: "south", label: "Southwind", keyProvider: SOUTH });
const SMALL = "north:small";
const USED: Partial<EngineSettings> = { models: { brain: BIG, fast: BIG, memory: null }, myModels: [{ ref: BIG, name: "North Big" }, { ref: TALKING, name: "Sonnet" }] };
const TALKS: Partial<EngineSettings["voice"]> = { mode: "cloud", cloud: { services: ["north"], hear: { service: "north" }, speak: { service: "north", voice: "v1", name: "Ada" } } };

let open: ModelsHarness | undefined;
afterEach(() => {
  document.querySelector("dialog")?.remove();
  open?.close();
  open = undefined;
});

const reply = (body: unknown, status = 200): Promise<Response> => Promise.resolve(new Response(JSON.stringify(body), { status }));
const task = (ref: string, status: TaskRow["status"] = "working"): TaskRow => ({
  id: crypto.randomUUID(), title: "Compare", status, model: { ref, name: ref, service: null, local: false }, reason: null, retryAt: null, doing: null, resultLine: null,
  cost: { usd: null, unknownCalls: 0 }, card: null, createdAt: 1, updatedAt: 1, endedAt: null,
});

function view(voice: Partial<EngineSettings["voice"]> = TALKS, more: Partial<EngineSettings> = USED): SettingsView {
  const v = viewWith(voice, more);
  v.keyEntry = true;
  Object.assign(v.catalog.providers.find((p) => p.keyProvider === NORTH)!, { account: { company: "North Labs", place: "North Console", keysAt: "https://north.invalid/keys" } });
  v.catalog.providers.push({ vendor: "south", label: "Southwind", name: "Southwind", connection: "api-key", keyProvider: SOUTH, suggestedModels: ["big"], modelNames: { big: "South Big" } });
  v.status.keys.push({ name: "SOUTH", label: "Southwind", provider: SOUTH, setCommand: "", state: "present" });
  return v;
}

async function start(v = view(), { at = NORTH, tasks = [], services = [service(), SOUTHERN], states = {} }: { at?: string; tasks?: TaskRow[]; services?: VoiceServiceView[]; states?: Record<string, ModelState> } = {}) {
  const engine = revisioned(v);
  const sent: string[] = [];
  const on: { remove?: () => Promise<Response> | undefined; put?: () => Promise<Response> | undefined } = {};
  const setKey = (provider: string, state: "present" | "missing"): void => { v.status.keys = v.status.keys.map((k) => (k.provider === provider ? { ...k, state } : k)); };
  const api = {
    baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000,
    fetchFn: (url: string, init?: RequestInit): Promise<Response> => {
      const path = new URL(url).pathname;
      const body = typeof init?.body === "string" ? init.body : "";
      if (path === "/settings/key/remove") {
        sent.push(`delete ${body}`);
        const own = on.remove?.();
        if (own !== undefined) return own;
        setKey((JSON.parse(body) as { provider: string }).provider, "missing");
        return engine.fetchFn(url);
      }
      if (init?.method === "PUT") {
        sent.push("save");
        const own = on.put?.();
        if (own !== undefined) return own;
      }
      if (path === "/settings/voice-services") return reply({ services });
      if (path.startsWith("/settings/voice-models")) return reply(modelsView(states));
      if (path === "/settings/remote-models") return reply({ reachable: true, models: [] });
      return engine.fetchFn(url, init);
    },
  };
  const m = (open = await openModels(api, { tasks }));
  const go = async (id: string): Promise<void> => {
    m.open(id);
    await tick();
  };
  await go(at);
  const find = (name: string): HTMLButtonElement | null => (name === "toast-undo" ? m.root : m.card()).querySelector<HTMLButtonElement>(`[name="${name}"]`);
  const press = async (name: string): Promise<void> => {
    const button = find(name)!;
    button.focus();
    button.click();
    await tick();
  };
  return {
    m, api, engine, sent, on, go, find, press, setKey,
    has: (...names: string[]): boolean[] => names.map((name) => find(name) !== null),
    said: () => m.root.querySelector("[data-toast] .st-toast-text")?.textContent,
    note: (name: string) => m.card().querySelector(`[data-note="${name}"]`)?.textContent,
    asks: () => [...document.querySelectorAll("dialog[open] h2, dialog[open] .ds-ask-text > p")].map((n) => n.textContent),
    say: async (word: string): Promise<void> => {
      answer(word);
      await tick();
    },
    jobs: () => {
      const { models, voice } = engine.get();
      return [models.brain, models.memory, voice.cloud?.hear?.service, voice.cloud?.speak?.service];
    },
  };
}

test("Disconnect asks first, says what stops and starts on Cancel; Cancel and Escape send nothing", async () => {
  const p = await start(view(), { tasks: [task(BIG), task(SMALL), task(SMALL, "waiting"), task(SMALL, "done"), task(TALKING)] });
  await p.press("disconnect");
  expect(p.asks()).toEqual([
    "Disconnect Northwind?",
    "Engine deletes your Northwind key from the Keychain on this Mac. To use Northwind again, paste a key again.",
    "Sonnet will answer you and remember for you. Listening and speaking go back to this Mac. 2 tasks set to Northwind stop. 1 task Northwind does now goes on with Sonnet, or stops if you set it to Northwind. North Big can't do tasks any more.",
    "The key stays valid at North Labs. To switch it off everywhere, delete it there too.",
  ]);
  expect(document.activeElement?.textContent).toBe("Cancel");
  await p.say("Cancel");
  await p.press("disconnect");
  document.querySelector("dialog")!.close();
  await tick();
  expect([p.sent, p.jobs(), document.activeElement === p.find("disconnect")]).toEqual([[], [BIG, null, "north", "north"], true]);
});

test("models that have to be downloaded to go on without the service are named in the question", async () => {
  const p = await start(view(), { states: { "whisper-large-v3-turbo": { state: "missing", bytes: 0 } } });
  await p.press("disconnect");
  expect(p.asks()[2]).toContain("Listening and speaking go back to this Mac. Engine will download 1.6 GB for this. Until then it may not hear you, and the macOS voice may speak.");
});

test("after a yes the jobs are given back in one save, then the key is deleted, and the page asks for a key again", async () => {
  const p = await start();
  await p.press("disconnect");
  await p.say(YES);
  expect(p.sent).toEqual(["save", `delete {"provider":"${NORTH}"}`]);
  expect([p.jobs(), p.engine.get().voice.cloud]).toStrictEqual([[null, null, undefined, undefined], { services: [] }]);
  expect([p.note("disconnected"), document.activeElement?.getAttribute("data-note")]).toEqual(["✓ Disconnected. Your Northwind key is gone from the Keychain on this Mac.", "disconnected"]);
  expect([p.find("setup-key")?.getAttribute("type"), p.has("disconnect")]).toEqual(["password", [false]]);
});

test("no Undo and no Put back gives a job to a service whose key was deleted", async () => {
  const p = await start(view({ ...TALKS, cloud: { services: ["north"], speak: { service: "north", voice: "v1", name: "Ada" } } }));
  const jobs = (): boolean => JSON.stringify(p.jobs()).includes("north");
  const before = structuredClone(p.engine.get());
  await p.press("one-key listens");
  p.m.controller.edit((s) => { delete s.voice.cloud?.hear; });
  await p.m.controller.flush();
  await p.go(SOUTH);
  await p.press("one-key thinks");
  await p.press("one-key speaks");
  const south = structuredClone(p.engine.get());
  expect(p.has("toast-undo")).toEqual([true]);
  await p.go(NORTH);
  await p.press("disconnect");
  await p.say(YES);
  expect([p.has("toast-undo", "one-key-put-back"), p.m.controller.undo(), jobs()]).toEqual([[false, false], false, false]);
  await p.go(SOUTH);
  for (const name of ["toast-undo", "one-key-put-back"]) {
    p.find(name)?.click();
    await tick();
    expect(jobs()).toBe(false);
  }
  p.engine.set({ ...p.engine.get(), agent: south.agent, models: { ...south.models, memory: null }, myModels: south.myModels! });
  const undo = await change(p.api, undoing({ said: "", touched: touchedBy({ ...p.engine.get(), models: before.models }, p.engine.get()) }));
  expect([undo.kind, jobs()]).toEqual(["failed", false]);
});

test("a job another service took over does not go back to one without its key: not by Undo, not by the switch", async () => {
  const p = await start(view({ ...TALKS, cloud: { services: ["north"], hear: { service: "north" } } }, { ...USED, models: { brain: BIG, fast: BIG, memory: TALKING } }));
  await p.go(SOUTH);
  await p.press("one-key listens");
  await p.press("one-key thinks");
  expect(p.has("toast-undo")).toEqual([true]);
  await p.go(NORTH);
  await p.press("disconnect");
  await p.say(YES);
  await p.go(SOUTH);
  expect([p.has("toast-undo"), p.jobs()]).toStrictEqual([[false], ["south:big", TALKING, "south", undefined]]);
  await p.press("one-key listens");
  await p.press("one-key thinks");
  expect(p.jobs()).toStrictEqual([null, TALKING, undefined, undefined]);
});

test("a key pasted again starts afresh: nothing from before Disconnect can be undone", async () => {
  const p = await start();
  await p.press("stop-using");
  expect(p.has("toast-undo")).toEqual([true]);
  await p.press("disconnect");
  await p.say(YES);
  p.setKey(NORTH, "present");
  await p.m.controller.load();
  await tick();
  expect(p.has("disconnect", "toast-undo", "one-key-put-back")).toEqual([true, false, false]);
});

test("a switch pressed while the key is being deleted gives no job back to the service, even if the key stays", async () => {
  const p = await start();
  const wait = Promise.withResolvers<Response>();
  p.on.remove = () => wait.promise;
  await p.press("disconnect");
  await p.say(YES);
  expect([p.find("disconnect")?.disabled, p.find("disconnect")?.textContent]).toEqual([true, "Disconnecting…"]);
  await p.m.controller.load();
  await p.press("one-key listens");
  wait.resolve(await reply({ error: "not_removed" }, 422));
  await tick();
  expect([p.sent.filter((s) => s === "save").length, p.jobs()]).toStrictEqual([1, [null, null, undefined, undefined]]);
});

test("when the jobs can't be saved nothing is deleted, and the page says so", async () => {
  const p = await start();
  p.on.put = () => reply({ issues: ["no room"] }, 400);
  await p.press("disconnect");
  await p.say(YES);
  expect([p.sent, p.note("not-disconnected"), p.find("disconnect")?.disabled]).toEqual([["save"], "Nothing is deleted. no room", false]);
});

test("settings that changed behind the question are not touched and the key stays", async () => {
  const p = await start();
  await p.press("disconnect");
  const other = structuredClone(p.engine.get());
  other.models.memory = SMALL;
  p.engine.set(other);
  await p.say(YES);
  expect([p.sent, p.engine.get(), p.note("not-disconnected")]).toEqual([[], other, "Nothing is deleted. These settings changed meanwhile. Look at the list again."]);
});

test("a key that stays is told as staying: the jobs stay given back and Disconnect can be pressed again", async () => {
  const p = await start();
  const fail = (error: string, status = 422) => () => reply({ error, detail: "from the engine" }, status);
  const says = async (): Promise<string | null | undefined> => {
    await p.press("disconnect");
    await p.say(YES);
    expect([p.note("disconnected"), document.activeElement?.getAttribute("data-note")]).toStrictEqual([undefined, "not-disconnected"]);
    return p.note("not-disconnected");
  };
  p.on.remove = fail("not_removed");
  expect(await says()).toBe("Engine stopped using Northwind, but the key is still in your Keychain. Try again, or delete NORTH in Keychain Access.");
  expect([p.jobs(), p.engine.get().myModels?.[0]?.tasks]).toStrictEqual([[null, null, undefined, undefined], false]);
  p.on.remove = fail("not_checked");
  expect(await says()).toBe("Engine couldn't check whether the key is gone. Try again, or look for NORTH in Keychain Access.");
  p.on.remove = fail("still_in_use", 500);
  expect(await says()).toBe("from the engine");
  p.on.remove = () => Promise.reject(new Error("no answer"));
  expect(await says()).toBe("Engine did not say whether the key is gone. Try again.");
  delete p.on.remove;
  await p.press("disconnect");
  await p.say(YES);
  expect([p.note("not-disconnected"), p.note("disconnected")?.slice(0, 14)]).toStrictEqual([undefined, "✓ Disconnected"]);
});

test("the second press of a double click does not answer the question that opened under it, and opens no second one", async () => {
  const p = await start();
  const pressAt = async (el: HTMLElement, x: number, after = 0): Promise<void> => {
    const e = new window.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: 40 });
    if (after > 0) Object.defineProperty(e, "timeStamp", { value: performance.now() + after });
    el.dispatchEvent(e);
    await tick();
  };
  const yes = (): HTMLElement => document.querySelector<HTMLElement>('[name="ask-yes"]')!;
  const opener = p.find("disconnect")!;
  opener.click();
  await pressAt(opener, 300);
  expect(document.querySelectorAll("dialog[data-question]").length).toBe(1);
  await pressAt(yes(), 302);
  expect([p.sent, document.querySelectorAll("dialog[data-question]").length]).toEqual([[], 1]);
  await pressAt(yes(), 302, 5000);
  expect([p.sent.at(-1), p.note("disconnected") !== undefined]).toEqual([`delete {"provider":"${NORTH}"}`, true]);
});

test("a key that is gone but still in use is told, also when the page already shows the form for a new key", async () => {
  const p = await start();
  p.on.remove = () => {
    p.setKey(NORTH, "missing");
    return reply({ error: "still_in_use", detail: "The key is deleted. Restart Engine." }, 500);
  };
  await p.press("disconnect");
  await p.say(YES);
  expect([p.note("not-disconnected"), p.note("disconnected"), document.activeElement?.getAttribute("data-note")]).toStrictEqual(["The key is deleted. Restart Engine.", undefined, "not-disconnected"]);
});

test("an answer that was lost after the key was deleted counts as deleted", async () => {
  const p = await start();
  p.on.remove = () => {
    p.setKey(NORTH, "missing");
    return Promise.reject(new Error("lost"));
  };
  await p.press("disconnect");
  await p.say(YES);
  expect([p.note("disconnected") !== undefined, p.note("not-disconnected")]).toStrictEqual([true, undefined]);
});

test("with no other model Stop using opens Thinks and changes nothing, and Disconnect still takes the key back and says nothing will answer", async () => {
  const v = view({}, { ...USED, myModels: [{ ref: BIG, name: "North Big" }, { ref: TALKING, name: "Sonnet", paused: true }] });
  const p = await start(v);
  await p.press("stop-using");
  expect([p.m.at(), p.sent]).toEqual(["thinks", []]);
  await p.go(NORTH);
  await p.press("disconnect");
  expect(p.asks()[2]).toBe("Nothing will answer you until you choose another model. North Big can't do tasks any more, and no other model is left for them.");
  p.on.remove = () => reply({ error: "not_removed" }, 422);
  await p.say(YES);
  expect(p.note("not-disconnected")).toBe("Northwind still has a job, and the key is still in your Keychain. Try again, or delete NORTH in Keychain Access.");
  delete p.on.remove;
  await p.press("disconnect");
  await p.say(YES);
  expect([p.sent.at(-1), p.note("disconnected") !== undefined]).toEqual([`delete {"provider":"${NORTH}"}`, true]);
});

test("Stop using is one save: every job and the tasks go, the key and the models stay, and Undo brings all of it back", async () => {
  const v = view(TALKS, { ...USED, myModels: [...USED.myModels!, { ref: SMALL, name: "North Small", paused: true }] });
  const p = await start(v);
  const before = structuredClone(p.engine.get());
  expect([p.find("stop-using")?.classList.contains("ds-btn-danger"), p.find("disconnect")?.classList.contains("ds-btn-danger")]).toEqual([false, true]);
  expect(pointsIn(p.find("stop-using")!.closest<HTMLElement>(".field")).map((f) => f.text)).toEqual(["Sonnet will answer you and remember for you. Listening and speaking go back to this Mac. Northwind gets no new tasks. The ones it does now go on."]);
  await p.press("stop-using");
  expect([p.sent, p.jobs()]).toStrictEqual([["save"], [null, null, undefined, undefined]]);
  expect(p.engine.get().myModels).toEqual([{ ref: BIG, name: "North Big", tasks: false }, { ref: TALKING, name: "Sonnet" }, { ref: SMALL, name: "North Small", paused: true }]);
  expect([p.said(), p.has("stop-using", "disconnect")]).toEqual(["Northwind is not used now. Sonnet answers you and remembers for you. Listening and speaking went back to this Mac.", [false, true]]);
  await p.press("toast-undo");
  expect(JSON.parse(JSON.stringify(p.engine.get()))).toEqual(JSON.parse(JSON.stringify(before)));
});

test("a key that comes from the environment can't be disconnected here, and the page says where to remove it", async () => {
  const v = view();
  v.status.keys = v.status.keys.map((k) => (k.provider === NORTH ? { ...k, inEnv: true as const } : k));
  const p = await start(v);
  expect([p.has("disconnect"), p.note("in-env")]).toEqual([[false], "A key still comes from NORTH in the environment. Remove it there."]);
});

test("a variable that fixes the model is named in the question, for Engine can't move that job", async () => {
  const v = view({}, USED);
  v.status.overriddenByEnv = ["AGENTIC_MODEL_BRAIN"];
  v.status.running.brain = { ref: BIG, error: null };
  const p = await start(v);
  await p.press("disconnect");
  expect(p.asks()[2]).toContain("AGENTIC_MODEL_BRAIN is set on this Mac, so Engine can't choose another model for the job where Northwind answers you.");
});

test("a plan without a key has nothing to disconnect; with a key too, only the jobs of the key move", async () => {
  const PLAN = "chatgpt:p-1";
  const plan = (keyState: "present" | "missing"): SettingsView => {
    const v = view({ mode: "cloud", cloud: { services: ["openai"], hear: { service: "openai" } } }, { models: { brain: PLAN, fast: PLAN, memory: "openai:o-1" }, myModels: [{ ref: PLAN, name: "Model P" }, { ref: "openai:o-1", name: "Model O" }] });
    v.catalog.providers = [
      ...v.catalog.providers.filter((p) => p.vendor !== "chatgpt" && p.vendor !== "openai"),
      { vendor: "openai", label: "OpenAI", connection: "api-key", keyProvider: "openai", suggestedModels: ["o-1"], modelNames: { "o-1": "Model O" } },
      { vendor: "chatgpt", label: "ChatGPT", connection: "sign-in", suggestedModels: ["p-1"], modelNames: { "p-1": "Model P" } },
    ];
    v.status.keys.push({ name: "OPENAI", label: "OpenAI", provider: "openai", setCommand: "", state: keyState });
    return v;
  };
  const at = { at: "openai", services: [service({ id: "openai", label: "OpenAI", keyProvider: "openai" })] };
  const alone = await start(plan("missing"), at);
  expect([alone.has("disconnect", "stop-using"), alone.note("plan-only")]).toEqual([[false, false], "You use your plan, there is no key here."]);
  open?.close();
  const both = await start(plan("present"), at);
  expect(both.note("plan-only")).toBeUndefined();
  await both.press("disconnect");
  await both.say(YES);
  expect(both.jobs()).toStrictEqual([PLAN, null, undefined, undefined]);
});

test("the key of a service that is reached through a server is deleted with the address of that server", async () => {
  const v = view({}, {});
  const server = { name: "router", baseUrl: "https://router.invalid/v1", profile: "generic" as const };
  v.catalog.providers.push({ vendor: "openai-compat", label: "Router", name: "Router", connection: "api-key", keyProvider: "compat:router", endpoint: server, suggestedModels: ["maker/a"] });
  v.settings.endpoints["router"] = { baseUrl: server.baseUrl, profile: "generic" };
  v.status.keys.push({ name: "ROUTER", label: "Router", provider: "compat:router", setCommand: "", state: "present" });
  const p = await start(v, { at: "compat:router" });
  await p.press("disconnect");
  expect(p.asks()[2]).toBe("Router does nothing for you now, so nothing else changes.");
  await p.say(YES);
  expect(p.sent).toEqual([`delete {"provider":"compat:router","address":"${server.baseUrl}"}`]);
});

test("a model that lost its key can't be given a job from My models either", async () => {
  const v = view({}, { ...USED, models: { brain: null, fast: null, memory: null } });
  v.status.keys = v.status.keys.map((k) => (k.provider === NORTH ? { ...k, state: "missing" as const } : k));
  const p = await start(v);
  expect((await switchModel(p.api, BIG)).kind).toBe("failed");
});

const LAB = "compat:lab";
const LAB_BIG = "openai-compat:big@lab";
const LAB_URL = "https://lab.invalid/v1";
const REMOVE = "endpoint-remove-lab";
const REMOVE_YES = "Remove and delete key";

function labView(baseUrl = LAB_URL, more: Partial<EngineSettings> = {}): SettingsView {
  const v = view({}, { models: { brain: LAB_BIG, fast: LAB_BIG, memory: null }, myModels: [{ ref: LAB_BIG, name: "Lab Big" }, { ref: TALKING, name: "Sonnet" }], ...more });
  v.settings.endpoints["lab"] = { baseUrl, profile: "generic" };
  if (baseUrl.startsWith("https:")) v.status.keys.push({ name: "COMPAT_LAB", label: "lab", provider: LAB, setCommand: "", state: "present" });
  return v;
}

test("Remove of an own server asks first and says what happens to its key, its jobs and its models; Cancel sends nothing", async () => {
  const p = await start(labView(), { at: LAB, tasks: [task(LAB_BIG)] });
  await p.press(REMOVE);
  expect(p.asks()).toEqual([
    "Remove lab?",
    "Engine deletes the key of lab from the Keychain on this Mac and takes the server out of your settings. To use it again, add it with its key again.",
    "Sonnet will answer you and remember for you. 1 task lab does now goes on with Sonnet, or stops if you set it to lab. Lab Big can't do tasks any more. The models of lab stay in My models, but can't be used.",
    "The key stays valid on the server. To switch it off everywhere, delete it there too.",
  ]);
  expect(document.activeElement?.textContent).toBe("Cancel");
  await p.say("Cancel");
  expect([p.sent, p.m.at(), Object.hasOwn(p.engine.get().endpoints, "lab")]).toEqual([[], "service", true]);
});

test("after a yes the jobs are given back, then the key is deleted with the server's address, then the server goes, and no Undo brings it back", async () => {
  const p = await start(labView(), { at: LAB });
  const atDelete: unknown[] = [];
  p.on.remove = () => {
    atDelete.push([p.jobs()[0], Object.hasOwn(p.engine.get().endpoints, "lab")]);
    return undefined;
  };
  p.m.controller.edit((s) => { s.endpoints["lab"]!.tools = true; });
  await p.m.controller.flush();
  p.sent.length = 0;
  await p.press(REMOVE);
  await p.say(REMOVE_YES);
  expect([p.sent, atDelete]).toEqual([["save", `delete {"provider":"${LAB}","address":"${LAB_URL}"}`, "save"], [[null, true]]]);
  expect([p.m.at(), Object.hasOwn(p.engine.get().endpoints, "lab"), p.m.controller.undo(), p.jobs()[0]]).toEqual(["models", false, false, null]);
});

test("a server whose key stays is not removed: the page says both, and Remove can be pressed again", async () => {
  const p = await start(labView(), { at: LAB });
  p.on.remove = () => reply({ error: "not_removed" }, 422);
  await p.press(REMOVE);
  await p.say(REMOVE_YES);
  expect([p.note("not-disconnected"), document.activeElement?.getAttribute("data-note")]).toEqual(["Engine stopped using lab, but the key is still in your Keychain. Try again, or delete COMPAT_LAB in Keychain Access. The server is still in your settings.", "not-disconnected"]);
  expect([p.m.at(), p.jobs()[0], Object.hasOwn(p.engine.get().endpoints, "lab"), p.find(REMOVE)?.disabled]).toEqual(["service", null, true, false]);
  delete p.on.remove;
  await p.press(REMOVE);
  await p.say(REMOVE_YES);
  expect([p.m.at(), Object.hasOwn(p.engine.get().endpoints, "lab")]).toEqual(["models", false]);
});

test("when the first save fails nothing is deleted or removed; when the last one fails the page says the key is gone and the server is not", async () => {
  const p = await start(labView(), { at: LAB });
  p.on.put = () => reply({ issues: ["no room"] }, 400);
  await p.press(REMOVE);
  await p.say(REMOVE_YES);
  expect([p.sent, p.note("not-disconnected")]).toEqual([["save"], "Nothing is removed. no room"]);
  delete p.on.put;
  p.on.remove = () => {
    p.on.put = () => reply({ issues: ["no room"] }, 400);
    return undefined;
  };
  await p.press(REMOVE);
  await p.say(REMOVE_YES);
  expect([p.note("not-disconnected"), Object.hasOwn(p.engine.get().endpoints, "lab")]).toEqual(["The key is deleted, but the server is still in your settings. Press Remove again. no room", true]);
  delete p.on.remove;
  delete p.on.put;
  await p.press(REMOVE);
  expect(p.asks()[1]).toBe("Engine takes this server out of your settings. To use it again, add it again.");
  await p.say("Remove");
  expect([p.m.at(), Object.hasOwn(p.engine.get().endpoints, "lab")]).toEqual(["models", false]);
});

test("a server whose address changed while its key was being deleted stays, and a job given to it meanwhile is given back", async () => {
  const p = await start(labView(), { at: LAB });
  const meanwhile = (edit: (s: EngineSettings) => void) => () => {
    const s = structuredClone(p.engine.get());
    edit(s);
    p.engine.set(s);
    return undefined;
  };
  p.on.remove = meanwhile((s) => { s.endpoints["lab"]!.baseUrl = "https://other.invalid/v1"; });
  await p.press(REMOVE);
  await p.say(REMOVE_YES);
  expect([p.note("not-disconnected"), p.engine.get().endpoints["lab"]?.baseUrl]).toEqual(["The key is deleted, but the server is still in your settings. Press Remove again. Its name or address changed meanwhile.", "https://other.invalid/v1"]);
  p.on.remove = meanwhile((s) => { s.models = { brain: LAB_BIG, fast: LAB_BIG, memory: LAB_BIG }; });
  await p.press(REMOVE);
  await p.say("Remove");
  expect([p.jobs().slice(0, 2), Object.hasOwn(p.engine.get().endpoints, "lab")]).toEqual([[null, null], false]);
});

test("a server on this Mac has no key: only its jobs go back and it is taken out", async () => {
  const p = await start(labView("http://127.0.0.1:1234/v1"), { at: LAB });
  await p.press(REMOVE);
  expect(p.asks()).toEqual(["Remove lab?", "Engine takes this server out of your settings. To use it again, add it again.", "Sonnet will answer you and remember for you. Lab Big can't do tasks any more. The models of lab stay in My models, but can't be used."]);
  await p.say("Remove");
  expect([p.sent, p.jobs()[0], Object.hasOwn(p.engine.get().endpoints, "lab")]).toEqual([["save", "save"], null, false]);
});

test("an address that could not be saved does not bring a removed server back", async () => {
  const p = await start(labView(), { at: LAB });
  p.on.put = () => (p.m.controller.draft()?.endpoints["lab"]?.baseUrl === "nonsense" ? reply({ issues: ["bad address"] }, 400) : undefined);
  p.m.controller.edit((s) => { s.endpoints["lab"]!.baseUrl = "nonsense"; });
  await p.m.controller.flush();
  await p.press(REMOVE);
  await p.say(REMOVE_YES);
  await p.m.controller.flush();
  await tick();
  expect([p.m.at(), Object.hasOwn(p.engine.get().endpoints, "lab"), Object.hasOwn(p.m.controller.draft()!.endpoints, "lab"), p.m.controller.unsaved()]).toEqual(["models", false, false, false]);
  expect(p.sent.filter((s) => s.startsWith("delete"))).toEqual([`delete {"provider":"${LAB}","address":"${LAB_URL}"}`]);
});

test("no Undo gives a job to a server that was removed, even one Engine knows from its catalog", async () => {
  const LOCAL_BIG = "openai-compat:big@ollama";
  const v = view({}, { models: { brain: LOCAL_BIG, fast: LOCAL_BIG, memory: TALKING }, myModels: [{ ref: LOCAL_BIG, name: "Local Big" }, { ref: "south:big", name: "South Big" }, { ref: TALKING, name: "Sonnet" }] });
  v.catalog.localServers = [{ name: "ollama", label: "Ollama", ...v.settings.endpoints["ollama"]! }];
  const p = await start(v, { at: SOUTH });
  await p.press("one-key thinks");
  expect(p.has("toast-undo")).toEqual([true]);
  await p.go("compat:ollama");
  await p.press("endpoint-remove-ollama");
  await p.say("Remove");
  await p.go(SOUTH);
  expect([p.has("toast-undo"), Object.hasOwn(p.engine.get().endpoints, "ollama")]).toEqual([[false], false]);
});

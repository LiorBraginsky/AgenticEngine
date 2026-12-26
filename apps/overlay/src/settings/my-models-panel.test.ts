import { afterEach, expect, test } from "bun:test";
import { listOn } from "../ui/dropdown/dropdown.test-util.js";
import { ENGINE_LOCAL_SERVER } from "./local-servers.js";
import type { AnswersNow } from "./answers-now.js";
import { mountMyModels, type MyModelsPanel } from "./my-models-panel.js";
import { A, B, DEFAULT, OURS, fakeEngine, flush, routerView, type FakeEngine } from "./my-models.test-util.js";

let host: HTMLElement;
let now: AnswersNow | undefined;
let panel: MyModelsPanel;
let calls: string[];
afterEach(() => host.remove());

async function mount(e: FakeEngine): Promise<void> {
  host = document.createElement("section");
  document.body.appendChild(host);
  calls = [];
  now = undefined;
  const mine = document.createElement("div");
  const memory = document.createElement("div");
  host.append(mine, memory);
  panel = mountMyModels(mine, { api: e.api, memory, onSaved: () => calls.push("saved"), onAnswer: (a) => { now = a; } });
  await panel.refresh();
  await flush();
}

const q = <T extends HTMLElement>(sel: string): T => {
  const n = host.querySelector<T>(sel);
  if (n === null) throw new Error(`no ${sel}`);
  return n;
};
const click = async (sel: string): Promise<void> => {
  q(sel).click();
  await flush();
};
const row = (ref: string): string => `.ml-row[data-model="${ref}"]`;
const inUse = (): (string | undefined)[] => [...host.querySelectorAll<HTMLElement>('[role="radio"][aria-checked="true"]')].map((r) => r.dataset["model"]);
const two = () => routerView({ models: { brain: A, fast: A, memory: null }, myModels: [{ ref: A, name: "Model A" }, { ref: OURS, name: "Ours" }] });

test("one click talks with another model; the one in use has no Remove", async () => {
  const e = fakeEngine(two());
  await mount(e);
  expect(inUse()).toEqual([A]);
  expect(host.querySelectorAll('[data-action="remove"]')).toHaveLength(1);
  q(row(OURS)).focus();
  await click(row(OURS));
  expect(inUse()).toEqual([OURS]);
  expect(e.view.settings.models.brain).toBe(OURS);
  expect((document.activeElement as HTMLElement).dataset["model"]).toBe(OURS);
  expect(calls).toEqual(["saved"]);
});

test("a switch that was not saved says so and stays on the old model", async () => {
  const e = fakeEngine(two());
  await mount(e);
  e.down = true;
  await click(row(OURS));
  expect(q('[data-note="failed"]').textContent).toContain("unreachable");
  expect(inUse()).toEqual([A]);
  e.down = false;
  await click(row(OURS));
  expect(inUse()).toEqual([OURS]);
  expect(host.querySelector('[data-note="failed"]')).toBeNull();
});

test("tools are offered for a model of ours not suggested, with the warning, and stay with that model", async () => {
  const e = fakeEngine(two());
  await mount(e);
  await click('[name="my-model-tools"]');
  expect(e.view.settings.endpoints["router"]?.tools).toBe(true);
  expect(e.view.settings.myModels?.find((m) => m.ref === A)?.tools).toBe(true);
  expect(host.querySelector('[data-note="tools-warning"]')).not.toBeNull();
  await click(row(OURS));
  expect(e.view.settings.endpoints["router"]?.tools).toBe(false);
  expect(host.querySelector('[name="my-model-tools"]')).toBeNull();
});

test("memory can use another of my models or follow the one that talks", async () => {
  const e = fakeEngine(two());
  await mount(e);
  const pick = listOn(host, "my-memory-model");
  expect(pick.labels()).toEqual(["Same as talking", "Model A · Router", "Ours · Router"]);
  pick.pick("Ours · Router");
  expect(listOn(host, "my-memory-model").trigger.disabled).toBe(true);
  await flush();
  expect(e.view.settings.models).toEqual({ brain: A, fast: A, memory: OURS });
  const again = listOn(host, "my-memory-model");
  expect([again.trigger.disabled, again.trigger.value, document.activeElement === again.trigger]).toEqual([false, OURS, true]);
  again.open();
  await panel.refresh();
  expect(document.activeElement === listOn(host, "my-memory-model").trigger).toBe(true);
  expect(e.view.settings.models.memory).toBe(OURS);
});

test("a long memory list is searched; a reload without news leaves it open, one with news closes it, saves nothing and leaves the keyboard on it", async () => {
  const e = fakeEngine(routerView({ models: { brain: A, fast: A, memory: null }, myModels: [A, ...Array.from({ length: 11 }, (_, i) => B.replace("maker/b", `m${i}`))].map((ref, i) => ({ ref, name: `Model ${i}` })) }));
  await mount(e);
  listOn(host, "my-memory-model").open();
  expect(document.activeElement?.className).toBe("dd-input");
  await panel.refresh();
  expect(listOn(host, "my-memory-model").isOpen()).toBe(true);
  e.view.settings.myModels?.pop();
  await panel.refresh();
  const list = listOn(host, "my-memory-model");
  expect([list.isOpen(), document.activeElement === list.trigger, e.view.settings.models.memory]).toEqual([false, true, null]);
});

test("Add a model: ticks from every connected service, saved at once, the model in use stays ticked", async () => {
  const e = fakeEngine(two());
  await mount(e);
  await click('[data-action="add"]');
  const listed = [...host.querySelectorAll<HTMLElement>('[role="checkbox"]')];
  expect(listed.map((r) => [r.dataset["model"], r.getAttribute("aria-checked")])).toEqual([
    ["openai-compat:qwen3:8b@ollama", "false"], [DEFAULT, "false"], [OURS, "true"], [A, "true"], [B, "false"],
  ]);
  await click(row(B));
  await click(row(OURS));
  await click(row(A));
  expect(e.view.settings.myModels?.map((m) => m.ref)).toEqual([A, B]);
  expect(e.view.settings.models.brain).toBe(A);
  await click('[data-action="done"]');
  expect([...host.querySelectorAll('[role="radio"] .ml-name')].map((n) => n.textContent)).toEqual(["Model A", "Model B"]);
});

test("Add a model: a tick that was not saved goes back and says why", async () => {
  const e = fakeEngine(two());
  await mount(e);
  await click('[data-action="add"]');
  e.down = true;
  await click(row(B));
  expect(q(row(B)).getAttribute("aria-checked")).toBe("false");
  expect(q('[data-note="failed"]').hidden).toBe(false);
});

test("Add a model: when a full list does not load, the suggested ones are offered and the screen says so", async () => {
  const e = fakeEngine(two());
  e.remote = { reachable: false, reason: "unreachable" };
  await mount(e);
  await click('[data-action="add"]');
  expect(host.querySelector(row(OURS))).not.toBeNull();
  expect(host.textContent).toContain("The full list from Router didn't load");
});

test("the band names the model picked last and how it is connected, and only that row says Answers you", async () => {
  await mount(fakeEngine(two()));
  expect(now).toMatchObject({ ok: true, title: "Model A", line: "Answers you now. Router, with your API key." });
  await click(row(OURS));
  expect(now?.title).toBe("Ours");
  expect([...host.querySelectorAll('[role="radio"]')].map((r) => [r.querySelector(".ml-name")?.textContent, r.querySelector(".mm-now")?.textContent ?? ""])).toEqual([["Model A", ""], ["Ours", "Answers you"]]);
});

const onThisMac = (server: string, label: string) => {
  const v = routerView({ models: { brain: `openai-compat:small@${server}`, fast: null, memory: null }, myModels: [{ ref: `openai-compat:small@${server}`, name: "Small" }] });
  v.catalog.localServers = [{ name: server, label, baseUrl: "http://127.0.0.1:1/v1", profile: "generic" }];
  return v;
};

test("a model of an app that is not running can't answer: the band says so, and Check again finds it once the app runs", async () => {
  const e = fakeEngine(onThisMac("shelf", "Shelf"));
  let local: unknown = { reachable: false, reason: "unreachable" };
  const real = e.api.fetchFn;
  e.api.fetchFn = (u, i) => (new URL(u).pathname === "/settings/local-models" ? Promise.resolve(new Response(JSON.stringify(local))) : real(u, i));
  await mount(e);
  expect(now).toMatchObject({ ok: false, title: "Small", line: "Shelf is not running. Open it, then check again.", fix: "check" });
  expect(q(".mm-problem").textContent).toBe("Can't answer now");
  const again = async (reply: unknown): Promise<void> => {
    local = reply;
    await panel.refresh();
    await flush();
  };
  await again({ reachable: true, models: ["other"] });
  expect(now).toMatchObject({ ok: false, line: "Shelf no longer has this model.", fix: "mac-models" });
  await again({ reachable: true, models: ["small:latest"] });
  expect(now).toMatchObject({ ok: true, line: "Answers you now. Shelf, on this Mac." });
  expect(q(".mm-now").textContent).toBe("Answers you");
});

test("Engine's own model server that is still starting is not called an app to open", async () => {
  const e = fakeEngine(onThisMac(ENGINE_LOCAL_SERVER, "Engine"));
  await mount(e);
  expect(now).toMatchObject({ ok: false, line: "Engine's own models are not running yet. Wait a moment, then check again.", fix: "check" });
});

test("nothing connected: no list, one way forward", async () => {
  const v = routerView({ models: { brain: null, fast: null, memory: null } }, "missing");
  v.status.keys = v.status.keys.map((k) => ({ ...k, state: "missing" as const }));
  await mount(fakeEngine(v));
  expect(panel.empty()).toBe(true);
  expect(host.querySelector('[role="radiogroup"]')).toBeNull();
  expect(now).toMatchObject({ ok: false, title: "No model yet", line: "Connect a service first.", fix: "connect" });
});

test("Done before the saves finish: the list still shows them, and a save that failed is said", async () => {
  const e = fakeEngine(two());
  await mount(e);
  await click('[data-action="add"]');
  q(row(B)).click();
  await click('[data-action="done"]');
  expect(host.querySelector(row(B))).not.toBeNull();
  await click('[data-action="add"]');
  e.down = true;
  q(row(DEFAULT)).click();
  await click('[data-action="done"]');
  expect(q('[data-note="failed"]').textContent).toContain("unreachable");
});

test("keyboard focus stays on the tools switch, and moves on after Remove", async () => {
  await mount(fakeEngine(two()));
  q('[name="my-model-tools"]').focus();
  await click('[name="my-model-tools"]');
  expect((document.activeElement as HTMLElement).getAttribute("name")).toBe("my-model-tools");
  q('[data-action="remove"]').focus();
  await click('[data-action="remove"]');
  expect((document.activeElement as HTMLElement).dataset["action"]).toBe("add");
});

test("Add a model: a listed model of a person's own server is there too, with the way to add more", async () => {
  const own = "openai-compat:big@custom";
  const v = two();
  v.settings.endpoints["custom"] = { baseUrl: "https://own.example/v1", profile: "generic" };
  v.settings.myModels?.push({ ref: own, name: "big" });
  await mount(fakeEngine(v));
  await click('[data-action="add"]');
  expect(q(row(own)).getAttribute("aria-checked")).toBe("true");
  expect(host.textContent).toContain("To add a model from your own server");
});

test("after Done, a later save that worked does not hide the one that failed", async () => {
  const e = fakeEngine(two());
  await mount(e);
  await click('[data-action="add"]');
  const real = e.api.fetchFn;
  let puts = 0;
  e.api.fetchFn = (u, i) => (i?.method === "PUT" && ++puts === 1 ? Promise.resolve(new Response("", { status: 500 })) : real(u, i));
  q(row(B)).click();
  q(row(OURS)).click();
  await click('[data-action="done"]');
  expect(puts).toBe(2);
  expect(q('[data-note="failed"]').textContent).toContain("unreachable");
});

test("Add a model: a model the service has and we never heard of is offered, under All models, with its price unknown", async () => {
  const e = fakeEngine(two());
  const [service = "", ours = ""] = DEFAULT.split(/:(.*)/);
  e.vendor = { reachable: true, models: [{ id: "brand-new", name: "Brand New", free: false }, { id: ours, name: "Our pick", free: false, inPrice: 2, outPrice: 10 }] };
  await mount(e);
  await click('[data-action="add"]');
  const fresh = q(row(`${service}:brand-new`));
  expect(fresh.textContent).toContain("Brand New");
  expect(fresh.textContent).toContain("Price unknown");
  expect(q(row(DEFAULT)).textContent).toContain("$2 in · $10 out");
  const order = [...host.querySelectorAll(".ml-group, .ml-row")].map((n) => (n instanceof HTMLElement ? n.dataset["model"] ?? n.textContent : ""));
  const at = (what: string): number => order.findIndex((o) => o?.startsWith(what));
  expect(at("Suggested")).toBeLessThan(at(DEFAULT));
  expect(at("All models")).toBeGreaterThan(at(DEFAULT));
  expect(at(`${service}:brand-new`)).toBeGreaterThan(at("All models"));
});

import { afterEach, expect, test } from "bun:test";
import { mountMyModels, type MyModelsPanel } from "./my-models-panel.js";
import { A, B, DEFAULT, OURS, fakeEngine, flush, routerView, type FakeEngine } from "./my-models.test-util.js";

let host: HTMLElement;
let panel: MyModelsPanel;
let calls: string[];
afterEach(() => host.remove());

async function mount(e: FakeEngine): Promise<void> {
  host = document.createElement("section");
  document.body.appendChild(host);
  calls = [];
  panel = mountMyModels(host, { api: e.api, onSaved: () => calls.push("saved"), onConnect: () => calls.push("connect") });
  await panel.refresh();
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
  const pick = q<HTMLSelectElement>('[name="my-memory-model"]');
  expect([...pick.options].map((o) => o.text)).toEqual(["Same as talking", "Model A · Router", "Ours · Router"]);
  pick.value = OURS;
  pick.dispatchEvent(new window.Event("change"));
  await flush();
  expect(e.view.settings.models).toEqual({ brain: A, fast: A, memory: OURS });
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

test("nothing connected: no list, one way forward", async () => {
  const v = routerView({ models: { brain: null, fast: null, memory: null } }, "missing");
  v.status.keys = v.status.keys.map((k) => ({ ...k, state: "missing" as const }));
  await mount(fakeEngine(v));
  expect(panel.empty()).toBe(true);
  expect(host.querySelector('[role="radiogroup"]')).toBeNull();
  await click('[data-action="connect"]');
  expect(calls).toEqual(["connect"]);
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

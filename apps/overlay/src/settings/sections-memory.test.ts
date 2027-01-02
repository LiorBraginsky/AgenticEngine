import { afterEach, expect, test } from "bun:test";
import { listOn } from "../ui/dropdown/dropdown.test-util.js";
import { createSettingsController } from "./controller.js";
import { revisioned, sampleView } from "./fixtures.test-util.js";
import { A, B, OURS, routerView } from "./my-models.test-util.js";
import { memorySection } from "./sections-memory.js";
import type { EngineSettings, MemorySwitches, SettingsView } from "./types.js";
import type { Callbacks } from "./ui-types.js";

let page: HTMLElement | undefined;
afterEach(() => page?.remove());

function mount(memory: MemorySwitches) {
  const view = sampleView();
  const draft: EngineSettings = { ...view.settings, memory: { ...memory, since: null } };
  const edits: EngineSettings[] = [];
  const cb: Callbacks = {
    edit: (m) => { const d = structuredClone(draft); m(d); edits.push(d); },
    undo: () => undefined, discard: () => undefined, copy: () => undefined,
  };
  const el = memorySection(view, draft, cb)!;
  document.body.appendChild(el);
  return { el, edits };
}

test("two switches, off without an answer, and the model that writes the notes", () => {
  const { el } = mount({ facts: null, summaries: null });
  expect([...el.querySelectorAll(".field-label")].map((l) => l.textContent)).toStrictEqual(["Remember facts about me", "Summarise my days", "Model for memory"]);
  expect([...el.querySelectorAll<HTMLInputElement>(".ds-switch")].map((s) => s.checked)).toStrictEqual([false, false]);
});

test("each switch says what it does", () => {
  const { el } = mount({ facts: null, summaries: null });
  const help = [...el.querySelectorAll(".ds-switch")].map((s) => el.querySelector(`#${s.getAttribute("aria-describedby")}`)?.textContent);
  expect(help).toEqual([expect.stringContaining("your name or your plans"), "Your AI reads your conversations"]);
  expect(mount({ facts: null, summaries: "on" }).el.textContent).toContain("Turning off erases the current page");
});

test("a switch changes only its own answer", () => {
  const { el, edits } = mount({ facts: "on", summaries: null });
  el.querySelector<HTMLInputElement>('input[name="memory-summaries"]')!.click();
  el.querySelector<HTMLInputElement>('input[name="memory-facts"]')!.click();
  expect(edits.map((d) => d.memory)).toStrictEqual([
    { facts: "on", summaries: "on", since: null },
    { facts: "off", summaries: null, since: null },
  ]);
});

async function open(view: SettingsView) {
  const engine = revisioned(view);
  page = document.createElement("div");
  document.body.appendChild(page);
  const c = createSettingsController({ api: { fetchFn: engine.fetchFn, baseUrl: "http://127.0.0.1:7777", token: "T", timeoutMs: 1000 }, root: page });
  await c.load();
  const list = (): ReturnType<typeof listOn> => listOn(page!.querySelector('.st-page[data-tab="memory"]')!, "memory-model");
  return { c, engine, list };
}
const models = (memory: string | null, list: [string, string][] = [[A, "Model A"], [OURS, "Ours"]]) => ({ models: { brain: A, fast: A, memory }, myModels: list.map(([ref, name]) => ({ ref, name })) });

test("memory can use another of my models or follow the one that talks; the choice is saved, can be undone, and keeps the keyboard", async () => {
  const { c, engine, list } = await open(routerView(models(null)));
  expect(list().labels()).toEqual(["Same as talking", "Model A · Router", "Ours · Router"]);
  list().pick("Ours · Router");
  await c.flush();
  expect(engine.get().models).toEqual({ brain: A, fast: A, memory: OURS });
  expect([list().trigger.value, document.activeElement === list().trigger]).toEqual([OURS, true]);
  expect(c.undo()).toBe(true);
  await c.flush();
  expect([engine.get().models.memory, list().trigger.value]).toEqual([null, ""]);
  list().pick("Ours · Router");
  await c.flush();
  list().pick("Same as talking");
  await c.flush();
  expect(engine.get().models.memory).toBeNull();
});

test("a model without its key says so and can't be picked; one in use that left the list is still named", async () => {
  const { c, engine, list } = await open(routerView(models(null, [[A, "Model A"]]), "missing"));
  expect([list().row("Model A · Router").getAttribute("aria-disabled"), list().row("Model A · Router").textContent]).toEqual(["true", expect.stringContaining("No key")]);
  list().pick("Model A · Router");
  await c.flush();
  expect([engine.puts, engine.get().models.memory]).toEqual([[], null]);
  page?.remove();
  const gone = await open(routerView(models(B)));
  expect([gone.list().trigger.value, gone.list().labels().at(-1)]).toEqual([B, "b"]);
});

test("with no model to pick there is no row for it", async () => {
  const view = routerView({ models: { brain: null, fast: null, memory: null } }, "missing");
  view.status.keys = view.status.keys.map((k) => ({ ...k, state: "missing" as const }));
  await open(view);
  expect([...page!.querySelectorAll('.st-page[data-tab="memory"] [data-setting]')].map((n) => n.getAttribute("data-setting"))).toEqual(["memory-facts", "memory-summaries"]);
});

test("a model memory was given stays in sight with no other model to pick, and can go back to Same as talking", async () => {
  const view = routerView({ models: { brain: null, fast: null, memory: "openai-compat:old@ollama" }, myModels: [] }, "missing");
  view.status.keys = view.status.keys.map((k) => ({ ...k, state: "missing" as const }));
  await open(view);
  expect(page!.querySelector('[data-setting="memory-model"]')?.textContent).toContain("old");
});

test("a paused model is in the list for memory, says so and can't be picked", async () => {
  const view = routerView(models(null));
  view.settings.myModels![1]!.paused = true;
  const { list } = await open(view);
  list().trigger.click();
  expect([list().row("Ours · Router").textContent, list().row("Ours · Router").getAttribute("aria-disabled")]).toEqual([expect.stringContaining("Paused"), "true"]);
});

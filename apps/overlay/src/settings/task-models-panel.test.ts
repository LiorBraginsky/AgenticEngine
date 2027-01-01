import { afterEach, expect, test } from "bun:test";
import type { TaskRow } from "@agentic/contracts";
import { A, B, fakeEngine, flush, OURS, routerView, type FakeEngine } from "./my-models.test-util.js";
import { mountTaskModels, type TaskModelsPanel } from "./task-models-panel.js";

let host: HTMLElement;
let panel: TaskModelsPanel;
let tasks: TaskRow[];
let calls: string[];
afterEach(() => {
  panel.offers.leave();
  host.remove();
});

const taskOn = (ref: string, name: string, title: string): TaskRow => ({
  id: crypto.randomUUID(), title, status: "working", model: { ref, name, service: "Router", local: false }, reason: null, retryAt: null, doing: null, resultLine: null,
  cost: { usd: null, unknownCalls: 0 }, card: null, createdAt: 1, updatedAt: 1, endedAt: null,
});
const three = (): ReturnType<typeof routerView> => routerView({
  models: { brain: A, fast: A, memory: null },
  myModels: [{ ref: A, name: "Model A" }, { ref: OURS, name: "Ours" }, { ref: B, name: "Model B", tasks: false }],
});

function mount(e: FakeEngine, working: TaskRow[] = []): void {
  tasks = working;
  calls = [];
  host = document.createElement("main");
  document.body.append(host);
  panel = mountTaskModels({ api: e.api, tasks: () => tasks, onSaved: () => calls.push("saved"), onAdd: () => calls.push("add"), schedule: () => () => undefined });
  host.append(panel.page, panel.add);
  panel.show(e.view);
}
const button = (name: string, at: HTMLElement = panel.page): HTMLButtonElement => {
  const found = [...at.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name);
  if (found === undefined) throw new Error(`no button ${name}`);
  return found;
};
const press = async (name: string, at?: HTMLElement): Promise<void> => {
  const b = button(name, at);
  b.focus();
  b.click();
  await flush();
};
const rows = (at: HTMLElement = panel.page): string[] => [...at.querySelectorAll<HTMLElement>(".tm-row[data-model]")].map((r) => [...r.querySelectorAll(".field-label, .mm-now, button")].map((n) => n.textContent).join(" | "));
const said = (): string | undefined => panel.page.querySelector('[data-note="said"]')?.textContent;
const marks = (e: FakeEngine) => e.view.settings.myModels?.map(({ ref, tasks: does, paused }) => [ref, does, paused]);

test("the page lists the models that may do tasks with what each does now; the one that answers can't be paused", () => {
  mount(fakeEngine(three()), [taskOn(OURS, "Ours", "Compare two trains")]);
  expect(rows()).toStrictEqual(["Model A | Answers you | Remove", "Ours | 1 task now | Pause | Remove"]);
  expect(panel.page.querySelector("[data-task]")?.textContent).toBe("Compare two trainsOurs, Router");
  expect(panel.page.querySelector(".st-lead")?.textContent).toContain("“Compare the flights with Ours.”");
  expect(rows(panel.add)).toStrictEqual(["Model B | Add"]);
});

test("Pause and Resume are saved at once, each with Undo, and the keyboard stays on the button", async () => {
  const e = fakeEngine(three());
  mount(e, [taskOn(OURS, "Ours", "Compare two trains")]);
  await press("Pause Ours");
  expect(marks(e)).toStrictEqual([[A, undefined, undefined], [OURS, undefined, true], [B, false, undefined]]);
  expect([rows()[1], said(), document.activeElement?.getAttribute("aria-label")]).toStrictEqual(["Ours | Paused after this task | Resume | Remove", "Ours is paused.", "Resume Ours"]);
  tasks = [];
  panel.redraw();
  expect(rows()[1]).toBe("Ours | Paused | Resume | Remove");
  await press("Undo");
  expect([marks(e)?.[1], said(), rows()[1]]).toStrictEqual([[OURS, undefined, undefined], "Undone.", "Ours | Pause | Remove"]);
  await press("Pause Ours");
  await press("Resume Ours");
  expect([marks(e)?.[1], said()]).toStrictEqual([[OURS, undefined, undefined], "Ours works again."]);
  expect(calls).toStrictEqual(["saved", "saved", "saved", "saved"]);
});

test("Remove takes a model off tasks and leaves it in My models; Add brings it back", async () => {
  const e = fakeEngine(three());
  mount(e);
  await press("Remove Ours");
  expect([marks(e)?.[1], rows(), rows(panel.add)]).toStrictEqual([[OURS, false, undefined], ["Model A | Answers you | Remove"], ["Ours | Add", "Model B | Add"]]);
  expect(document.activeElement?.textContent).toBe("Undo");
  await press("Add Model B", panel.add);
  expect([marks(e)?.[2], rows()]).toStrictEqual([[B, undefined, undefined], ["Model A | Answers you | Remove", "Model B | Pause | Remove"]]);
});

test("with no model left for tasks the page says what to do, and when all rest, why no task runs", async () => {
  const e = fakeEngine(three());
  mount(e);
  await press("Pause Ours");
  await press("Remove Model A");
  expect(panel.page.querySelector('[data-note="none"]')?.textContent).toBe("None of these can work now, so Engine can't do tasks.");
  await press("Remove Ours");
  expect(panel.page.querySelector('[data-note="none"]')?.textContent).toBe("Add a model, so that Engine can do tasks.");
});

test("a change that was not saved says so and leaves the row as it was", async () => {
  const e = fakeEngine(three());
  mount(e);
  e.down = true;
  await press("Pause Ours");
  expect(panel.page.querySelector('[data-note="failed"]')?.textContent).toContain("Not saved. Engine unreachable");
  expect([rows()[1], said()]).toStrictEqual(["Ours | Pause | Remove", ""]);
});

test("leaving the page takes its Undo away", async () => {
  mount(fakeEngine(three()));
  await press("Pause Ours");
  panel.left();
  expect([said(), [...panel.page.querySelectorAll("button")].map((b) => b.textContent)]).toStrictEqual(["", ["Add a model", "Remove", "Resume", "Remove"]]);
});

test("Undo does not take back a change made elsewhere meanwhile", async () => {
  const e = fakeEngine(three());
  mount(e);
  await press("Pause Ours");
  e.view.settings.myModels![2]!.paused = true;
  await press("Undo");
  expect(panel.page.querySelector('[data-note="failed"]')?.textContent).toContain("changed meanwhile");
  expect(marks(e)?.slice(1)).toStrictEqual([[OURS, undefined, true], [B, false, true]]);
});

test("the offers of a service add a model for tasks, and never take one out of My models", async () => {
  const e = fakeEngine(three());
  mount(e);
  await panel.offers.open();
  const offer = (ref: string) => panel.add.querySelector<HTMLElement>(`[role="checkbox"][data-model="${ref}"]`);
  expect([offer(B), offer(OURS)?.getAttribute("aria-checked")]).toStrictEqual([null, "true"]);
  offer(OURS)!.click();
  await flush();
  expect(marks(e)?.[1]).toStrictEqual([OURS, false, undefined]);
  offer(OURS)!.click();
  await flush();
  expect(marks(e)?.[1]).toStrictEqual([OURS, undefined, undefined]);
});

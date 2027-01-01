import { expect, test } from "bun:test";
import { takenBack, thinksInstead } from "./job-switch.js";
import { tasksNow } from "./model-state.js";
import { forgetTools, forTasks, listModel, myModels, pausing, rememberWith, switchModel, useModels } from "./my-models.js";
import { A, B, DEFAULT, fakeEngine, LOCAL, OURS, routerView } from "./my-models.test-util.js";
import { touchedBy } from "./one-key.js";
import type { MyModel } from "@agentic/contracts";

const PAUSED: MyModel = { ref: OURS, name: "Ours", paused: true };
const OFF: MyModel = { ref: B, name: "Model B", tasks: false, tools: true };
const list = (...more: MyModel[]) => routerView({ models: { brain: A, fast: A, memory: null }, myModels: [{ ref: A, name: "Model A" }, ...more] });

test("a paused model can't be picked to answer or to remember, in Settings, the palette or a service's page", async () => {
  const e = fakeEngine(list(PAUSED));
  expect(await switchModel(e.api, OURS)).toStrictEqual({ kind: "failed", text: "Ours is paused. Resume it on the page Thinks first." });
  const next = structuredClone(e.view.settings);
  expect(useModels(next, { brain: OURS, fast: OURS, memory: null }, e.view, new Map())).toBe("Ours is paused. Resume it on the page Thinks first.");
  rememberWith(next, e.view, OURS);
  expect([next.models.memory, e.puts]).toStrictEqual([null, []]);
});

test("when a service stops answering, a paused model never takes over", () => {
  const view = list({ ref: LOCAL, name: "Small", paused: true }, { ref: DEFAULT, name: "Sonnet" });
  expect(thinksInstead(view, "compat:router", { earlier: {}, troubleOf: () => undefined })?.ref).toBe(DEFAULT);
});

test("other changes of the list keep what a person set: off for tasks and paused", async () => {
  const e = fakeEngine(list(PAUSED, OFF));
  const next = structuredClone(e.view.settings);
  forgetTools(next, "router");
  expect(next.myModels?.slice(1)).toStrictEqual([PAUSED, { ref: B, name: "Model B", tasks: false }]);
  expect(useModels(next, { brain: B, fast: B, memory: null }, e.view, new Map([["maker/b", "New name"]]))).toBeUndefined();
  expect(next.myModels?.slice(1)).toStrictEqual([PAUSED, { ref: B, name: "New name", tasks: false }]);
  await listModel(e.api, { ref: DEFAULT, name: "Sonnet" }, true);
  expect(e.view.settings.myModels?.slice(1, 3)).toStrictEqual([PAUSED, OFF]);
});

test("the model that answers or remembers can't be paused; it can be off for tasks", () => {
  const view = list({ ref: OURS, name: "Ours" });
  view.settings.models.memory = OURS;
  const edit = (run: ReturnType<typeof pausing>) => {
    const next = structuredClone(view.settings);
    return [run(next, view), next.myModels];
  };
  expect(edit(pausing({ ref: A, name: "Model A" }, true))[0]).toBe("Model A answers you, so it can't be paused. Choose another model for that first.");
  expect(edit(pausing({ ref: OURS, name: "Ours" }, true))[0]).toBe("Ours remembers for you, so it can't be paused. Choose another model for that first.");
  expect(edit(forTasks({ ref: A, name: "Model A" }, false))).toStrictEqual([undefined, [{ ref: A, name: "Model A", tasks: false }, { ref: OURS, name: "Ours" }]]);
});

test("the model that answers and is not stored yet keeps its mark", () => {
  const view = routerView({ models: { brain: null, fast: null, memory: null } });
  const [now] = myModels(view);
  const next = structuredClone(view.settings);
  expect(forTasks(now!, false)(next, view)).toBeUndefined();
  expect(next.myModels).toStrictEqual([{ ref: DEFAULT, name: now!.name, tasks: false }]);
});

test("the row Tasks counts only the models that can take a task now", () => {
  expect(tasksNow(list(PAUSED, OFF), [])).toStrictEqual({ name: "Model A" });
  expect(tasksNow(list({ ref: OURS, name: "Ours" }, OFF), [])).toStrictEqual({ name: "2 models" });
  const none = list(PAUSED);
  none.settings.myModels![0]!.tasks = false;
  expect(tasksNow(none, [])).toStrictEqual({ name: "No model for tasks", problem: "Add a model or resume one" });
});

test("Undo of a job on a service's page is gone once the model it would bring back is paused", () => {
  const view = list(PAUSED);
  const before = { ...structuredClone(view.settings), models: { brain: OURS, fast: OURS, memory: null } };
  const change = { parts: ["thinks"] as const, touched: touchedBy(before, view.settings) };
  expect(takenBack(view.settings, change)).toBeUndefined();
  delete view.settings.myModels![1]!.paused;
  expect(takenBack(view.settings, change)?.models.brain).toBe(OURS);
});

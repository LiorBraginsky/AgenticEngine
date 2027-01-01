import { afterEach, expect, test } from "bun:test";
import type { TaskAnswerRequest, TaskMode, TaskRow } from "@agentic/contracts";
import type { AnswerResult, TasksLoad } from "./api.js";
import { SETTLE_MS } from "./card.js";
import { aisOf, asking, card, idOf, NOW, task } from "./fixtures.test-util.js";
import { foldedGroups } from "./list.js";
import { createTasksWindow, HIDDEN_POLL_MS, OFF_POLL_MS, OPEN_POLL_MS, type TasksWindow } from "./window.js";

let current: TasksWindow | undefined;
afterEach(() => {
  current?.stop();
  current = undefined;
  document.body.replaceChildren();
});

const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

async function opened(tasks: TaskRow[], mode: TaskMode = "auto", first?: TasksLoad) {
  const root = document.createElement("main");
  document.body.appendChild(root);
  const t = {
    root,
    at: NOW,
    load: first ?? ({ kind: "ok", reply: { mode, tasks } } as TasksLoad),
    set: (next: TaskRow[]) => { t.load = { kind: "ok", reply: { mode, tasks: next } }; },
    answers: [] as [string, TaskAnswerRequest][],
    result: { kind: "gone" } as AnswerResult,
    stops: [] as string[],
    opened: [] as (string | undefined)[],
    stopWorks: true,
    shell: [] as string[],
    showWorks: true,
    waits: [] as number[],
    loading: undefined as Promise<TasksLoad> | undefined,
    showing: undefined as Promise<void> | undefined,
    tick: undefined as (() => void) | undefined,
    text: () => root.textContent ?? "",
    press: (sel: string) => {
      const b = root.querySelector<HTMLElement>(sel);
      if (b === null) throw new Error(`no ${sel} in ${root.innerHTML}`);
      b.click();
    },
    poll: async () => { t.tick?.(); await flush(); },
    answer: async (a: string) => { t.at += SETTLE_MS; t.press(`[data-answer="${a}"]`); await flush(); },
  };
  current = createTasksWindow({
    root,
    api: {
      load: async () => t.loading ?? t.load,
      answer: async (id, a) => { t.answers.push([id, a]); return t.result; },
      stop: async (id) => { t.stops.push(id); return t.stopWorks; },
    },
    shell: {
      show: async () => { t.shell.push("show"); if (!t.showWorks) throw new Error("no window"); await t.showing; },
      hide: async () => { t.shell.push("hide"); },
    },
    onOpen: (id) => t.opened.push(id),
    ais: aisOf(),
    folded: foldedGroups({ getItem: () => null, setItem: () => {} }),
    now: () => t.at,
    setTimer: (fn, ms) => { t.waits.push(ms); t.tick = fn; return 0; },
    clearTimer: () => {},
  });
  current.start();
  await flush();
  return { t, tasks: current };
}

test("a question brings the window up by itself, without asking for the keyboard, and its answer carries the hash", async () => {
  const { t } = await opened([asking(1)]);
  expect(t.shell).toEqual(["show"]);
  expect(t.text()).toContain("Save a file to Documents?");
  expect(t.root.contains(document.activeElement)).toBe(false);
  t.result = { kind: "ok", task: task(1) };
  t.set([task(1)]);
  await t.answer("once");
  expect(t.answers).toEqual([[idOf(1), { n: 4, hash: "hash-a", answer: "once" }]]);
  expect(t.shell).toEqual(["show", "hide"]);
});

test("a task without a question never brings the window up", async () => {
  const { t } = await opened([task(1), task(2, { status: "failed", reason: "key" })]);
  await t.poll();
  expect(t.shell).toEqual([]);
});

test("tasks turned off: nothing shows and Engine is asked rarely", async () => {
  const { t } = await opened([]);
  t.load = { kind: "off" };
  await t.poll();
  expect(t.shell).toEqual([]);
  expect(t.waits.at(-1)).toBe(OFF_POLL_MS);
});

test("the list is read every two seconds only while the window is open", async () => {
  const { t } = await opened([asking(1)]);
  expect(t.waits.at(-1)).toBe(OPEN_POLL_MS);
  t.press('[data-do="hide"]');
  await t.poll();
  expect(t.waits.at(-1)).toBe(HIDDEN_POLL_MS);
});

test("the same question answered elsewhere leaves this window too", async () => {
  const { t } = await opened([asking(1)]);
  t.set([task(1)]);
  await t.poll();
  expect(t.shell).toEqual(["show", "hide"]);
  expect(t.root.querySelector("[data-answer]")).toBeNull();
});

test("a card that changed says so and ignores presses for another half second", async () => {
  const { t } = await opened([asking(1)]);
  t.at += SETTLE_MS;
  t.set([asking(1, { hash: "hash-b" })]);
  await t.poll();
  expect(t.text()).toContain("This request changed. Please check it again.");
  expect(t.root.querySelector('[role="status"]')?.textContent).toBe("This request changed. Please check it again. Save a file to Documents?");
  t.press('[data-answer="once"]');
  expect(t.answers).toEqual([]);
  t.load = { kind: "ok", reply: { mode: "manual", tasks: [asking(1, { hash: "hash-b" })] } };
  await t.poll();
  expect(t.text()).toContain("This request changed. Please check it again.");
  await t.answer("once");
  expect(t.answers.map(([, a]) => a.hash)).toEqual(["hash-b"]);
});

test("an answer refused because the card changed shows the new card with the reason", async () => {
  const { t } = await opened([asking(1)]);
  t.result = { kind: "changed" };
  t.set([asking(1, { hash: "hash-b" })]);
  await t.answer("once");
  expect(t.text()).toContain("This request changed. Please check it again.");
  await t.answer("deny");
  expect(t.answers.map(([, a]) => a.hash)).toEqual(["hash-a", "hash-b"]);
});

test("a question that comes back changed after its answer says so", async () => {
  const { t } = await opened([asking(1)]);
  t.result = { kind: "ok", task: task(1) };
  t.set([task(1)]);
  await t.answer("once");
  t.set([asking(1, { hash: "hash-b" })]);
  await t.poll();
  expect(t.shell).toEqual(["show", "hide", "show"]);
  expect(t.text()).toContain("This request changed. Please check it again.");
});

test("only a waiting task can ask", async () => {
  const { t } = await opened([{ ...asking(1), status: "stopped" }]);
  expect(t.shell).toEqual([]);
});

test("a card that came by itself is announced and leaves the focus where it was", async () => {
  const { t } = await opened([asking(1)]);
  expect(t.root.querySelector('[role="status"]')?.textContent).toBe("Save a file to Documents?");
  expect(document.activeElement).toBe(document.body);
});

test("an answer that did not arrive keeps the card and can be given again", async () => {
  const { t } = await opened([asking(1)]);
  t.result = { kind: "failed" };
  await t.answer("once");
  expect(t.text()).toContain("Couldn’t send your answer. Try again.");
  await t.answer("once");
  expect(t.answers).toHaveLength(2);
});

test("a hidden card stays unanswered and does not come back by itself", async () => {
  const { t, tasks } = await opened([asking(1)]);
  t.press('[data-do="back"]');
  expect(t.text()).toContain("Needs you · 1");
  await t.poll();
  expect(t.text()).toContain("Needs you · 1");
  expect(tasks.key("Escape")).toBe(true);
  await t.poll();
  expect(t.shell).toEqual(["show", "hide"]);
  expect(t.answers).toEqual([]);
});

test("the next question follows the answered one, and its first half second is quiet too", async () => {
  const { t } = await opened([asking(1), asking(2)]);
  t.result = { kind: "ok", task: task(1) };
  t.set([task(1), asking(2)]);
  await t.answer("once");
  t.press('[data-answer="once"]');
  expect(t.answers.map(([id]) => id)).toEqual([idOf(1)]);
  await t.answer("deny");
  expect(t.answers.map(([id]) => id)).toEqual([idOf(1), idOf(2)]);
});

test("a window that could not be shown is tried again", async () => {
  const { t } = await opened([]);
  t.showWorks = false;
  t.set([asking(1)]);
  await t.poll();
  t.showWorks = true;
  await t.poll();
  expect(t.shell).toEqual(["show", "show"]);
});

test("Stop all asks first, stops only what still runs, and says what it could not stop", async () => {
  const { t } = await opened([asking(1), task(2), task(3, { status: "done" })]);
  t.press('[data-do="back"]');
  t.press('[data-do="stop-all"]');
  expect(t.text()).toContain("Stop 2 tasks?You can continue them later from the same place.");
  t.press('[data-do="keep"]');
  expect(t.stops).toEqual([]);
  t.press('[data-do="stop-all"]');
  t.stopWorks = false;
  t.press(".ds-btn-primary");
  expect(t.stops).toEqual([]);
  t.at += SETTLE_MS;
  t.press(".ds-btn-primary");
  await flush();
  expect(t.stops).toEqual([idOf(1), idOf(2)]);
  expect(t.text()).toContain("Couldn’t stop 2 tasks. Try again.");
  t.set([task(1, { status: "done" }), task(2)]);
  await t.poll();
  expect(t.text()).toContain("Couldn’t stop 1 task. Try again.");
  t.set([task(1, { status: "done" }), task(2, { status: "stopped" })]);
  await t.poll();
  expect(t.text()).not.toContain("Couldn’t stop");
});

test("a question that comes while the tasks are being stopped is shown whole, with its answers", async () => {
  const { t } = await opened([asking(1), task(2)]);
  t.press('[data-do="back"]');
  t.press('[data-do="stop-all"]');
  t.set([asking(1), task(2), asking(3)]);
  await t.poll();
  expect(t.text()).toContain("Stop 2 tasks?");
  t.at += SETTLE_MS;
  t.set([task(1, { status: "stopped" }), task(2, { status: "stopped" }), asking(3)]);
  t.press(".ds-btn-primary");
  await flush();
  expect(t.text()).toContain("Save a file to Documents?");
  await t.answer("deny");
  expect(t.answers.map(([id]) => id)).toStrictEqual([idOf(3)]);
});

test("a list asked for before the answer does not bring the answered question back", async () => {
  const { t } = await opened([asking(1)]);
  let arrive: ((late: TasksLoad) => void) | undefined;
  t.loading = new Promise((resolve) => { arrive = resolve; });
  await t.poll();
  t.loading = undefined;
  t.result = { kind: "ok", task: task(1) };
  t.set([task(1)]);
  await t.answer("once");
  arrive?.({ kind: "ok", reply: { mode: "auto", tasks: [asking(1)] } });
  await flush();
  expect(t.shell).toStrictEqual(["show", "hide"]);
});

test("the quiet half second starts when the window is on the screen", async () => {
  const { t } = await opened([]);
  let appear = (): void => {};
  t.showing = new Promise((resolve) => { appear = resolve; });
  t.set([asking(1)]);
  await t.poll();
  t.at += SETTLE_MS;
  appear();
  await flush();
  t.press('[data-answer="once"]');
  expect(t.answers).toHaveLength(0);
  await t.answer("once");
  expect(t.answers).toHaveLength(1);
});

test("a question that went away and came back unchanged is quiet for half a second again", async () => {
  const { t } = await opened([asking(1)]);
  t.press('[data-do="back"]');
  t.at += SETTLE_MS;
  t.set([task(1, { status: "stopped" })]);
  await t.poll();
  t.set([asking(1)]);
  await t.poll();
  t.press('[data-answer="always"]');
  expect(t.answers).toHaveLength(0);
  await t.answer("once");
  expect(t.answers).toHaveLength(1);
});

test("Engine out of reach: the last list stays, with a word about it", async () => {
  const { t } = await opened([asking(1)]);
  t.press('[data-do="back"]');
  t.load = { kind: "unreachable" };
  await t.poll();
  expect(t.text()).toContain("Engine isn’t answering. Trying again…");
  expect(t.text()).toContain("Needs you · 1");
});

test("Bypass is marked on the card and on the list", async () => {
  const { t } = await opened([asking(1)]);
  expect(t.root.querySelector(".tk-tag")).toBeNull();
  t.load = { kind: "ok", reply: { mode: "bypass", tasks: [asking(1)] } };
  await t.poll();
  expect(t.root.querySelector(".tk-tag")?.textContent).toBe("Bypass");
  t.press('[data-do="back"]');
  expect(t.root.querySelector(".tk-tag")?.textContent).toBe("Bypass");
});

test("scrolling the list with the keyboard goes on when a row changes", async () => {
  const { t } = await opened([task(1)]);
  const scroller = (): HTMLElement => t.root.querySelector<HTMLElement>(".tk-body")!;
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => 900 });
  try {
    t.set([task(1), task(2)]);
    await t.poll();
    scroller().focus();
    t.set([task(1), task(2), task(3)]);
    await t.poll();
    expect(document.activeElement).toBe(scroller());
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
  }
});

const planAsking = (n: number): TaskRow => task(n, { status: "waiting", card: card({ kind: "plan", plan: "Some AI" }, ["deny", "always"], { n: 1, hash: `plan-${n}` }) });

test("Not now on the plan question sends nothing, hides it for every task and leaves the tasks waiting", async () => {
  const { t, tasks } = await opened([planAsking(1), planAsking(2)]);
  expect(t.text()).toContain("Let tasks use your Some AI plan in the background?");
  await t.answer("deny");
  await t.poll();
  expect([t.answers, t.shell]).toStrictEqual([[], ["show", "hide"]]);
  tasks.showList();
  await flush();
  expect(t.text()).toContain("Wants to use your Some AI plan");
  t.set([planAsking(1), planAsking(2), asking(3)]);
  await t.poll();
  expect(t.text()).toContain("Save a file to Documents?");
});

test("the question about another AI names it and what leaves the Mac; Not now leaves the task waiting", async () => {
  const moving = task(1, { status: "waiting", card: card({ kind: "move", to: "Some AI" }, ["deny", "task"], { n: 1, hash: "move" }) });
  const { t, tasks } = await opened([moving]);
  expect(t.text()).toContain("Go on with Some AI?");
  expect(t.text()).toContain("what it has read, files included, would leave the Mac");
  expect([...t.root.querySelectorAll("button")].map((b) => b.textContent)).toEqual(expect.arrayContaining(["Not now", "Allow"]));
  await t.answer("deny");
  await t.poll();
  expect([t.answers, t.shell]).toStrictEqual([[], ["show", "hide"]]);
  tasks.showList();
  await flush();
  expect(t.text()).toContain("Wants to go on with Some AI");
});

test("Not now on one task's question about another AI does not hide the next task's", async () => {
  const moving = (n: number): TaskRow => task(n, { status: "waiting", card: card({ kind: "move", to: `AI ${n}` }, ["deny", "task"], { n: 1, hash: `move-${n}` }) });
  const { t } = await opened([moving(1), moving(2)]);
  const [first, second] = t.text().includes("Go on with AI 1?") ? [1, 2] : [2, 1];
  expect(t.text()).toContain(`Go on with AI ${first}?`);
  await t.answer("deny");
  await t.poll();
  expect(t.text()).toContain(`Go on with AI ${second}?`);
});

test("the question names its task, and Open task leads there", async () => {
  const { t } = await opened([asking(1)]);
  expect(t.root.querySelector(".tk-task-name")?.textContent).toBe("Compare three note apps");
  expect(t.text()).not.toContain("For: ");
  t.press('[data-do="open"]');
  expect(t.opened).toEqual([idOf(1)]);
});

test("the window says there are no tasks only after Engine has answered so", async () => {
  const { t, tasks } = await opened([]);
  expect(t.text()).toContain("No tasks yet");
  tasks.stop();
  const { t: lost, tasks: waiting } = await opened([], "auto", { kind: "unreachable" });
  waiting.showList();
  await flush();
  expect(lost.text()).toContain("Engine isn’t answering");
  expect(lost.text()).not.toContain("No tasks yet");
  lost.set([]);
  await lost.poll();
  expect(lost.text()).toContain("No tasks yet");
  expect(lost.text()).not.toContain("Engine isn’t answering");
});

test("presses meant for the card before never answer the next one, until they pause for half a second", async () => {
  const { t } = await opened([asking(1)]);
  const folder = card({ kind: "folder", path: "/Users/dana/Desktop", cloud: false }, ["deny", "always", "task"], { n: 5, hash: "hash-b" });
  const next = task(1, { status: "waiting", card: folder });
  t.set([next]);
  t.result = { kind: "ok", task: next };
  await t.answer("deny");
  for (const wait of [200, 400, 400, SETTLE_MS - 1]) {
    t.at += wait;
    t.press('[data-answer="always"]');
  }
  expect(t.answers.map(([, a]) => a.answer)).toEqual(["deny"]);
  await t.answer("task");
  expect(t.answers.map(([, a]) => a.answer)).toEqual(["deny", "task"]);
});

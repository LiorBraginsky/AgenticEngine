import { afterEach, expect, test } from "bun:test";
import type { TaskAnswerRequest, TaskRow, TaskStepLine, TaskViewReply } from "@agentic/contracts";
import type { AnswerResult, TaskLoad, TasksLoad } from "./api.js";
import { SETTLE_MS } from "./card.js";
import { aisOf, asking, card, THREE, idOf, NOW, task } from "./fixtures.test-util.js";
import { foldedGroups } from "./list.js";
import type { AiChoice } from "./other-ais.js";
import { createTasksPanel } from "./panel.js";

afterEach(() => document.body.replaceChildren());
const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

async function opened(tasks: TaskRow[], taskId?: string, view: Partial<TaskViewReply> = {}, settings?: unknown) {
  const t = {
    view,
    at: NOW,
    load: { kind: "ok", reply: { mode: "auto", tasks } } as TasksLoad,
    one: undefined as TaskLoad | undefined,
    set: (next: TaskRow[]) => { t.load = { kind: "ok", reply: { mode: "auto", tasks: next } }; },
    calls: [] as unknown[],
    works: true,
    onTheWay: undefined as Promise<void> | undefined,
    answer: { kind: "ok", task: task(1) } as AnswerResult,
    ais: [] as AiChoice[],
    events: [] as string[],
    saved: null as string | null,
    timers: [] as (() => void)[],
    press: async (label: string) => {
      const b = [...document.querySelectorAll("button")].find((x) => x.textContent === label);
      if (b === undefined) throw new Error(`no ${label} in ${document.body.textContent}`);
      b.click();
      await flush();
    },
    text: () => document.body.textContent ?? "",
    titles: () => [...document.querySelectorAll(".tk-name")].map((n) => n.textContent),
    poll: async () => { t.timers.pop()?.(); await flush(); },
  };
  const act = (...call: unknown[]) => { t.calls.push(call); return Promise.resolve(t.works); };
  const panel = createTasksPanel({
    api: {
      load: async () => t.load,
      view: async (id) => {
        const row = t.load.kind === "ok" ? t.load.reply.tasks.find((x) => x.id === id) : undefined;
        return t.one ?? (row === undefined ? { kind: "gone" } : { kind: "ok", reply: { task: row, result: null, steps: [], ...t.view } });
      },
      answer: async (id: string, a: TaskAnswerRequest) => { t.calls.push(["answer", id, a]); return t.answer; },
      stop: (id) => act("stop", id),
      openFile: () => Promise.resolve(true),
      message: async (id, text) => { const worked = act("message", id, text); await t.onTheWay; return worked; },
      resume: (id, model) => act("continue", id, model),
      think: (id, level) => act("think", id, level),
    },
    ais: aisOf(settings),
    folded: foldedGroups({ getItem: () => t.saved, setItem: (_, v) => { t.saved = v; } }),
    otherAis: async () => t.ais,
    openLink: () => {},
    openSettings: () => { t.events.push("settings"); },
    copy: (text) => { t.events.push(`copy ${text}`); },
    onAnswered: () => { t.events.push("answered"); },
    now: () => t.at,
    setTimer: (fn) => { t.timers = [fn]; return 0; },
    clearTimer: () => { t.timers = []; },
  });
  document.body.append(panel.element, panel.footer);
  panel.open(taskId, { moved: () => t.events.push("moved"), gone: () => t.events.push("gone"), focusLost: () => t.events.push("focus"), say: (text) => t.events.push(text), escape: () => t.events.push("escape"), chose: () => {} });
  await flush();
  t.events.length = 0;
  return { t, panel };
}

test("the list puts those that need the person first, filters by title and opens the chosen one", async () => {
  const { t, panel } = await opened([task(1, { title: "Plan the trip" }), asking(2), task(3, { title: "Sort receipts" })]);
  expect(t.titles()).toEqual(["Compare three note apps", "Plan the trip", "Sort receipts"]);
  panel.filter("RECEIPT");
  expect(t.titles()).toEqual(["Sort receipts"]);
  panel.filter("zzz");
  expect(t.text()).toContain("No task with these words.");
  panel.filter("");
  panel.move(1);
  await panel.enter("");
  await flush();
  expect(panel.inThread()).toBe(true);
  expect(document.querySelector("h2")?.textContent).toBe("Plan the trip");
  expect(panel.back()).toBe(true);
  expect(panel.back()).toBe(false);
});

test("words for a task go to that task, and unsent ones are not lost", async () => {
  const { t, panel } = await opened([task(1)], idOf(1));
  expect(await panel.enter("  ")).toBe(false);
  expect(await panel.enter(" also the price ")).toBe(true);
  t.works = false;
  expect(await panel.enter("again")).toBe(false);
  expect(t.text()).toContain("Couldn’t send that. Try again.");
  expect(t.calls).toEqual([["message", idOf(1), "also the price"], ["message", idOf(1), "again"]]);
});

test("a message is not sent twice while the first one is on its way", async () => {
  const { t, panel } = await opened([task(1)], idOf(1));
  expect(await Promise.all([panel.enter("once"), panel.enter("once")])).toEqual([true, false]);
  expect(t.calls).toHaveLength(1);
});

test("a card that left the thread and came back unchanged is quiet for half a second again", async () => {
  const { t } = await opened([asking(1)], idOf(1));
  t.at += SETTLE_MS;
  t.set([task(1, { status: "stopped" })]);
  await t.poll();
  t.set([asking(1)]);
  await t.poll();
  await t.press("Allow once");
  expect(t.calls).toHaveLength(0);
  t.at += SETTLE_MS;
  await t.press("Allow once");
  expect(t.calls).toHaveLength(1);
});

test("a message to one task does not hold back a message to another", async () => {
  const { t, panel } = await opened([task(1), task(2)], idOf(1));
  let arrive: (() => void) | undefined;
  t.onTheWay = new Promise((resolve) => { arrive = resolve; });
  const first = panel.enter("one");
  t.onTheWay = undefined;
  panel.back();
  panel.move(1);
  await panel.enter("");
  expect(panel.chosen()).toBe(idOf(2));
  expect(await panel.enter("two")).toBe(true);
  arrive?.();
  expect(await first).toBe(true);
  expect(t.calls).toStrictEqual([["message", idOf(1), "one"], ["message", idOf(2), "two"]]);
});

test("the choice of another AI goes away when the task works again", async () => {
  const failed = task(1, { status: "failed", reason: "credit" });
  const { t } = await opened([failed], idOf(1));
  t.ais = [{ label: "Other AI", ref: "other:ai" }] as unknown as AiChoice[];
  await t.press("Try another AI");
  expect(t.text()).toContain("Other AI");
  t.set([task(1)]);
  await t.poll();
  expect(t.text()).not.toContain("Other AI");
});

test("the card in the thread answers with its hash, after half a second, and tells the small window", async () => {
  const { t } = await opened([asking(1)], idOf(1));
  await t.press("Allow once");
  expect(t.calls).toEqual([]);
  t.at += SETTLE_MS;
  t.set([task(1)]);
  await t.press("Allow once");
  expect(t.calls).toEqual([["answer", idOf(1), { n: 4, hash: "hash-a", answer: "once" }]]);
  expect(t.events).toContain("answered");
  expect(document.querySelector("[data-answer]")).toBeNull();
});

test("a card answered elsewhere leaves the thread at the next look", async () => {
  const { t } = await opened([asking(1)], idOf(1));
  t.set([task(1)]);
  await t.poll();
  expect(document.querySelector("[data-answer]")).toBeNull();
});

test("a card whose content changed says so and is quiet again for half a second", async () => {
  const { t } = await opened([asking(1)], idOf(1));
  t.at += SETTLE_MS;
  t.set([asking(1, { hash: "hash-b" })]);
  await t.poll();
  expect(t.text()).toContain("This request changed. Please check it again.");
  await t.press("Allow once");
  expect(t.calls).toEqual([]);
});

test("a stopped task can go on with another AI, since it keeps its own otherwise", async () => {
  const { t } = await opened([task(1, { status: "stopped" })], idOf(1));
  t.ais = [{ ref: "vendor:model-b", label: "model-b · Vendor" }];
  await t.press("Try another AI");
  await t.poll();
  await t.press("model-b · Vendor");
  expect(t.calls).toStrictEqual([["continue", idOf(1), "vendor:model-b"]]);
});

test("a failed task continues with the same AI or with another connected one", async () => {
  const { t } = await opened([task(1, { status: "failed", reason: "credit" })], idOf(1));
  await t.press("Continue");
  await t.press("Try another AI");
  expect(t.text()).toContain("No other AI with a key is set up. You can add one in Settings.");
  t.ais = [{ ref: "vendor:model-b", label: "model-b · Vendor" }];
  await t.press("Try another AI");
  await t.press("model-b · Vendor");
  expect(t.calls).toStrictEqual([["continue", idOf(1), undefined], ["continue", idOf(1), "vendor:model-b"]]);
});

test("a running task can be stopped, and a stop that failed is said", async () => {
  const { t } = await opened([task(1)], idOf(1));
  t.works = false;
  await t.press("Stop");
  expect(t.calls).toEqual([["stop", idOf(1)]]);
  expect(t.text()).toContain("That didn’t work. Try again.");
});

test("the result of a done task can be copied", async () => {
  const { t } = await opened([task(1, { status: "done" })], idOf(1), { result: "Bear wins." });
  await t.press("Copy text");
  expect(t.events).toEqual(["copy Bear wins.", "focus"]);
});

test("nothing is asked of the daemon while the panel is out of sight", async () => {
  const { t, panel } = await opened([task(1)]);
  panel.pause();
  expect(t.timers).toEqual([]);
  panel.resume();
  expect(t.timers).toHaveLength(1);
});

test("a task that is gone returns to the list; tasks switched off close the section", async () => {
  const { t, panel } = await opened([task(1)], idOf(1));
  t.set([]);
  await t.poll();
  expect(panel.inThread()).toBe(false);
  expect(t.text()).toContain("No tasks yet");
  t.load = { kind: "off" };
  await panel.refresh();
  expect(t.events).toContain("gone");
  expect(panel.on()).toBe(false);
});

test("a daemon that does not answer keeps what was shown and says so", async () => {
  const { t } = await opened([task(1)]);
  const before = t.load;
  t.load = { kind: "unreachable" };
  await t.poll();
  expect(t.titles()).toHaveLength(1);
  expect(t.text()).toContain("Engine isn’t answering. Trying again…");
  t.load = before;
  await t.poll();
  expect(t.text()).not.toContain("isn’t answering");
});

test("a poll that changes nothing on a row, a message or a button leaves that element in place", async () => {
  const { t } = await opened([task(1)], idOf(1), { steps: [{ n: 1, kind: "user", status: "done", tool: null, target: null, text: "compare" }] });
  const said = document.querySelector(".tk-you");
  const stop = document.querySelector('[data-do="Stop"]');
  t.set([task(1, { cost: { usd: 0.5, unknownCalls: 0 } })]);
  await t.poll();
  expect(t.text()).toContain("about $0.50 so far");
  expect(document.querySelector(".tk-you") === said).toBe(true);
  expect(document.querySelector('[data-do="Stop"]')?.isConnected).toBe(true);
  expect(stop?.textContent).toBe("Stop");
});

test("a focused button keeps the focus through a poll, and an answered card hands it on", async () => {
  const { t } = await opened([asking(1)], idOf(1));
  document.querySelector<HTMLElement>('[data-do="Stop"]')?.focus();
  t.set([asking(1, { hash: "hash-b" })]);
  await t.poll();
  expect((document.activeElement as HTMLElement).dataset["do"]).toBe("Stop");
  t.at += SETTLE_MS;
  t.set([task(1)]);
  document.querySelector<HTMLElement>('[data-answer="once"]')?.focus();
  await t.press("Allow once");
  expect(t.events).toContain("focus");
});

test("a card is quiet for half a second each time the palette comes back", async () => {
  const { t, panel } = await opened([asking(1)], idOf(1));
  t.at += SETTLE_MS;
  panel.pause();
  panel.resume();
  await flush();
  await t.press("Allow once");
  expect(t.calls).toEqual([]);
});

test("what failed for one task is not said about another", async () => {
  const { t, panel } = await opened([task(1), task(2)], idOf(1));
  t.works = false;
  document.querySelector<HTMLElement>('[data-do="Stop"]')?.click();
  panel.open(idOf(2), { moved: () => {}, gone: () => {}, focusLost: () => {}, say: () => {}, escape: () => {}, chose: () => {} });
  await flush();
  expect(t.text()).not.toContain("That didn’t work");
  expect(document.querySelector<HTMLButtonElement>('[data-do="Stop"]')?.disabled).toBe(false);
});

test("a message too long to send says so and is not sent", async () => {
  const { t, panel } = await opened([task(1)], idOf(1));
  expect(await panel.enter("x".repeat(8001))).toBe(false);
  expect(t.calls).toEqual([]);
  expect(t.text()).toContain("That is too long for one message.");
});

test("an identical question asked again is a new card with its own number", async () => {
  const { t } = await opened([asking(1)], idOf(1));
  t.set([asking(1, { n: 9 })]);
  await t.poll();
  t.at += SETTLE_MS;
  await t.press("Allow once");
  expect(t.calls).toEqual([["answer", idOf(1), { n: 9, hash: "hash-a", answer: "once" }]]);
});

test("Copy text copies what is on the screen now", async () => {
  const { t } = await opened([task(1, { status: "done" })], idOf(1), { result: "old" });
  t.view = { result: "new" };
  await t.poll();
  await t.press("Copy text");
  expect(t.events).toEqual(["copy new", "focus"]);
});

test("the button a person is on is found again after it was drawn anew, also the second steps box", async () => {
  const said = (n: number) => ({ n, kind: "user" as const, status: "done" as const, tool: null, target: null, text: "x" });
  const search = (n: number) => ({ n, kind: "tool" as const, status: "done" as const, tool: "web_search", target: `q${n}`, text: null });
  const { t } = await opened([task(1)], idOf(1), { steps: [said(1), search(2), said(3), search(4)] });
  document.querySelector<HTMLElement>('[data-do="steps-1"]')?.focus();
  t.view = { steps: [said(1), search(2), said(3), search(4), search(5)] };
  await t.poll();
  expect((document.activeElement as HTMLElement).dataset["do"]).toBe("steps-1");
});

test("a new card is said to a screen reader, and Bypass is always marked", async () => {
  const { t, panel } = await opened([task(1)], idOf(1));
  t.load = { kind: "ok", reply: { mode: "bypass", tasks: [asking(1)] } };
  await t.poll();
  expect(t.events).toContain("Save a file to Documents?");
  expect(document.querySelector(".tk-tag")?.textContent).toBe("Bypass");
  panel.back();
  await flush();
  expect(document.querySelector(".tk-tag")?.textContent).toBe("Bypass");
});

test("a press on a button that takes no focus itself gives the keyboard back", async () => {
  const { t } = await opened([task(1)], idOf(1));
  expect(document.activeElement).toBe(document.body);
  await t.press("Stop");
  expect(t.events).toContain("focus");
});

const heads = (): string[] => [...document.querySelectorAll(".tk-group, .tk-group-name")].map((g) => g.textContent);
const marked = (): (string | undefined)[] => [...document.querySelectorAll<HTMLElement>('[aria-selected="true"]')].map((r) => r.dataset["task"]);
const head = (id: string): HTMLButtonElement => document.querySelector<HTMLButtonElement>(`[data-group="${id}"]`)!;

test("each group of the list folds, stays folded at the next look, and is passed over by the arrows", async () => {
  const { t, panel } = await opened([asking(1), task(2, { title: "Plan the trip" }), task(3, { title: "Find a café", status: "done" })]);
  expect(heads()).toStrictEqual(["Needs you · 1", "Working · 1", "Done · 1"]);
  head("working").click();
  await t.poll();
  expect([t.titles(), head("working").getAttribute("aria-expanded")]).toStrictEqual([["Compare three note apps", "Find a café"], "false"]);
  panel.move(1);
  expect(marked()).toStrictEqual([idOf(3)]);
  head("done").click();
  expect(marked()).toStrictEqual([idOf(1)]);
  head("working").click();
  expect(t.titles()).toStrictEqual(["Compare three note apps", "Plan the trip"]);
});

test("a search looks into folded groups too, and leaves them folded afterwards", async () => {
  const { t, panel } = await opened([asking(1), task(2, { title: "Plan the trip" })]);
  head("working").click();
  panel.filter("trip");
  expect([heads(), t.titles(), marked()]).toStrictEqual([["Working · 1"], ["Plan the trip"], [idOf(2)]]);
  panel.filter("");
  expect(t.titles()).toStrictEqual(["Compare three note apps"]);
});

test("the row under the mouse becomes the chosen one, so only one is marked", async () => {
  const { panel } = await opened([task(1), task(2)]);
  expect(marked()).toStrictEqual([idOf(1)]);
  const { MouseEvent: Move } = (globalThis as unknown as { window: { MouseEvent: typeof MouseEvent } }).window;
  const row = document.querySelector(`[data-task="${idOf(2)}"]`);
  const over = (clientY: number): boolean | undefined => row?.dispatchEvent(new Move("mousemove", { bubbles: true, clientX: 9, clientY }));
  over(9);
  expect([marked(), panel.chosen()]).toStrictEqual([[idOf(2)], idOf(2)]);
  panel.move(-1);
  over(9);
  expect(marked()).toStrictEqual([idOf(1)]);
  over(10);
  expect([marked(), row?.isConnected]).toStrictEqual([[idOf(2)], true]);
});

test("a group keeps the keyboard while its rows change and when it is folded", async () => {
  const { t } = await opened([task(1), task(2)]);
  head("working").focus();
  t.set([task(1, { title: "Renamed" }), task(2), asking(3)]);
  await t.poll();
  expect((document.activeElement as HTMLElement).dataset["group"]).toBe("working");
  head("working").click();
  expect((document.activeElement as HTMLElement).dataset["group"]).toBe("working");
  expect(t.events).not.toContain("focus");
});

test("the plan question in a task: Not now goes back to the list and sends nothing, Allow sends the answer", async () => {
  const waiting = task(1, { status: "waiting", card: card({ kind: "plan", plan: "Some AI" }, ["deny", "always"], { n: 1, hash: "plan" }) });
  const { t, panel } = await opened([waiting], waiting.id);
  t.at += SETTLE_MS;
  await t.press("Not now");
  expect([panel.inThread(), t.calls]).toStrictEqual([false, []]);
  await panel.enter("");
  await flush();
  t.at += SETTLE_MS;
  await t.press("Allow");
  expect(t.calls).toStrictEqual([["answer", waiting.id, { n: 1, hash: "plan", answer: "always" }]]);
});

const SETTINGS = {
  settings: { agent: "llm", endpoints: {}, models: { brain: "aa:one", fast: null, memory: null }, myModels: [{ ref: "aa:one", name: "One" }, { ref: "bb:two", name: "Two" }, { ref: THREE.ref, name: THREE.name }] },
  status: { keys: [{ provider: "aa", state: "present" }, { provider: "bb", state: "missing" }, { provider: "cc", state: "present" }] },
  catalog: { providers: ["aa", "bb", "cc"].map((vendor) => ({ vendor, label: vendor, keyProvider: vendor, connection: "api-key", suggestedModels: [] })) },
};
const menu = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(".tk-ai .dd-option")];

test("a running task shows its AI, and another of the person's AIs can take over", async () => {
  const { t } = await opened([task(1, { model: THREE }), task(2, { model: THREE })], idOf(1), {}, SETTINGS);
  expect(document.querySelector(".tk-ai")?.textContent).toContain("Three");
  expect(menu().map((o) => [o.querySelector(".dd-label")?.textContent, o.querySelector(".dd-aside")?.textContent, o.getAttribute("aria-disabled")])).toEqual([["One", "Answers you", null], ["Two", "No key", "true"], ["Three", "2 tasks now", null]]);
  expect(t.text()).toContain("The new model gets everything this task has read so far.");
  document.querySelector<HTMLElement>(".tk-ai .dd-trigger")!.click();
  menu()[1]!.click();
  menu()[0]!.click();
  await flush();
  expect(t.calls).toStrictEqual([["continue", idOf(1), "aa:one"]]);
});

test("the menu knows what changed in Settings when the task is opened or its window comes back", async () => {
  const live = structuredClone(SETTINGS);
  await opened([task(1, { model: THREE })], idOf(1), {}, live);
  const two = () => menu()[1]!.getAttribute("aria-disabled");
  expect(two()).toBe("true");
  live.status.keys[1]!.state = "present";
  window.dispatchEvent(new window.Event("focus"));
  await flush();
  expect(two()).toBeNull();
});

test("after a choice the person writes to the task again, not into the menu", async () => {
  const { t } = await opened([task(1, { model: THREE })], idOf(1), {}, SETTINGS);
  document.querySelector<HTMLElement>(".tk-ai .dd-trigger")!.click();
  menu()[0]!.click();
  await flush();
  expect(t.events).toContain("focus");
});

test("a change of the AI that did not work says so and keeps the first", async () => {
  const { t } = await opened([task(1, { model: THREE })], idOf(1), {}, SETTINGS);
  t.works = false;
  document.querySelector<HTMLElement>(".tk-ai .dd-trigger")!.click();
  menu()[0]!.click();
  await flush();
  expect(document.querySelector(".tk-ai [role=alert]")?.textContent).toBe("That didn’t work. Try again.");
  expect(document.querySelector(".tk-ai .dd-value")?.textContent).toBe("Three");
});

test("the menu of a running task names an AI that is paused or off for tasks, and neither can take over", async () => {
  const marked = { ...SETTINGS, settings: { ...SETTINGS.settings, myModels: [{ ref: "aa:one", name: "One", tasks: false }, { ref: "cc:four", name: "Four", paused: true }, { ref: THREE.ref, name: THREE.name, paused: true }] } };
  await opened([task(1, { model: THREE })], idOf(1), {}, marked);
  expect(menu().map((o) => [o.querySelector(".dd-label")?.textContent, o.querySelector(".dd-aside")?.textContent, o.getAttribute("aria-disabled")])).toEqual([["One", "Off for tasks", "true"], ["Four", "Paused", "true"], ["Three", "Paused", null]]);
});

test("words for a finished task whose AI is paused are not sent, and the reason is named", async () => {
  const paused = { ...SETTINGS, settings: { ...SETTINGS.settings, myModels: [{ ref: THREE.ref, name: THREE.name, paused: true }] } };
  const { t, panel } = await opened([task(1, { model: THREE, status: "done" })], idOf(1), {}, paused);
  t.works = false;
  expect(await panel.enter("also the price")).toBe(false);
  expect(t.text()).toContain("Not sent. The model of this task is paused. Resume it in Settings, Models.");
});

const pausedThree = { ...SETTINGS, settings: { ...SETTINGS.settings, myModels: [{ ref: THREE.ref, name: THREE.name, paused: true }] } };
const firstStep = (status: TaskStepLine["status"]): Partial<TaskViewReply> => ({ steps: [{ n: 1, kind: "user", status, tool: null, target: null, text: "Compare three note apps" }] });

test("Allow on a start card whose AI was paused meanwhile says why nothing starts, and so do words for it", async () => {
  const waits = task(1, { model: THREE, status: "waiting", card: card({ kind: "start", starts: "task", text: "Compare", folder: null }, ["deny", "once"]) });
  const { t, panel } = await opened([waits], idOf(1), firstStep("waiting"), pausedThree);
  t.at += SETTLE_MS;
  t.answer = { kind: "failed" };
  document.querySelector<HTMLElement>('[data-answer="once"]')!.click();
  await flush();
  expect(t.calls).toHaveLength(1);
  expect(t.text()).toContain("Not started. The model of this task is paused. Resume it in Settings, Models.");
  t.works = false;
  expect(await panel.enter("also the price")).toBe(false);
  expect(t.text()).toContain("Not sent. The model of this task is paused.");
});

test("Continue of a task that never began names the AI that rests; one that began only says it didn't work", async () => {
  const stopped = task(1, { model: THREE, status: "stopped" });
  const { t } = await opened([stopped], idOf(1), firstStep("waiting"), pausedThree);
  t.works = false;
  await t.press("Continue");
  expect(t.text()).toContain("Not started. The model of this task is paused. Resume it in Settings, Models.");
  document.body.replaceChildren();
  const began = (await opened([stopped], idOf(1), firstStep("done"), pausedThree)).t;
  began.works = false;
  await began.press("Continue");
  expect(began.text()).toContain("That didn’t work. Try again.");
});

const strength = (): HTMLElement | null => document.querySelector<HTMLElement>(".tk-thinking .dd-trigger");

test("a task shows how hard it thinks, and a choice goes to this task only", async () => {
  const { t } = await opened([task(1, { model: THREE, thinking: "quick" })], idOf(1));
  expect(strength()!.textContent).toBe("Quick");
  strength()!.click();
  await flush();
  expect(document.body.textContent).toContain("Only for this task. Starts with its next step.");
  expect([...document.querySelectorAll(".dd-option")].map((o) => o.textContent)).toContain("CarefulSlowest, costs most");
  t.set([task(1, { model: THREE, thinking: "careful" })]);
  [...document.querySelectorAll<HTMLElement>(".dd-option")].find((o) => o.textContent?.startsWith("Careful"))!.click();
  await flush();
  expect(t.calls).toEqual([["think", idOf(1), "careful"]]);
  expect(strength()!.textContent).toBe("Careful");
});

test("a strength that could not be saved says so and keeps the old one", async () => {
  const { t } = await opened([task(1, { model: THREE, thinking: "quick" })], idOf(1));
  t.works = false;
  strength()!.click();
  [...document.querySelectorAll<HTMLElement>(".dd-option")].find((o) => o.textContent?.startsWith("Careful"))!.click();
  await flush();
  expect(document.querySelector(".tk-thinking [role=alert]")?.textContent).toBe("That didn’t work. Try again.");
  expect(strength()!.textContent).toBe("Quick");
});

test("a task on a model with no choice says so, and gets the choice back with another model", async () => {
  const { t } = await opened([task(1, { model: THREE, thinking: "always_same" })], idOf(1));
  expect([strength(), document.querySelector(".tk-thinking")?.textContent]).toEqual([null, "Always thinks the same"]);
  t.set([task(1, { model: THREE, thinking: "balanced" })]);
  await t.poll();
  expect(strength()?.textContent).toBe("Balanced");
});

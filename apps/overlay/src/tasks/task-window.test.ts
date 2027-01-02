import { afterEach, expect, test } from "bun:test";
import type { TaskAnswerRequest, TaskRow } from "@agentic/contracts";
import type { TasksLoad } from "./api.js";
import { SETTLE_MS } from "./card.js";
import { taskOfWindow } from "./events.js";
import { aisOf, asking, idOf, NOW, task } from "./fixtures.test-util.js";
import { foldedGroups } from "./list.js";
import { keptInside } from "./shell.js";
import { offerTaskMenu } from "./task-menu.js";
import { createTaskWindow } from "./task-window.js";

afterEach(() => document.body.replaceChildren());
const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

async function opened(row: TaskRow, reach = true) {
  const root = document.createElement("main");
  document.body.appendChild(root);
  const t = {
    at: NOW,
    row: row as TaskRow | undefined,
    off: false,
    calls: [] as unknown[],
    text: () => root.textContent ?? "",
    press: async (label: string) => {
      [...root.querySelectorAll("button")].find((b) => b.textContent === label)?.click();
      await flush();
    },
    field: () => root.querySelector("input") as HTMLInputElement,
  };
  const act = (...call: unknown[]) => { t.calls.push(call); return Promise.resolve(true); };
  const view = createTaskWindow({
    root,
    taskId: row.id,
    api: {
      load: async (): Promise<TasksLoad> => (!reach ? { kind: "unreachable" } : t.off ? { kind: "off" } : { kind: "ok", reply: { mode: "auto", tasks: t.row === undefined ? [] : [t.row] } }),
      view: async () => (!reach ? { kind: "unreachable" } : t.row === undefined ? { kind: "gone" } : { kind: "ok", reply: { task: t.row, result: null, steps: [] } }),
      answer: async (id: string, a: TaskAnswerRequest) => { t.calls.push(["answer", id, a]); return { kind: "ok", task: task(1) }; },
      stop: (id) => act("stop", id),
      openFile: () => Promise.resolve(true),
      message: (id, text) => act("message", id, text),
      resume: (id) => act("continue", id),
      think: (id, level) => act("think", id, level),
    },
    ais: aisOf(),
    folded: foldedGroups({ getItem: () => null, setItem: () => {} }),
    otherAis: async () => [],
    openLink: () => {},
    copy: () => {},
    onAnswered: () => { t.calls.push("answered"); },
    openInPalette: () => { t.calls.push("palette"); },
    close: () => { t.calls.push("close"); },
    now: () => t.at,
    setTimer: () => 0,
    clearTimer: () => {},
  });
  await view.ready;
  await flush();
  return { t, view, root };
}

test("a window of one task has its title, its state and its field, and writes only to that task", async () => {
  const { t, root } = await opened(task(1, { title: "Plan the trip" }));
  expect(root.querySelector("h1")?.textContent).toBe("Plan the trip");
  expect(t.text()).toContain("Working · 2m · about $0.14 so far");
  t.field().value = "by train";
  t.field().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as Event);
  await flush();
  expect(t.calls).toEqual([["message", idOf(1), "by train"]]);
  expect(t.field().value).toBe("");
  await t.press("Open in palette");
  await t.press("Stop");
  expect(t.calls.slice(1)).toEqual(["palette", ["stop", idOf(1)]]);
});

test("the card is answered here too, and the other windows hear about it", async () => {
  const { t } = await opened(asking(1));
  t.at += SETTLE_MS;
  t.row = task(1);
  await t.press("Allow once");
  expect(t.calls).toEqual([["answer", idOf(1), { n: 4, hash: "hash-a", answer: "once" }], "answered"]);
  expect(t.text()).not.toContain("Save a file to Documents?Note");
});

test("× closes only this window, and a task that is gone or tasks switched off close it too", async () => {
  const first = await opened(task(1));
  first.root.querySelector<HTMLElement>(".tk-close")?.click();
  expect(first.t.calls).toEqual(["close"]);
  const gone = await opened(task(1));
  gone.t.row = undefined;
  await gone.view.refresh();
  expect(gone.t.calls).toEqual(["close"]);
  const off = await opened(task(1));
  off.t.off = true;
  await off.view.refresh();
  expect(off.t.calls).toEqual(["close"]);
});

test("the window's label names its task, and nothing else does", () => {
  expect(taskOfWindow(`task-${idOf(1)}`)).toBe(idOf(1));
  expect(taskOfWindow("task-main")).toBeUndefined();
  expect(taskOfWindow("tasks")).toBeUndefined();
});

test("the menu of a task opens with the right button and from the keyboard", () => {
  const rows = document.createElement("div");
  const row = document.createElement("button");
  row.dataset["task"] = idOf(1);
  rows.append(row, document.createElement("p"));
  document.body.append(rows);
  const asked: string[] = [];
  offerTaskMenu(rows, (id) => asked.push(id));
  const key = (init: KeyboardEventInit) => row.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init } as never) as unknown as Event);
  row.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }) as unknown as Event);
  key({ key: "k", metaKey: true });
  key({ key: "F10", shiftKey: true });
  key({ key: "k" });
  const elsewhere = new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }) as unknown as Event;
  rows.lastElementChild?.dispatchEvent(elsewhere);
  expect(elsewhere.defaultPrevented).toBe(false);
  expect(asked).toEqual([idOf(1), idOf(1), idOf(1)]);
});

test("a card is quiet for half a second from the moment its window is seen", async () => {
  const { t, view } = await opened(asking(1));
  t.at += SETTLE_MS;
  view.focus();
  await t.press("Allow once");
  expect(t.calls).toEqual([]);
});

test("the window is ready also when the daemon does not answer, and says so", async () => {
  const { t } = await opened(task(1), false);
  expect(t.text()).toContain("Engine isn’t answering. Trying again…");
});

test("a grown window stays inside the screen", () => {
  const area = { left: 0, top: 25, width: 1440, height: 875 };
  expect(keptInside({ x: 528, y: 360 }, 585, area)).toEqual({ x: 528, y: 315 });
  expect(keptInside({ x: 1400, y: 0 }, 200, area)).toEqual({ x: 1056, y: 25 });
});

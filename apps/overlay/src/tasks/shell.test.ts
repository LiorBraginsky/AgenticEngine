import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTasksShell, TASKS_WIDTH } from "./shell.js";

const SRC_TAURI = join(import.meta.dir, "../../src-tauri");
const read = (path: string): unknown => JSON.parse(readFileSync(join(SRC_TAURI, path), "utf8"));

function shell() {
  const calls: string[] = [];
  const state = { content: 200, at: { x: 1000, y: 500 } };
  const log = (name: string) => async (...args: unknown[]) => { calls.push([name, ...args].join(" ")); };
  const s = createTasksShell({
    show: log("show"),
    hide: log("hide"),
    setFocusable: log("focusable"),
    setSize: log("size"),
    setPosition: log("at"),
    position: async () => state.at,
    measure: () => ({ content: state.content, screen: 900 }),
    area: async () => ({ left: 0, top: 25, width: 1440, height: 875 }),
  });
  return { s, calls, state };
}

test("the window cannot take the keyboard while it comes up, and can afterwards", async () => {
  const { s, calls } = shell();
  await s.show();
  expect(calls).toEqual(["focusable false", `size ${TASKS_WIDTH} 200`, "at 1044 688", "at 1044 688", "show", "focusable true"]);
});

test("it stands in the bottom right corner and grows upwards, and keeps its bottom edge on screen where the person moved it", async () => {
  const { s, calls, state } = shell();
  state.content = 300;
  s.fit();
  await s.hide();
  expect(calls).toEqual([`size ${TASKS_WIDTH} 300`, "at 1044 588", "hide"]);
  calls.length = 0;
  s.moved();
  state.content = 400;
  s.fit();
  await s.hide();
  expect(calls).toEqual([`size ${TASKS_WIDTH} 400`, "at 1000 400", "hide"]);
  calls.length = 0;
  state.content = 5000;
  state.at = { x: 1000, y: 30 };
  s.fit();
  await s.hide();
  expect(calls).toEqual([`size ${TASKS_WIDTH} 585`, "at 1000 215", "hide"]);
  calls.length = 0;
  s.moved();
  state.content = 300;
  state.at = { x: 1000, y: 600 };
  s.fit();
  await s.hide();
  expect(calls).toEqual([`size ${TASKS_WIDTH} 300`, "at 1000 600", "hide"]);
});

test("the shell makes the same window: hidden, never focused by itself, as wide as the page believes", () => {
  const { app } = read("tauri.conf.json") as { app: { windows: Record<string, unknown>[] } };
  expect(app.windows.find((w) => w["label"] === "tasks")).toMatchObject({ url: "tasks.html", width: TASKS_WIDTH, visible: false, focus: false, focusable: false });
});

test("the window may only show, hide, size and place itself", () => {
  const { windows, permissions } = read("capabilities/tasks.json") as { windows: string[]; permissions: string[] };
  expect(windows).toEqual(["tasks"]);
  expect(permissions.toSorted()).toEqual([
    "core:default",
    "core:window:allow-hide",
    "core:window:allow-set-focusable",
    "core:window:allow-set-position",
    "core:window:allow-set-size",
    "core:window:allow-show",
  ]);
});

test("an open window that grows stays on its monitor when the pointer is on another one", async () => {
  const at: string[] = [];
  let content = 200;
  let pointerLeft = 0;
  let windowTop = 25;
  const done = async (): Promise<void> => {};
  const s = createTasksShell({
    show: done, hide: done, setFocusable: done,
    setSize: async (_, height) => { if (height === 300) windowTop = 925; },
    setPosition: async (x, y) => { at.push(`${x} ${y}`); },
    position: async () => ({ x: 0, y: 0 }),
    measure: () => ({ content, screen: 900 }),
    area: async (of) => ({ left: of === "pointer" ? pointerLeft : 0, top: of === "pointer" ? 25 : windowTop, width: 1440, height: 875 }),
  });
  await s.show();
  at.length = 0;
  pointerLeft = 1440;
  content = 300;
  s.fit();
  await s.hide();
  expect(at).toEqual(["1044 588"]);
  await s.show();
  expect(at.at(-1)).toBe("2484 588");
});

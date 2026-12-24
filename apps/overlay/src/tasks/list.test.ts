import { expect, test } from "bun:test";
import { asking, idOf, NOW, task } from "./fixtures.test-util.js";
import { foldedGroups, renderTaskList } from "./list.js";

function memoryStorage(first?: string) {
  let saved = first ?? null;
  return { getItem: () => saved, setItem: (_: string, v: string) => { saved = v; } };
}
const render = (tasks: Parameters<typeof renderTaskList>[0]["tasks"], storage = memoryStorage()) => {
  const opened: string[] = [];
  return { el: renderTaskList({ tasks, now: NOW, folded: foldedGroups(storage), onOpen: (t) => opened.push(t.id) }), opened };
};

test("tasks stand in three groups, those that need the person first", () => {
  const { el } = render([task(1), task(2, { status: "done" }), asking(3), task(4, { status: "failed", reason: "credit" }), task(5, { status: "stopped" })]);
  expect([...el.querySelectorAll("summary")].map((s) => s.textContent)).toEqual(["Needs you · 2", "Working · 1", "Done · 2"]);
  expect([...el.querySelectorAll("details")].map((d) => [...d.querySelectorAll<HTMLElement>("[data-task]")].map((r) => r.dataset["task"]))).toEqual([[idOf(3), idOf(4)], [idOf(1)], [idOf(2), idOf(5)]]);
});

test("only a task with a question opens from the list", () => {
  const { el, opened } = render([asking(1), task(2)]);
  expect([...el.querySelectorAll("button")].map((b) => b.dataset["task"])).toEqual([idOf(1)]);
  el.querySelector("button")?.click();
  expect(opened).toEqual([idOf(1)]);
});

test("nothing yet", () => {
  expect(render([]).el.textContent).toBe("No tasks yetTry saying “Compare three note apps.”");
});

test("a folded group stays folded the next time, and broken storage folds nothing", () => {
  const storage = memoryStorage();
  foldedGroups(storage).set("needs", true);
  const { el } = render([asking(1), task(2)], storage);
  expect([...el.querySelectorAll("details")].map((d) => d.open)).toEqual([false, true]);
  foldedGroups(storage).set("needs", false);
  expect(foldedGroups(storage).has("needs")).toBe(false);
  expect(foldedGroups(memoryStorage("{oops")).has("needs")).toBe(false);
  expect(foldedGroups(memoryStorage('{"needs":1}')).has("needs")).toBe(false);
});

test("a title is text, never markup", () => {
  const { el } = render([task(1, { title: "<b>x</b>\u202E" })]);
  expect(el.querySelector("b")).toBeNull();
  expect(el.querySelector(".tk-name")?.textContent).toBe("<b>x</b>\uFFFD");
});

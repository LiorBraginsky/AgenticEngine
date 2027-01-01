import { expect, test } from "bun:test";
import type { TaskRow, TaskViewReply } from "@agentic/contracts";
import { idOf, NOW, task } from "../tasks/fixtures.test-util.js";
import type { CardEvent } from "./api.js";
import { isTaskItem, renderTaskNews, type TaskItem } from "./task-card.js";

const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const ITEM: TaskItem = {
  id: "11111111-1111-4111-8111-111111111111", seq: 1, createdAt: "2026-12-24T12:00:00.000Z",
  text: "<b>Bear</b> came out cheaper. The report is saved.", trigger: { kind: "task", label: "Background tasks" },
  action: { kind: "open_task", taskId: idOf(1) }, state: "card", canSay: true, why: "Speak first is off.",
};

async function shown(row: TaskRow | undefined, file?: TaskViewReply["file"], opens = true, item = ITEM) {
  const host = document.createElement("div");
  const events: CardEvent[] = [];
  const opened: unknown[] = [];
  const files: string[] = [];
  let closed = 0;
  renderTaskNews(host, item, {
    task: () => Promise.resolve(row && { task: row, result: null, steps: [], ...(file && { file }) }),
    openFile: (id) => { files.push(id); return Promise.resolve(opens); },
    event: (ev) => { events.push(ev); return Promise.resolve("ok"); },
    action: (a) => { opened.push(a); return Promise.resolve(true); },
    close: () => { closed++; },
  });
  await settle();
  const at = (sel: string): HTMLElement => host.querySelector<HTMLElement>(sel)!;
  return { host, events, opened, files, at, closed: () => closed };
}

test("the card shows Engine's own words as text, and opens the task", async () => {
  const t = await shown(task(1, { status: "done", resultLine: "Bear costs $30.", endedAt: NOW }));
  expect([".proactive-kind", ".proactive-title", ".proactive-text"].map((s) => t.at(s).textContent)).toEqual(["Ready", "Compare three note apps", ITEM.text]);
  expect(t.host.querySelector("b")).toBeNull();
  t.at('[data-proactive="action"]').click();
  await settle();
  expect([t.opened, t.events, t.closed()]).toEqual([[ITEM.action], ["opened"], 1]);
});

test("a failure says why; a task that can't be read leaves the plain news", async () => {
  const failed = await shown(task(1, { status: "failed", reason: "credit", endedAt: NOW }));
  expect([failed.at(".proactive-kind"), ...failed.host.querySelectorAll(".proactive-text")].map((e) => e.textContent)).toEqual(["Didn’t finish", ITEM.text, "Your account needs credit. Add credit with your provider, then continue."]);
  const plain = await shown(undefined);
  expect(plain.at(".proactive-title").textContent).toBe(ITEM.text);
  expect(plain.at(".proactive-text").hidden).toBe(true);
});

test("Why and the speech buttons stay behind the ⋯ button, also with Speak first off: an open conversation still tells of tasks", async () => {
  const t = await shown(task(1, { status: "done", endedAt: NOW }), undefined, true, { ...ITEM, canSay: false });
  expect(t.at(".proactive-links").hidden).toBe(true);
  t.at('[data-proactive="more"]').click();
  expect(t.at(".proactive-links").hidden).toBe(false);
  expect([...t.at(".proactive-links").children].map((b) => b.textContent)).toEqual(["Why?", "Don't speak today", "Never speak for tasks"]);
  t.at('[data-proactive="why"]').click();
  expect(t.at(".proactive-why").hidden).toBe(false);
  t.at('[data-proactive="more"]').click();
  expect(t.at(".proactive-why").hidden).toBe(true);
});

test("a file the task wrote opens from the card; one that is not plain text is shown in Finder", async () => {
  const done = task(1, { status: "done", endedAt: NOW });
  const t = await shown(done, { name: "notes.md", opens: true });
  const open = t.at('[data-proactive="file"]');
  expect([open.textContent, open.title]).toEqual(["Open file", "notes.md"]);
  open.click();
  await settle();
  expect([t.files, t.events, t.closed()]).toEqual([[idOf(1)], ["opened"], 1]);
  const shell = await shown(done, { name: "run.command", opens: false }, false);
  const reveal = shell.at('[data-proactive="file"]') as HTMLButtonElement;
  expect(reveal.textContent).toBe("Show in Finder");
  reveal.click();
  await settle();
  expect([shell.at(".proactive-note").textContent, reveal.disabled, shell.closed()]).toEqual(["Couldn't open the file.", false, 0]);
  expect((await shown(done)).host.querySelector('[data-proactive="file"]')).toBeNull();
});

test("Tell me asks Engine about the task by its title; the fixed text is not read aloud any more", async () => {
  const t = await shown(task(1, { status: "done", endedAt: NOW }));
  expect(t.host.querySelector('[data-proactive="say"]')).toBeNull();
  t.at('[data-proactive="tell"]').click();
  await settle();
  expect([t.opened, t.events, t.closed()]).toEqual([[{ kind: "tell_task", title: "Compare three note apps" }], ["opened"], 1]);
});

test("only news of a task gets this card", () => {
  expect(isTaskItem(ITEM)).toBe(true);
  expect(isTaskItem({ ...ITEM, action: { kind: "open_commitments" } })).toBe(false);
});

test("a task that the person did not allow to finish is not shown as ready", async () => {
  const t = await shown(task(1, { status: "done", notAllowed: true, endedAt: NOW }));
  const card = t.at(".proactive-card");
  expect([card.dataset["status"], t.at(".proactive-kind").textContent]).toEqual(["denied", "Not allowed"]);
});

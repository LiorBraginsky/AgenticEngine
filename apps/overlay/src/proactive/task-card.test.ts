import { expect, test } from "bun:test";
import type { TaskRow } from "@agentic/contracts";
import { idOf, NOW, task } from "../tasks/fixtures.test-util.js";
import type { CardEvent } from "./api.js";
import { isTaskItem, renderTaskNews, type TaskItem } from "./task-card.js";

const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const ITEM: TaskItem = {
  id: "11111111-1111-4111-8111-111111111111", seq: 1, createdAt: "2026-12-24T12:00:00.000Z",
  text: "“Compare three note apps” is ready", trigger: { kind: "task", label: "Background tasks" },
  action: { kind: "open_task", taskId: idOf(1) }, state: "card", canSay: false, why: "Speak first is off.",
};

async function shown(row: TaskRow | undefined) {
  const host = document.createElement("div");
  const events: CardEvent[] = [];
  const opened: unknown[] = [];
  let closed = 0;
  renderTaskNews(host, ITEM, {
    task: () => Promise.resolve(row),
    event: (ev) => { events.push(ev); return Promise.resolve("ok"); },
    action: (a) => { opened.push(a); return Promise.resolve(true); },
    close: () => { closed++; },
  });
  await settle();
  const at = (sel: string): HTMLElement => host.querySelector<HTMLElement>(sel)!;
  return { host, events, opened, at, closed: () => closed };
}

test("the card tells the main point of the result as text, and opens the task", async () => {
  const t = await shown(task(1, { status: "done", resultLine: "<b>Bear</b> is the cheapest.", endedAt: NOW }));
  expect([".proactive-kind", ".proactive-title", ".proactive-text"].map((s) => t.at(s).textContent)).toEqual(["Ready", "Compare three note apps", "<b>Bear</b> is the cheapest."]);
  expect(t.host.querySelector("b")).toBeNull();
  t.at('[data-proactive="action"]').click();
  await settle();
  expect([t.opened, t.events, t.closed()]).toEqual([[ITEM.action], ["opened"], 1]);
});

test("a failure says why; a task that can't be read leaves the plain news", async () => {
  const failed = await shown(task(1, { status: "failed", reason: "credit", endedAt: NOW }));
  expect([failed.at(".proactive-kind").textContent, failed.at(".proactive-text").textContent]).toEqual(["Didn’t finish", "Your account needs credit. Add credit with your provider, then continue."]);
  const plain = await shown(undefined);
  expect(plain.at(".proactive-title").textContent).toBe(ITEM.text);
  expect(plain.at(".proactive-text").hidden).toBe(true);
});

test("Why, Mute and Never stay behind the ⋯ button", async () => {
  const t = await shown(task(1, { status: "done", endedAt: NOW }));
  expect(t.at(".proactive-links").hidden).toBe(true);
  t.at('[data-proactive="more"]').click();
  expect(t.at(".proactive-links").hidden).toBe(false);
  expect([...t.at(".proactive-links").children].map((b) => b.textContent)).toEqual(["Why this card?", "Mute today", "Never speak first for tasks"]);
  t.at('[data-proactive="why"]').click();
  expect(t.at(".proactive-why").hidden).toBe(false);
  t.at('[data-proactive="more"]').click();
  expect(t.at(".proactive-why").hidden).toBe(true);
});

test("only news of a task gets this card", () => {
  expect(isTaskItem(ITEM)).toBe(true);
  expect(isTaskItem({ ...ITEM, action: { kind: "open_commitments" } })).toBe(false);
});

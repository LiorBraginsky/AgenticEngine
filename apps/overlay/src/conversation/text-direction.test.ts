import { expect, test } from "bun:test";
import { renderFacts } from "../memory/render.js";
import { createPalette } from "../palette/palette.js";
import { renderProactiveCard } from "../proactive/card.js";
import { renderTaskNews, type TaskItem } from "../proactive/task-card.js";
import { renderTaskCard } from "../tasks/card.js";
import { asking, card, idOf, NOW, task } from "../tasks/fixtures.test-util.js";
import { foldedGroups, taskRow } from "../tasks/list.js";
import { renderThread } from "../tasks/thread.js";
import { renderConversation } from "../widgets/conversation.js";
import { markerRow } from "./feed-view.js";

const HEBREW = "שלום, מה שלומך?";

function directions(host: HTMLElement): string[] {
  const holders = [...host.querySelectorAll<HTMLElement>("*")].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent === HEBREW));
  expect(holders.length).toBeGreaterThan(0);
  return holders.map((e) => e.dir);
}
const box = (...parts: (HTMLElement | null)[]): HTMLElement => {
  const host = document.createElement("div");
  host.append(...parts.filter((p) => p !== null));
  return host;
};

test("the field and the turns of the palette take their direction from the text", () => {
  const host = box();
  const p = createPalette(host, { onAsk: () => {}, onCommand: () => {}, onCopy: () => {}, busy: () => false });
  expect(p.input.dir).toBe("auto");
  p.requestStarted(HEBREW);
  p.answer(HEBREW);
  expect(directions(host.querySelector<HTMLElement>(".pl-chat")!)).toEqual(["auto", "auto"]);
});

test("the answer card takes its direction from the text", () => {
  const host = box();
  renderConversation(host, [{ role: "user", text: HEBREW }, { role: "engine", text: HEBREW }]);
  expect(directions(host)).toEqual(["auto", "auto"]);
});

test("a fact and the field that edits it take their direction from the text", () => {
  const host = box();
  renderFacts(host, [{ id: "F1", fact: HEBREW, provenance: "thread:1", scope: "global", expiry: null, confidence: 1, authored_by: "human" }], { onEditFact: () => {} });
  expect(directions(host)).toEqual(["auto"]);
  host.querySelector<HTMLButtonElement>(".act-edit")!.click();
  expect(host.querySelector("textarea")!.dir).toBe("auto");
});

test("a task takes its direction from the text in the list, in its thread, on its card and in the conversation", () => {
  const row = task(1, { title: HEBREW, status: "done" });
  const step = { n: 1, status: "done", tool: null, target: null, text: HEBREW } as const;
  const thread = renderThread({
    reply: { task: row, result: HEBREW, steps: [{ ...step, kind: "user" }, { ...step, n: 2, kind: "model" }, { ...step, n: 3, kind: "user" }] },
    box: undefined, folded: foldedGroups({ getItem: () => null, setItem: () => {} }), openLink: () => {},
  });
  const question = renderTaskCard({ task: { ...asking(1), title: HEBREW }, card: card(), mode: "auto", now: () => NOW, onOpen: () => {}, onAnswer: () => {} });
  const marker = markerRow({ key: "t", at: NOW, text: HEBREW, task: { status: "done", line: "Ready", open: () => {} } }, NOW);
  const all = directions(box(taskRow(row, { now: NOW, markOf: () => document.createElement("i"), onOpen: () => {} }), ...thread, question.el, marker));
  expect(all).toHaveLength(8);
  expect(new Set(all)).toEqual(new Set(["auto"]));
});

test("a reminder and the news of a task take their direction from the text", async () => {
  const base = { id: idOf(9), seq: 1, createdAt: "2026-12-10T12:00:00.000Z", text: HEBREW, state: "card", canSay: false, why: "" } as const;
  const h = { event: () => Promise.resolve("ok" as const), action: () => Promise.resolve(true), close: () => {} };
  const reminder = box();
  renderProactiveCard(reminder, { ...base, trigger: { kind: "reminder", label: "" } }, h);
  expect(directions(reminder)).toEqual(["auto"]);
  const news = box();
  const item: TaskItem = { ...base, trigger: { kind: "task", label: "" }, action: { kind: "open_task", taskId: idOf(1) } };
  const loaded = Promise.resolve({ task: task(1, { status: "done", title: HEBREW, resultLine: HEBREW }), result: null, steps: [] });
  renderTaskNews(news, item, { ...h, task: () => loaded, openFile: () => Promise.resolve(true) });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(directions(news)).toEqual(["auto", "auto"]);
});

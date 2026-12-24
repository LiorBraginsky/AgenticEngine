import { afterEach, expect, test } from "bun:test";
import { createConversationFeed } from "../conversation/feed.js";
import { fakeConversation, history } from "../conversation/fake-daemon.test-util.js";
import type { TasksPanel } from "../tasks/panel.js";
import { createPalette, type Palette } from "./palette.js";

const settle = async (): Promise<void> => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const rect = (top: number, bottom: number) => (): DOMRect => ({ top, bottom, height: bottom - top }) as DOMRect;

let host: HTMLElement | undefined;
afterEach(() => { host?.remove(); host = undefined; });

async function chatWithNews(): Promise<{ p: Palette; read: string[][] }> {
  host = document.createElement("div");
  document.body.appendChild(host);
  const read: string[][] = [];
  const panel = {
    element: document.createElement("div"), footer: document.createElement("div"),
    on: () => true, check: () => Promise.resolve(true), inThread: () => false, pause: () => {}, resume: () => {},
  } as unknown as TasksPanel;
  const p = createPalette(host, {
    onAsk: () => {}, onCommand: () => {}, onCopy: () => {}, busy: () => false,
    feed: createConversationFeed({ loadPage: fakeConversation(history(2)).loadPage }),
    markers: { list: () => [{ key: "task-1", at: Date.now(), text: "Notes", startedAt: 1, task: { status: "done", line: "Ready", open: () => {} } }], refresh: () => Promise.resolve(true) },
    rituals: { element: document.createElement("div"), refresh: () => {} },
    tasks: { panel, showSmallWindow: () => {}, read: (keys) => read.push([...keys]) },
  });
  p.record(undefined, "started", true);
  await settle();
  const row = p.root.querySelector<HTMLElement>(".feed-news")!;
  row.getBoundingClientRect = rect(10, 30);
  row.closest<HTMLElement>(".pl-chat")!.getBoundingClientRect = rect(0, 100);
  return { p, read };
}

test("news on screen counts as read when the person closes the palette or asks on", async () => {
  const closed = await chatWithNews();
  closed.p.hidden();
  expect(closed.read).toEqual([["task-1"]]);
  host?.remove();
  const asked = await chatWithNews();
  asked.p.requestStarted("tell me more");
  expect(asked.read[0]).toEqual(["task-1"]);
});

test("news that came while the palette was hidden is not read by the palette opening elsewhere", async () => {
  const reopened = await chatWithNews();
  reopened.p.popToRoot();
  expect(reopened.p.view()).toBe("root");
  expect(reopened.read).toEqual([]);
  host?.remove();
  const card = await chatWithNews();
  card.p.openRituals();
  expect(card.p.view()).toBe("rituals");
  expect(card.read).toEqual([]);
});

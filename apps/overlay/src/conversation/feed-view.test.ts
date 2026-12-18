/**
 * The feed view: rows with time and date, scroll to the top loads the older page once and keeps
 * the reader's place, the start of the conversation is marked. happy-dom has no layout, so the
 * scroller's heights are given: each row is 20 px, the view 100 px.
 */
import { afterEach, expect, test } from "bun:test";
import { createConversationFeed } from "./feed.js";
import { attachFeedView, formatWhen, type FeedView } from "./feed-view.js";
import { fakeConversation, history } from "./fake-daemon.test-util.js";

const NOW = Date.UTC(2026, 11, 18, 12, 30);
let scroller: HTMLElement | undefined;
let view: FeedView | undefined;
afterEach(() => { view?.dispose(); scroller?.remove(); view = undefined; scroller = undefined; });

function laidOut(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  let top = 0;
  Object.defineProperty(el, "clientHeight", { get: () => 100 });
  Object.defineProperty(el, "scrollHeight", { get: () => el.childElementCount * 20 });
  Object.defineProperty(el, "scrollTop", {
    get: () => top,
    set: (v: number) => { top = Math.max(0, Math.min(v, el.childElementCount * 20 - 100)); },
  });
  scroller = el;
  return el;
}

const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

test("each message shows its text, and its time; the date too when it is not today", async () => {
  const conv = fakeConversation([
    { id: "a", role: "user", content: "yesterday's question", created_at: NOW - 86_400_000 },
    { id: "b", role: "assistant", content: "today's answer", created_at: NOW - 60_000 },
    { id: "c", role: "user", content: "[forgotten]", created_at: NOW - 30_000 },
  ]);
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  view = attachFeedView({ scroller: laidOut(), feed, now: () => NOW, locale: "en-GB" });
  await view.refresh();
  const rows = [...scroller!.querySelectorAll<HTMLElement>(".feed-row")];
  expect(rows.map((r) => r.querySelector(".turn")?.textContent ?? null)).toEqual(["yesterday's question", "today's answer", null]);
  expect(rows.map((r) => r.className)).toEqual(["feed-row feed-user", "feed-row feed-engine", "feed-row feed-user"]);
  const times = rows.map((r) => r.querySelector(".feed-time")?.textContent);
  expect(times[0]).toBe(formatWhen(NOW - 86_400_000, NOW, "en-GB"));
  expect(times[0]).toContain("17 Dec");
  expect(times[1]).not.toContain("Dec");
  expect(times[1]).toMatch(/\d\d:\d\d/);
  // A forgotten message is a quiet placeholder, never the raw marker.
  expect(rows[2]!.querySelector(".feed-forgotten")?.textContent).toBe("Forgotten message");
  expect(scroller!.textContent).not.toContain("[forgotten]");
});

test("formatWhen: a date in another year carries the year", () => {
  expect(formatWhen(Date.UTC(2025, 0, 3, 9, 5), NOW, "en-GB")).toContain("2025");
  expect(formatWhen(Date.UTC(2026, 0, 3, 9, 5), NOW, "en-GB")).not.toContain("2026");
});

test("opens at the latest; scrolling to the top loads the older page once and keeps the place", async () => {
  const conv = fakeConversation(history(70, NOW));
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const el = laidOut();
  view = attachFeedView({ scroller: el, feed, now: () => NOW });
  await view.refresh();
  expect(el.scrollTop).toBe(el.scrollHeight - 100); // the latest in view
  const firstKey = el.querySelector<HTMLElement>(".feed-row")!.dataset.key;
  conv.hold();
  el.scrollTop = 0;
  el.dispatchEvent(new window.Event("scroll") as unknown as Event);
  el.dispatchEvent(new window.Event("scroll") as unknown as Event); // still at the top while it loads
  expect(el.querySelector(".feed-older")?.textContent).toBe("Loading earlier messages…");
  conv.release();
  await settle();
  expect(conv.asked).toEqual([undefined, "c40"]);
  expect(el.querySelectorAll(".feed-row")).toHaveLength(60);
  // The message that was at the top is where it was on screen (y 0), with 30 rows added above it.
  const row = el.querySelector<HTMLElement>(`[data-key="${firstKey}"]`)!;
  const index = [...el.children].indexOf(row);
  expect(index).toBe(30);
  expect(index * 20 - el.scrollTop).toBe(0);
  // To the end: the start is marked and nothing more is asked.
  el.scrollTop = 0;
  el.dispatchEvent(new window.Event("scroll") as unknown as Event);
  await settle();
  expect(el.querySelectorAll(".feed-row")).toHaveLength(70);
  expect(el.querySelector(".feed-start")?.textContent).toBe("Start of the conversation");
  el.scrollTop = 0;
  el.dispatchEvent(new window.Event("scroll") as unknown as Event);
  await settle();
  expect(conv.asked).toEqual([undefined, "c40", "c10"]);
});

test("refresh with nothing new does not redraw; something new while reading older keeps the place", async () => {
  const conv = fakeConversation(history(40, NOW));
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const el = laidOut();
  view = attachFeedView({ scroller: el, feed, now: () => NOW });
  await view.refresh();
  const first = el.firstElementChild;
  expect(await view.refresh()).toEqual({ kind: "ok", changed: false });
  expect(el.firstElementChild).toBe(first); // same nodes: nothing was redrawn
  el.scrollTop = 100; // the user scrolled up to read
  conv.all.push({ id: "n", role: "assistant", content: "new", created_at: NOW + 1 });
  await view.refresh();
  expect(el.scrollTop).toBe(100);
  expect(el.lastElementChild?.querySelector(".turn")?.textContent).toBe("new");
});

test("too few messages to scroll: older pages load on their own", async () => {
  const conv = fakeConversation(history(8, NOW), 2);
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  view = attachFeedView({ scroller: laidOut(), feed, now: () => NOW });
  await view.refresh();
  await settle();
  // 100 px of view, 20 px rows: it loads until the view can scroll.
  expect(scroller!.querySelectorAll(".feed-row").length).toBeGreaterThanOrEqual(6);
});

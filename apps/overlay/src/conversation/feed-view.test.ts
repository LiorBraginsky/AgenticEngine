/**
 * The feed view: rows with time and date, scroll to the top loads the older page once and keeps
 * the reader's place, the start of the conversation is marked. happy-dom has no layout, so the
 * scroller's heights are given: each row is 20 px, the view 100 px.
 */
import { afterEach, expect, test } from "bun:test";
import { createConversationFeed, MAX_FEED_MESSAGES } from "./feed.js";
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
  expect(times[1]).toMatch(/\d:\d\d/);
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

const scrollTo = (el: HTMLElement, top: number): void => {
  el.scrollTop = top;
  el.dispatchEvent(new window.Event("scroll") as unknown as Event);
};

test("each message names its author for screen readers (You / Engine), outside the text", async () => {
  const conv = fakeConversation(history(2, NOW));
  view = attachFeedView({ scroller: laidOut(), feed: createConversationFeed({ loadPage: conv.loadPage }), now: () => NOW });
  await view.refresh();
  const rows = [...scroller!.querySelectorAll<HTMLElement>(".feed-row")];
  expect(rows.map((r) => r.querySelector(".feed-sr")?.textContent)).toEqual(["You", "Engine"]);
  expect(rows.map((r) => r.querySelector(".turn")?.textContent)).toEqual(["message 0", "message 1"]);
});

test("the row cap never drops rows above a reader who scrolled up; at the bottom it trims", async () => {
  const conv = fakeConversation(history(100, NOW));
  const feed = createConversationFeed({ loadPage: conv.loadPage, maxMessages: 40 });
  const el = laidOut();
  view = attachFeedView({ scroller: el, feed, now: () => NOW });
  await view.refresh();
  scrollTo(el, 0);
  await settle();
  expect(el.querySelectorAll(".feed-row")).toHaveLength(60);
  scrollTo(el, 100); // reading the older page
  const reading = el.querySelector<HTMLElement>(".feed-row")!.dataset.key;
  conv.all.push({ id: "n1", role: "user", content: "new", created_at: NOW + 1 });
  await view.refresh(); // e.g. the window was focused again
  expect(el.querySelectorAll(".feed-row")).toHaveLength(61);
  expect(el.querySelector<HTMLElement>(".feed-row")!.dataset.key).toBe(reading);
  expect(el.scrollTop).toBe(100);
  el.scrollTop = el.scrollHeight; // back at the latest
  await view.refresh();
  expect(el.querySelectorAll(".feed-row").length).toBeLessThanOrEqual(40);
  expect(el.lastElementChild?.querySelector(".turn")?.textContent).toBe("new");
});

test("an older page that fails: one quiet Retry row, no automatic retries; Retry or a new scroll to the top loads it", async () => {
  const conv = fakeConversation(history(70, NOW));
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const el = laidOut();
  view = attachFeedView({ scroller: el, feed, now: () => NOW });
  await view.refresh();
  conv.down = true;
  scrollTo(el, 0);
  await settle();
  expect(el.querySelector(".feed-retry")?.textContent).toBe("Couldn't load earlier messages. Retry");
  expect(el.querySelectorAll(".feed-retry")).toHaveLength(1);
  scrollTo(el, 0); // still at the top (a redraw's scroll event): not a new try
  await settle();
  expect(conv.asked).toEqual([undefined, "c40"]);
  // The button tries again (still down: the row stays).
  el.querySelector<HTMLButtonElement>(".feed-retry-btn")!.click();
  await settle();
  expect(conv.asked).toEqual([undefined, "c40", "c40"]);
  expect(el.querySelector(".feed-retry")).not.toBeNull();
  // Back up: leaving the top and coming back tries again, and this time it loads.
  conv.down = false;
  scrollTo(el, 200);
  scrollTo(el, 0);
  await settle();
  expect(conv.asked).toEqual([undefined, "c40", "c40", "c40"]);
  expect(el.querySelector(".feed-retry")).toBeNull();
  expect(el.querySelectorAll(".feed-row")).toHaveLength(60);
});

test("too few messages to scroll and the older load fails: it stops (no loop) and offers Retry", async () => {
  const conv = fakeConversation(history(8, NOW), 2);
  // Each answer arrives on a later task, as a real fetch does (a loop then shows as more asks).
  const nextTask = async (): Promise<void> => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); };
  const feed = createConversationFeed({ loadPage: (b) => new Promise((r) => setTimeout(() => void conv.loadPage(b).then(r), 0)) });
  await feed.loadLatest();
  conv.down = true;
  view = attachFeedView({ scroller: laidOut(), feed, now: () => NOW });
  view.render("bottom");
  await nextTask();
  expect(conv.asked).toEqual([undefined, "c6"]);
  expect(scroller!.querySelector(".feed-retry")).not.toBeNull();
  conv.down = false;
  scroller!.querySelector<HTMLButtonElement>(".feed-retry-btn")!.click();
  await nextTask();
  // Retry works, and filling the view goes on by itself again.
  expect(scroller!.querySelectorAll(".feed-row").length).toBeGreaterThanOrEqual(6);
});

test("canDraw false: a load that lands does not draw over what the owner shows", async () => {
  const conv = fakeConversation(history(4, NOW));
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const el = laidOut();
  let covered = true;
  view = attachFeedView({ scroller: el, feed, now: () => NOW, canDraw: () => !covered });
  el.textContent = "Daemon unreachable";
  expect(await view.refresh()).toEqual({ kind: "ok", changed: true });
  expect(el.textContent).toBe("Daemon unreachable");
  covered = false;
  view.render("bottom");
  expect(el.querySelectorAll(".feed-row")).toHaveLength(4);
});

test("rowActions: a row's control sits beside its time; a redraw (older page above) keeps its focus", async () => {
  const conv = fakeConversation(history(70, NOW));
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const el = laidOut();
  const rowActions = (m: { key: string }): HTMLElement => {
    const b = document.createElement("button");
    b.className = "act one";
    b.textContent = `act ${m.key}`;
    return b;
  };
  view = attachFeedView({ scroller: el, feed, now: () => NOW, rowActions });
  await view.refresh();
  const first = el.querySelector<HTMLElement>('[data-key="m40"] .feed-meta .act')!;
  expect(first.previousElementSibling?.className).toBe("feed-time");
  first.focus();
  el.scrollTop = 0; // a keyboard user tabbed to the top row: the older page loads
  el.dispatchEvent(new window.Event("scroll") as unknown as Event);
  await settle();
  expect(el.querySelectorAll(".feed-row")).toHaveLength(60);
  expect(document.activeElement).not.toBe(first); // the row was redrawn...
  expect(document.activeElement).toBe(el.querySelector('[data-key="m40"] .act')); // ...and its copy has the focus
});

test("a run of consecutive forgotten messages is ONE quiet row with the first one's time; a single one keeps its own row", async () => {
  const day = NOW - 86_400_000;
  const conv = fakeConversation([
    { id: "a", role: "user", content: "kept", created_at: day },
    { id: "b", role: "assistant", content: "[forgotten]", created_at: day + 60_000 },
    { id: "c", role: "user", content: "[forgotten]", created_at: day + 120_000 },
    { id: "d", role: "assistant", content: "[forgotten]", created_at: day + 180_000 },
    { id: "e", role: "user", content: "also kept", created_at: NOW - 120_000 },
    { id: "f", role: "assistant", content: "[forgotten]", created_at: NOW - 60_000 },
  ]);
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  view = attachFeedView({ scroller: laidOut(), feed, now: () => NOW, locale: "en-GB" });
  await view.refresh();
  const rows = [...scroller!.querySelectorAll<HTMLElement>(".feed-row")];
  expect(rows.map((r) => r.querySelector(".turn, .feed-forgotten")?.textContent)).toEqual(["kept", "3 forgotten messages", "also kept", "Forgotten message"]);
  expect(rows[1]!.className).toBe("feed-row feed-forgotten-run");
  expect(rows[1]!.dataset.keys).toBe("b c d");
  expect(rows[1]!.querySelector(".feed-time")!.textContent).toBe(formatWhen(day + 60_000, NOW, "en-GB")); // with the date: not today
  expect(rows[3]!.className).toBe("feed-row feed-engine");
});

test("a message forgotten elsewhere: the next sync shows it on the newest page; a re-reading sync on any loaded page", async () => {
  const conv = fakeConversation(history(70, NOW));
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const el = laidOut();
  view = attachFeedView({ scroller: el, feed, now: () => NOW });
  await view.refresh();
  el.scrollTop = 0;
  el.dispatchEvent(new window.Event("scroll") as unknown as Event);
  await settle();
  const text = (key: string): string | null | undefined => el.querySelector(`[data-key="${key}"]`)?.querySelector(".turn, .feed-forgotten")?.textContent;
  expect(text("m20")).toBe("message 20"); // on the older page
  // Another window (Memory) forgot one message on each page.
  conv.all[20] = { ...conv.all[20]!, content: "[forgotten]" };
  conv.all[65] = { ...conv.all[65]!, content: "[forgotten]" };
  await view.refresh();
  expect(text("m65")).toBe("Forgotten message");
  await view.refresh({ reread: true });
  expect(text("m20")).toBe("Forgotten message");
  expect(el.textContent).not.toContain("message 20");
});

test("a long forgotten stretch (one row, nothing to scroll) loads older pages only up to the cap; a refresh at the bottom loads none", async () => {
  const conv = fakeConversation(history(400, NOW).map((m) => ({ ...m, content: "[forgotten]" })));
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const el = laidOut();
  view = attachFeedView({ scroller: el, feed, now: () => NOW });
  await view.refresh();
  for (let i = 0; i < 20; i++) await settle(); // every automatic load chained on the last one
  expect(el.querySelectorAll(".feed-row")).toHaveLength(1);
  expect(feed.messages()).toHaveLength(MAX_FEED_MESSAGES);
  expect(feed.hasOlder()).toBe(true);
  const asked = conv.asked.length;
  await view.refresh();
  for (let i = 0; i < 20; i++) await settle();
  expect(feed.messages()).toHaveLength(MAX_FEED_MESSAGES);
  expect(conv.asked.length).toBe(asked + 1); // only the newest page
});

test("at the cap with a count that is not a multiple of the page: a refresh with nothing new asks for no older page", async () => {
  const conv = fakeConversation(history(400, NOW).map((m) => ({ ...m, content: "[forgotten]" })));
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const el = laidOut();
  view = attachFeedView({ scroller: el, feed, now: () => NOW });
  await view.refresh();
  for (let i = 0; i < 20; i++) await settle();
  conv.all.push(...history(2, NOW, "new")); // one new turn: 302 loaded before the trim
  await view.refresh();
  for (let i = 0; i < 20; i++) await settle();
  for (let n = 0; n < 3; n++) {
    const asked = conv.asked.length;
    await view.refresh();
    for (let i = 0; i < 20; i++) await settle();
    expect(conv.asked.slice(asked)).toEqual([undefined]); // only the newest page, every time
    expect(feed.messages().length).toBeLessThanOrEqual(MAX_FEED_MESSAGES);
  }
  expect(el.textContent).toContain("new 1");
});

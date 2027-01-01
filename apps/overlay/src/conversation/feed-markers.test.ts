import { afterEach, expect, test } from "bun:test";
import { createConversationFeed, type FeedMessage } from "./feed.js";
import { interleave, type FeedMarker, type FeedMarkers } from "./feed-markers.js";
import { attachFeedView, formatWhen, type FeedView } from "./feed-view.js";
import { fakeConversation, history } from "./fake-daemon.test-util.js";

const NOW = Date.UTC(2026, 11, 18, 12, 30);
const msg = (key: string, at: number): FeedMessage => ({ key, role: "user", text: key, at, forgotten: false, live: false });
const mark = (key: string, at: number): FeedMarker => ({ key, at, text: key });
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const shape = (items: ReturnType<typeof interleave>): string[] => items.map((i) => ("marker" in i ? `[${i.marker.key}]` : i.message.key));

test("interleave: before the first message at or after it; after the latest; in time order", () => {
  const msgs = [msg("a", 100), msg("b", 200), msg("c", 300)];
  expect(shape(interleave(msgs, [mark("late", 400), mark("tie", 200), mark("mid", 150)], false))).toEqual(["a", "[mid]", "[tie]", "b", "c", "[late]"]);
});

test("interleave: a marker older than the loaded span shows only once the start is loaded; none without messages", () => {
  const msgs = [msg("a", 100), msg("b", 200)];
  expect(shape(interleave(msgs, [mark("old", 50)], false))).toEqual(["a", "b"]);
  expect(shape(interleave(msgs, [mark("old", 50)], true))).toEqual(["[old]", "a", "b"]);
  expect(interleave([], [mark("x", 1)], true)).toEqual([]);
});

test("interleave: news of a task stands after the turn that started it and never between a question and its reply", () => {
  const reply = (key: string, at: number): FeedMessage => ({ ...msg(key, at), role: "engine" });
  const news = (at: number, startedAt: number): FeedMarker => ({ ...mark("news", at), startedAt });
  const stored = [msg("start it", 100), reply("started", 100), msg("weather?", 200), reply("sunny", 220)];
  expect(shape(interleave(stored, [news(95, 90)], true))).toEqual(["start it", "started", "[news]", "weather?", "sunny"]);
  expect(shape(interleave(stored, [news(210, 90)], true))).toEqual(["start it", "started", "weather?", "sunny", "[news]"]);
  expect(shape(interleave(stored, [news(150, 90)], true))).toEqual(["start it", "started", "[news]", "weather?", "sunny"]);
  expect(shape(interleave(stored, [news(300, 90)], true)).at(-1)).toBe("[news]");
});

test("interleave: two pieces of news that share a place keep the order they came in", () => {
  const reply = (key: string, at: number): FeedMessage => ({ ...msg(key, at), role: "engine" });
  const news = (key: string, at: number): FeedMarker => ({ ...mark(key, at), startedAt: 90 });
  const stored = [msg("start both", 100), reply("started", 100), msg("weather?", 200), reply("sunny", 220)];
  expect(shape(interleave(stored, [news("second", 97), news("first", 95)], true)).slice(0, 4)).toEqual(["start both", "started", "[first]", "[second]"]);
  expect(shape(interleave(stored, [news("second", 215), news("first", 210)], true)).slice(-3)).toEqual(["sunny", "[first]", "[second]"]);
});

let scroller: HTMLElement | undefined;
let view: FeedView | undefined;
afterEach(() => { view?.dispose(); scroller?.remove(); view = undefined; scroller = undefined; });

function source(initial: FeedMarker[]): FeedMarkers & { set(m: FeedMarker[]): void } {
  let list = initial;
  let changed = true;
  return {
    list: () => list,
    refresh: () => { const c = changed; changed = false; return Promise.resolve(c); },
    set(m) { list = m; changed = true; },
  };
}

const rows = (): string[] => [...scroller!.children].map((e) => (e.classList.contains("feed-marker") ? `[${e.textContent}]` : (e.querySelector(".turn")?.textContent ?? e.className)));

test("the view draws a marker row with its time at its place, and redraws when the markers change", async () => {
  const conv = fakeConversation(history(10, NOW), 4);
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const at = NOW - 90_000;
  const markers = source([mark("Morning check-in · started", at), mark("too old", NOW - 9 * 60_000)]);
  scroller = document.createElement("div");
  document.body.appendChild(scroller);
  view = attachFeedView({ scroller, feed, markers, now: () => NOW, locale: "en-GB" });
  await view.refresh();
  const label = `[Morning check-in · started ${formatWhen(at, NOW, "en-GB")}]`;
  expect(rows()).toEqual(["message 6", "message 7", label, "message 8", "message 9"]);
  expect(label).toMatch(/started \d{1,2}:\d{2}\]$/);
  const row = scroller.querySelector<HTMLElement>(".feed-marker")!;
  expect(row.getAttribute("role")).toBe("note");
  expect(row.querySelector(".turn")).toBeNull();

  markers.set([...markers.list(), mark("Close the day · started", NOW + 1)]);
  await view.refresh();
  expect(rows().at(-1)).toBe(`[Close the day · started ${formatWhen(NOW + 1, NOW, "en-GB")}]`);
});

test("a marker on another day carries the date, as message times do", async () => {
  const conv = fakeConversation(history(2, NOW));
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const yesterday = NOW - 86_400_000;
  conv.all.unshift({ id: "y", role: "user", content: "from yesterday", created_at: yesterday - 1 });
  scroller = document.createElement("div");
  document.body.appendChild(scroller);
  view = attachFeedView({ scroller, feed, markers: source([mark("Morning check-in · started", yesterday)]), now: () => NOW, locale: "en-GB" });
  await view.refresh();
  const label = `[Morning check-in · started ${formatWhen(yesterday, NOW, "en-GB")}]`;
  expect(rows()).toEqual(["feed-older feed-start", "from yesterday", label, "message 0", "message 1"]);
  expect(label).toContain("17 Dec");
});

test("a slow markers read never holds up the messages; the label comes when it arrives; a failed read breaks nothing", async () => {
  const conv = fakeConversation(history(4, NOW), 30);
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  let list: FeedMarker[] = [];
  let answer: (changed: boolean) => void = () => {};
  let fail = false;
  const markers: FeedMarkers = {
    list: () => list,
    refresh: () => (fail ? Promise.reject(new Error("down")) : new Promise<boolean>((r) => { answer = r; })),
  };
  scroller = document.createElement("div");
  document.body.appendChild(scroller);
  view = attachFeedView({ scroller, feed, markers, now: () => NOW, locale: "en-GB" });
  const first = view.refresh();
  await settle();
  expect(rows()).toEqual(["feed-older feed-start", "message 0", "message 1", "message 2", "message 3"]);
  expect((await first).kind).toBe("ok");
  list = [mark("Morning check-in · started", NOW + 1)];
  answer(true);
  await settle();
  expect(rows().at(-1)).toBe(`[Morning check-in · started ${formatWhen(NOW + 1, NOW, "en-GB")}]`);
  fail = true;
  conv.all.push({ id: "new", role: "user", content: "a new message", created_at: NOW + 2 });
  expect((await view.refresh()).kind).toBe("ok");
  expect(rows().at(-1)).toBe("a new message");
});

test("a longer line of a task keeps the end of the conversation in view", async () => {
  scroller = document.createElement("div");
  document.body.appendChild(scroller);
  const row = (line: string): FeedMarker => ({ key: "task-1", at: NOW, text: "Notes", startedAt: 1, task: { status: "working", line, open: () => {} } });
  const marks = source([row("Working")]);
  Object.defineProperty(scroller, "clientHeight", { value: 100 });
  Object.defineProperty(scroller, "scrollHeight", { get: () => (scroller!.textContent.includes("Reading reviews") ? 400 : 300) });
  view = attachFeedView({ scroller, feed: createConversationFeed({ loadPage: fakeConversation(history(2)).loadPage }), markers: marks, now: () => NOW });
  await view.refresh();
  await settle();
  scroller.scrollTop = 200;
  marks.set([row("Reading reviews")]);
  view.refreshMarkers();
  await settle();
  expect(scroller.scrollTop).toBe(400);
});

test("a task's row changes its words in place, so selected text in the conversation survives", async () => {
  scroller = document.createElement("div");
  document.body.appendChild(scroller);
  const row = (line: string, status: "working" | "done" = "working"): FeedMarker => ({ key: "task-1", at: NOW, text: "Notes", startedAt: 1, task: { status, line, open: () => {} } });
  const marks = source([row("Working")]);
  view = attachFeedView({ scroller, feed: createConversationFeed({ loadPage: fakeConversation(history(2)).loadPage }), markers: marks, now: () => NOW });
  await view.refresh();
  await settle();
  const before = scroller.querySelector(".feed-task");
  marks.set([row("Reading reviews")]);
  view.refreshMarkers();
  await settle();
  expect(scroller.querySelector(".feed-task")).toBe(before);
  expect(before?.querySelector(".feed-task-line")?.textContent).toBe("Reading reviews");
  expect(view.markersInView()).toEqual([]);
  marks.set([row("Ready", "done")]);
  view.refreshMarkers();
  await settle();
  expect(scroller.querySelector<HTMLElement>(".feed-task")?.dataset["status"]).toBe("done");
  expect(scroller.querySelectorAll(".feed-news")).toHaveLength(1);
  expect(scroller.querySelector(".feed-task button")?.getAttribute("aria-label")).toBe("Open task: Notes");
  expect(scroller.querySelectorAll(".feed-task .feed-time")).toHaveLength(1);
  const ended = row("Not allowed", "done");
  marks.set([{ ...ended, task: { ...ended.task!, look: "denied" } }]);
  view.refreshMarkers();
  await settle();
  expect(scroller.querySelector<HTMLElement>(".feed-task")?.dataset["status"]).toBe("denied");
});

test("a redraw keeps the focus on Open task, not on Open file beside it", async () => {
  const feed = createConversationFeed({ loadPage: fakeConversation(history(2, NOW)).loadPage });
  scroller = document.createElement("div");
  document.body.appendChild(scroller);
  const row: FeedMarker = { ...mark("Compare apps", NOW), startedAt: NOW, task: { status: "done", line: "Ready", open: () => {}, file: { name: "notes.md", opens: true, open: () => Promise.resolve(true) } } };
  view = attachFeedView({ scroller, feed, markers: source([row]), now: () => NOW, locale: "en-GB" });
  await view.refresh();
  scroller.querySelector<HTMLElement>(".feed-task-open")!.focus();
  view.render("keep");
  expect(scroller.querySelector(".feed-task-file")).not.toBeNull();
  expect(document.activeElement?.textContent).toBe("Open task");
});

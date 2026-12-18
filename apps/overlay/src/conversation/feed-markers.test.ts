/**
 * Label rows among the messages: each sits before the first message at or after its time, after
 * the latest when newer than all, and only inside the loaded span (older ones once the start of
 * the conversation is loaded). The feed view draws them as quiet rows with the time and redraws
 * when they change. happy-dom via test-setup/dom-preload.
 */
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
  // Ten messages a minute apart ending at NOW; only the newest page of 4 is loaded.
  const conv = fakeConversation(history(10, NOW), 4);
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const at = NOW - 90_000; // between "message 7" and "message 8"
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

  // A new start (no new message): the view redraws; it sits after the latest message.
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
  // The markers read is still pending: the messages are drawn already.
  const first = view.refresh();
  await settle();
  expect(rows()).toEqual(["feed-older feed-start", "message 0", "message 1", "message 2", "message 3"]);
  expect((await first).kind).toBe("ok");
  // It arrives, changed: the label is drawn.
  list = [mark("Morning check-in · started", NOW + 1)];
  answer(true);
  await settle();
  expect(rows().at(-1)).toBe(`[Morning check-in · started ${formatWhen(NOW + 1, NOW, "en-GB")}]`);
  // A failed markers read: the feed still loads and draws a new message.
  fail = true;
  conv.all.push({ id: "new", role: "user", content: "a new message", created_at: NOW + 2 });
  expect((await view.refresh()).kind).toBe("ok");
  expect(rows().at(-1)).toBe("a new message");
});

/**
 * The conversation feed: pages from the daemon in chronological order, older pages on demand,
 * de-duplicated by id, live turns that give way to their stored copies.
 */
import { describe, expect, test } from "bun:test";
import { createConversationFeed, LIVE_MATCH_MS } from "./feed.js";
import { fakeConversation, history } from "./fake-daemon.test-util.js";

const texts = (f: { messages(): readonly { text: string }[] }): string[] => f.messages().map((m) => m.text);

describe("paging and order", () => {
  test("the latest page is shown oldest first; older pages come before it, then the end", async () => {
    const conv = fakeConversation(history(70));
    const feed = createConversationFeed({ loadPage: conv.loadPage });
    expect(feed.loaded()).toBe(false);
    expect(await feed.loadLatest()).toEqual({ kind: "ok", changed: true });
    expect(texts(feed)).toEqual(Array.from({ length: 30 }, (_, i) => `message ${40 + i}`));
    expect(feed.messages().map((m) => m.role).slice(0, 2)).toEqual(["user", "engine"]);
    expect(feed.hasOlder()).toBe(true);
    await feed.loadOlder();
    expect(feed.messages()).toHaveLength(60);
    expect(texts(feed)[0]).toBe("message 10");
    await feed.loadOlder();
    expect(texts(feed)).toEqual(Array.from({ length: 70 }, (_, i) => `message ${i}`));
    expect(feed.hasOlder()).toBe(false);
    // At the end: nothing more is asked for.
    const asked = conv.asked.length;
    expect(await feed.loadOlder()).toEqual({ kind: "ok", changed: false });
    expect(conv.asked).toHaveLength(asked);
  });

  test("loadOlder is one request at a time", async () => {
    const conv = fakeConversation(history(70));
    const feed = createConversationFeed({ loadPage: conv.loadPage });
    await feed.loadLatest();
    conv.hold();
    const a = feed.loadOlder();
    const b = feed.loadOlder();
    conv.release();
    await Promise.all([a, b]);
    expect(conv.asked).toEqual([undefined, "c40"]);
    expect(feed.messages()).toHaveLength(60);
  });

  test("a newer latest page joins what is loaded without repeating a message (de-dup by id)", async () => {
    const conv = fakeConversation(history(40));
    const feed = createConversationFeed({ loadPage: conv.loadPage });
    await feed.loadLatest();
    await feed.loadOlder();
    expect(feed.messages()).toHaveLength(40);
    conv.all.push({ id: "n1", role: "user", content: "new one", created_at: Date.UTC(2026, 11, 18, 12, 5) });
    expect(await feed.loadLatest()).toEqual({ kind: "ok", changed: true });
    expect(feed.messages()).toHaveLength(41);
    expect(new Set(feed.messages().map((m) => m.key)).size).toBe(41);
    expect(texts(feed).at(-1)).toBe("new one");
    // The same page again: nothing changed.
    expect(await feed.loadLatest()).toEqual({ kind: "ok", changed: false });
  });

  test("a message forgotten since it was loaded shows as forgotten, its text gone", async () => {
    const conv = fakeConversation(history(4));
    const feed = createConversationFeed({ loadPage: conv.loadPage });
    await feed.loadLatest();
    conv.all[1] = { ...conv.all[1]!, content: "[forgotten]" };
    expect(await feed.loadLatest()).toEqual({ kind: "ok", changed: true });
    expect(feed.messages()[1]).toMatchObject({ forgotten: true, text: "" });
  });

  test("a gap between the newest page and what is loaded: the newest page replaces it", async () => {
    const conv = fakeConversation(history(10));
    const feed = createConversationFeed({ loadPage: conv.loadPage });
    await feed.loadLatest();
    conv.all.push(...history(40, Date.UTC(2026, 11, 19), "x"));
    await feed.loadLatest();
    expect(texts(feed)[0]).toBe("x 10");
    expect(feed.messages()).toHaveLength(30);
    await feed.loadOlder();
    expect(texts(feed)[0]).toBe("message 0");
    expect(feed.messages()).toHaveLength(50);
  });

  test("calls while a latest load is out coalesce into one more load", async () => {
    const conv = fakeConversation(history(3));
    const feed = createConversationFeed({ loadPage: conv.loadPage });
    conv.hold();
    const a = feed.loadLatest();
    const b = feed.loadLatest();
    const c = feed.loadLatest();
    conv.release();
    await Promise.resolve();
    conv.release();
    await Promise.all([a, b, c]);
    expect(conv.asked).toEqual([undefined, undefined]);
  });

  test("the daemon down: the result says so and nothing is lost", async () => {
    const conv = fakeConversation(history(3));
    const feed = createConversationFeed({ loadPage: conv.loadPage });
    await feed.loadLatest();
    conv.down = true;
    expect(await feed.loadLatest()).toEqual({ kind: "unreachable" });
    expect(feed.messages()).toHaveLength(3);
  });

  test("at most maxMessages rows: the oldest go at a page boundary and can be loaded again", async () => {
    const conv = fakeConversation(history(100), 10);
    const feed = createConversationFeed({ loadPage: conv.loadPage, maxMessages: 25 });
    await feed.loadLatest();
    await feed.loadOlder();
    await feed.loadOlder();
    expect(feed.messages()).toHaveLength(30); // loading older is what the user asked for
    conv.all.push(...history(5, Date.UTC(2026, 11, 18, 12, 30), "y"));
    await feed.loadLatest();
    expect(feed.messages().length).toBeLessThanOrEqual(25);
    const oldest = texts(feed)[0];
    expect(feed.hasOlder()).toBe(true);
    await feed.loadOlder();
    // The page right before the kept rows comes back, with no gap and no repeat.
    const all = texts(feed);
    expect(all.indexOf(oldest!)).toBe(10);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("live turns", () => {
  test("a finished turn is shown once: the live rows give way to the stored copies", async () => {
    let now = Date.UTC(2026, 11, 18, 13, 0);
    const conv = fakeConversation(history(4));
    const feed = createConversationFeed({ loadPage: conv.loadPage, now: () => now });
    await feed.loadLatest();
    feed.appendLive("user", "  what time is it  ");
    now += 2_000;
    // The daemon stores the turn just before it sends the answer.
    conv.all.push({ id: "u1", role: "user", content: "what time is it", created_at: now - 5 });
    conv.all.push({ id: "a1", role: "assistant", content: "Ten past one.", created_at: now - 5 });
    feed.appendLive("engine", "Ten past one.");
    expect(texts(feed).slice(-2)).toEqual(["what time is it", "Ten past one."]);
    expect(feed.messages().at(-1)?.live).toBe(true);
    await feed.loadLatest();
    expect(texts(feed).slice(-3)).toEqual(["message 3", "what time is it", "Ten past one."]);
    expect(feed.messages().filter((m) => m.live)).toEqual([]);
    expect(feed.messages().map((m) => m.key).slice(-2)).toEqual(["u1", "a1"]);
  });

  test("a turn the daemon never stored (it failed) keeps its live row", async () => {
    const now = Date.UTC(2026, 11, 18, 13, 0);
    const conv = fakeConversation(history(2));
    const feed = createConversationFeed({ loadPage: conv.loadPage, now: () => now });
    await feed.loadLatest();
    feed.appendLive("user", "hello?");
    await feed.loadLatest();
    expect(texts(feed)).toEqual(["message 0", "message 1", "hello?"]);
  });

  test("an older stored message with the same text does not take a new live row's place", async () => {
    const now = Date.UTC(2026, 11, 18, 13, 0);
    const conv = fakeConversation([{ id: "old", role: "user", content: "ok", created_at: now - LIVE_MATCH_MS - 1 }]);
    const feed = createConversationFeed({ loadPage: conv.loadPage, now: () => now });
    await feed.loadLatest();
    feed.appendLive("user", "ok");
    await feed.loadLatest();
    expect(texts(feed)).toEqual(["ok", "ok"]);
    expect(feed.messages()[1]?.live).toBe(true);
  });

  test("clear() empties the feed and drops a load still out", async () => {
    const conv = fakeConversation(history(3));
    const feed = createConversationFeed({ loadPage: conv.loadPage });
    conv.hold();
    const p = feed.loadLatest();
    feed.appendLive("user", "x");
    feed.clear();
    conv.release();
    await p;
    expect(feed.messages()).toEqual([]);
    expect(feed.loaded()).toBe(false);
  });
});

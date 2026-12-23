import { describe, expect, test } from "bun:test";
import { createConversationFeed } from "./feed.js";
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
    expect(conv.asked).toStrictEqual([undefined, "c40"]);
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
    const loaded = { kind: "ok", changed: true } as const;
    expect(await Promise.all([a, b, c])).toEqual([loaded, loaded, loaded]);
    expect(conv.asked).toHaveLength(2);
    expect(conv.asked).toStrictEqual([undefined, undefined]);
  });

  test("a message stored while a latest load is out is there after the one more load", async () => {
    const conv = fakeConversation(history(3));
    const feed = createConversationFeed({ loadPage: conv.loadPage });
    await feed.loadLatest();
    conv.hold();
    const first = feed.loadLatest();
    const again = feed.loadLatest();
    conv.release();
    conv.all.push({ id: "n1", role: "user", content: "stored meanwhile", created_at: Date.UTC(2026, 11, 18, 12, 5) });
    expect(await Promise.all([first, again])).toEqual([{ kind: "ok", changed: true }, { kind: "ok", changed: true }]);
    expect(texts(feed)).toEqual(["message 0", "message 1", "message 2", "stored meanwhile"]);
    expect(conv.asked).toHaveLength(3);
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
    expect(feed.messages()).toHaveLength(30);
    conv.all.push(...history(5, Date.UTC(2026, 11, 18, 12, 30), "y"));
    await feed.loadLatest();
    expect(feed.messages()).toHaveLength(35);
    expect(feed.trim()).toBe(true);
    expect(feed.messages().length).toBeLessThanOrEqual(25);
    const oldest = texts(feed)[0];
    expect(feed.hasOlder()).toBe(true);
    await feed.loadOlder();
    const all = texts(feed);
    expect(all.indexOf(oldest!)).toBe(10);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual(conv.all.slice(-all.length).map((m) => m.content));
  });
});

describe("the daemon's order at page boundaries", () => {
  function sameMsTurns(n: number): { id: string; role: string; content: string; created_at: number }[] {
    return Array.from({ length: n * 2 }, (_, i) => ({
      id: `t${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `${i % 2 === 0 ? "question" : "answer"} ${Math.floor(i / 2)}`,
      created_at: Date.UTC(2026, 11, 18, 12, 0) + Math.floor(i / 2) * 1000,
    }));
  }

  test("a same-millisecond question and answer split across two pages: question, then answer", async () => {
    const conv = fakeConversation(sameMsTurns(3), 3);
    const feed = createConversationFeed({ loadPage: conv.loadPage });
    await feed.loadLatest();
    expect(texts(feed)).toEqual(["answer 1", "question 2", "answer 2"]);
    await feed.loadOlder();
    expect(texts(feed)).toEqual(["question 0", "answer 0", "question 1", "answer 1", "question 2", "answer 2"]);
  });

  test("a walk over many pages where every message has the same time equals the daemon's order", async () => {
    const at = Date.UTC(2026, 11, 18, 12, 0);
    const all = Array.from({ length: 50 }, (_, i) => ({ id: `s${i}`, role: i % 3 === 0 ? "user" : "assistant", content: `same ${i}`, created_at: at }));
    const conv = fakeConversation(all, 7);
    const feed = createConversationFeed({ loadPage: conv.loadPage });
    await feed.loadLatest();
    while (feed.hasOlder()) await feed.loadOlder();
    expect(feed.messages().map((m) => m.key)).toEqual(all.map((m) => m.id));
    conv.all.push({ id: "s50", role: "user", content: "same 50", created_at: at }, { id: "s51", role: "assistant", content: "same 51", created_at: at });
    await feed.loadLatest();
    expect(feed.messages().map((m) => m.key)).toEqual([...all.map((m) => m.id), "s50", "s51"]);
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
    const conv = fakeConversation([{ id: "old", role: "user", content: "ok", created_at: now - 1 }]);
    const feed = createConversationFeed({ loadPage: conv.loadPage, now: () => now });
    await feed.loadLatest();
    feed.appendLive("user", "ok");
    await feed.loadLatest();
    expect(texts(feed)).toEqual(["ok", "ok"]);
    expect(feed.messages()[1]?.live).toBe(true);
  });

  test("'ok' twice quickly, the palette re-read while turn 2 thinks: both prompts stay", async () => {
    let now = Date.UTC(2026, 11, 18, 13, 0);
    const conv = fakeConversation(history(2));
    const feed = createConversationFeed({ loadPage: conv.loadPage, now: () => now });
    await feed.loadLatest();
    feed.appendLive("user", "ok");
    conv.all.push({ id: "u1", role: "user", content: "ok", created_at: now + 1 }, { id: "a1", role: "assistant", content: "Fine.", created_at: now + 1 });
    now += 1_000;
    feed.appendLive("engine", "Fine.");
    await feed.loadLatest();
    expect(texts(feed).slice(-2)).toEqual(["ok", "Fine."]);
    now += 1_000;
    feed.appendLive("user", "ok");
    await feed.loadLatest();
    expect(texts(feed).slice(-3)).toEqual(["ok", "Fine.", "ok"]);
    expect(feed.messages().at(-1)?.live).toBe(true);
    await feed.loadLatest();
    expect(texts(feed).slice(-3)).toEqual(["ok", "Fine.", "ok"]);
    conv.all.push({ id: "u2", role: "user", content: "ok", created_at: now + 1 }, { id: "a2", role: "assistant", content: "Fine again.", created_at: now + 1 });
    feed.appendLive("engine", "Fine again.");
    await feed.loadLatest();
    expect(texts(feed).slice(-4)).toEqual(["ok", "Fine.", "ok", "Fine again."]);
    expect(feed.messages().filter((m) => m.live)).toEqual([]);
  });

  test("a reply stored long before it is shown is not shown twice", async () => {
    let now = Date.UTC(2026, 11, 18, 13, 0);
    const conv = fakeConversation(history(2));
    const feed = createConversationFeed({ loadPage: conv.loadPage, now: () => now });
    await feed.loadLatest();
    feed.appendLive("user", "slow one");
    conv.all.push({ id: "u", role: "user", content: "slow one", created_at: now + 5 }, { id: "a", role: "assistant", content: "Done.", created_at: now + 5 });
    now += 10 * 60_000;
    feed.appendLive("engine", "Done.");
    await feed.loadLatest();
    expect(texts(feed)).toEqual(["message 0", "message 1", "slow one", "Done."]);
    expect(feed.messages().filter((m) => m.live)).toEqual([]);
  });

  test("a message from an older page never takes a live row's place", async () => {
    const now = Date.UTC(2026, 11, 18, 13, 0);
    const all = history(40);
    all[2] = { ...all[2]!, content: "ok" };
    const conv = fakeConversation(all);
    const feed = createConversationFeed({ loadPage: conv.loadPage, now: () => now });
    await feed.loadLatest();
    feed.appendLive("user", "ok");
    await feed.loadOlder();
    expect(feed.messages().at(-1)).toMatchObject({ text: "ok", live: true });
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

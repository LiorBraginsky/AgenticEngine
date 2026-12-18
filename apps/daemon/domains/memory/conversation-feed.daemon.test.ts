/**
 * GET /memory/conversation on the real daemon: every thread as one feed, newest first, paged by an
 * opaque cursor; the same gates as the other memory reads; the same visibility as the per-thread
 * view; the reply checked with the contract schema and fetched through the daemon client.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReply, ConversationReply, type HatchView } from "@agentic/contracts";
import { createDaemonClient } from "@agentic/daemon-client";
import { TokenStore } from "@agentic/kernel";
import { decodeCursor, encodeCursor } from "./conversation-feed.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { REDACTION_MARKER } from "./schema.js";
import { MemoryStore } from "./store.js";
import { WriteGate } from "./write-gate.js";
import { seedForgottenHusk } from "./forgotten-husk.fixture.js";

let dataDir: string;
let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let token: string;
let base: string;
/** Every seeded message id, in the order the feed must give them (newest first). */
let expectedOrder: string[];
let threadA: string;
let threadB: string;
let threadC: string;
let forgottenMessageId: string;
const prevEnv = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, LLM_PROVIDER: process.env.LLM_PROVIDER, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER };
let errorSpy: ReturnType<typeof spyOn> | undefined;

/** Sets created_at of the given messages (appendMessages stamps Date.now()). */
function stamp(store: MemoryStore, ids: string[], createdAt: number): void {
  for (const id of ids) store.rawDb().query("UPDATE messages SET created_at = ? WHERE id = ?").run(createdAt, id);
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "memory-conversation-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = "none";
  const seed = new MemoryStore({ dataDir });
  threadA = seed.createThread("a");
  threadB = seed.createThread("b");
  threadC = seed.createThread("c");
  // Insertion order sets rowid: a1 a2 | b1 | a3 | b2 | b3 b4 | c1 | a4 a5
  const [a1, a2] = seed.appendMessages(threadA, [{ role: "user", content: "a1" }, { role: "assistant", content: "a2" }], "s1");
  const [b1] = seed.appendMessages(threadB, [{ role: "user", content: "b1" }], "s2");
  const [a3] = seed.appendMessages(threadA, [{ role: "user", content: "a3 to forget" }], "s1");
  const [b2] = seed.appendMessages(threadB, [{ role: "assistant", content: "b2 quarantined" }], "s2");
  const [b3, b4] = seed.appendMessages(threadB, [{ role: "user", content: "b3" }, { role: "assistant", content: "b4" }], "s2");
  const [c1] = seed.appendMessages(threadC, [{ role: "user", content: "c1 secret of a forgotten thread" }], "s3");
  const [a4, a5] = seed.appendMessages(threadA, [{ role: "user", content: "a4" }, { role: "assistant", content: "a5" }], "s1");
  stamp(seed, [a1!, a2!], 1000); // one batch: equal created_at
  stamp(seed, [b1!], 2000);
  stamp(seed, [a3!, b2!], 3000); // equal created_at across two threads
  stamp(seed, [b3!, b4!, c1!], 4000);
  stamp(seed, [a4!, a5!], 5000);
  expectedOrder = [a5!, a4!, c1!, b4!, b3!, b2!, a3!, b1!, a2!, a1!];
  forgottenMessageId = a3!;
  const gate = new WriteGate(seed, new RuleBasedScanner());
  gate.forget(a3!, { actor: "user", authored_by: "human" }, "test");
  seed.recordQuarantine({ target_id: b2!, rule: "test-rule" });
  seedForgottenHusk(seed, threadC); // a forgotten thread an earlier version left on disk
  seed.close();
  // Refusals are logged; keep them out of the test output.
  errorSpy = spyOn(console, "error").mockImplementation(() => undefined);
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0);
  base = `http://127.0.0.1:${server.port}`;
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await server.stop(true);
  errorSpy?.mockRestore();
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

async function get(query: string, headers: Record<string, string> = { authorization: `Bearer ${token}` }): Promise<Response> {
  return fetch(`${base}/memory/conversation${query}`, { headers });
}

async function page(query: string): Promise<ConversationReply> {
  const res = await get(query);
  expect(res.status).toBe(200);
  return ConversationReply.parse(await res.json());
}

describe("order and paging", () => {
  test("messages of all threads interleave by time, newest first", async () => {
    const reply = await page("");
    expect(reply.messages.map((m) => m.id)).toEqual(expectedOrder);
    expect(reply.next_before).toBeNull();
    expect(reply.messages.map((m) => m.created_at)).toEqual([5000, 5000, 4000, 4000, 4000, 3000, 3000, 2000, 1000, 1000]);
  });

  for (const limit of [1, 2, 3, 4, 7]) {
    test(`paging by ${limit} walks the whole history with no gap and no repeat`, async () => {
      const seen: string[] = [];
      let before: string | null = null;
      for (let i = 0; i < 20; i++) {
        const reply: ConversationReply = await page(`?limit=${limit}${before === null ? "" : `&before=${before}`}`);
        expect(reply.messages.length).toBeLessThanOrEqual(limit);
        seen.push(...reply.messages.map((m) => m.id));
        before = reply.next_before;
        if (before === null) break;
      }
      expect(before).toBeNull();
      expect(seen).toEqual(expectedOrder);
    });
  }

  test("a page exactly as long as what is left says there is nothing older", async () => {
    const reply = await page("?limit=10");
    expect(reply.messages).toHaveLength(10);
    expect(reply.next_before).toBeNull();
  });

  test("the reply carries no thread id, session id or turn index", async () => {
    const reply = await (await get("")).json();
    for (const m of (reply as { messages: Record<string, unknown>[] }).messages) expect(Object.keys(m).sort()).toEqual(["content", "created_at", "id", "role"]);
    const text = JSON.stringify(reply);
    for (const id of [threadA, threadB, threadC]) expect(text).not.toContain(id);
    expect(text).not.toContain("s1");
  });
});

describe("visibility", () => {
  test("a forgotten message shows the marker, a forgotten thread's content does not leak", async () => {
    const reply = await page("");
    const text = JSON.stringify(reply);
    expect(text).not.toContain("a3 to forget");
    expect(text).not.toContain("secret");
    expect(reply.messages.find((m) => m.id === forgottenMessageId)?.content).toBe(REDACTION_MARKER);
    expect(reply.messages.find((m) => m.id === expectedOrder[2])?.content).toBe(REDACTION_MARKER);
  });

  test("every message shows exactly what GET /memory/thread/:id shows for it", async () => {
    const feed = new Map((await page("")).messages.map((m) => [m.id, { role: m.role, content: m.content }]));
    let compared = 0;
    for (const id of [threadA, threadB, threadC]) {
      const res = await fetch(`${base}/memory/thread/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${token}` } });
      const view = (await res.json()) as HatchView;
      for (const m of view.messages) {
        expect(feed.get(m.id)).toEqual({ role: m.role, content: m.content });
        compared++;
      }
    }
    expect(compared).toBe(feed.size);
    expect([...feed.values()].some((m) => m.content === "b2 quarantined")).toBe(true);
  });
});

describe("gates and input", () => {
  test("no token or a bad token is refused like the other memory reads", async () => {
    const cases: Record<string, string>[] = [{}, { authorization: "Bearer nope" }];
    for (const headers of cases) {
      const res = await get("", headers);
      const threads = await fetch(`${base}/memory/threads`, { headers });
      expect(res.status).toBe(401);
      expect(await res.text()).toBe(await threads.text());
    }
  });

  test("a foreign Origin is refused; an allowlisted one is answered", async () => {
    expect((await get("", { authorization: `Bearer ${token}`, origin: "http://evil.example" })).status).toBe(403);
    const ok = await get("", { authorization: `Bearer ${token}`, origin: "tauri://localhost" });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBe("tauri://localhost");
  });

  test("a foreign Host is refused before the token", async () => {
    const res = await get("", { authorization: `Bearer ${token}`, host: "evil.example" });
    expect(`${res.status} ${await res.text()}`).toBe("403 forbidden host");
  });

  test.each(["?limit=0", "?limit=101", "?limit=-1", "?limit=abc", "?limit=1.5", "?limit=", "?limit=0010"])("bad limit %p is 400 bad_limit", async (q) => {
    const res = await get(q);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "bad_limit" });
  });

  const forged = [
    "",
    "not a cursor",
    "%00",
    "x".repeat(65),
    Buffer.from("1000:abc").toString("base64url"),
    Buffer.from("-1:3").toString("base64url"),
    Buffer.from("1000:3:4").toString("base64url"),
    `${encodeCursor({ createdAt: 1000, rowid: 3 })}A`,
  ];
  test.each(forged)("bad cursor %p is 400 bad_cursor", async (c) => {
    const res = await get(`?before=${encodeURIComponent(c)}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "bad_cursor" });
  });

  test("a cursor round-trips and only its canonical spelling is accepted", () => {
    const c = encodeCursor({ createdAt: 1_700_000_000_000, rowid: 42 });
    expect(decodeCursor(c)).toEqual({ createdAt: 1_700_000_000_000, rowid: 42 });
    expect(decodeCursor(Buffer.from("01:2").toString("base64url"))).toBeUndefined();
  });
});

describe("contract and client", () => {
  test("the reply passes the client's ROUTE_IO check", async () => {
    const res = await get("?limit=3");
    expect(checkReply("memory.conversation", res.status, await res.json())).toMatchObject({ ok: true });
  });

  test("the daemon client pages the feed against the real daemon", async () => {
    const client = createDaemonClient({ fetchFn: (url, init) => fetch(url, init), token, baseUrl: base });
    const seen: string[] = [];
    let before: string | undefined;
    for (let i = 0; i < 10; i++) {
      const sent = await client.send("memory.conversation", { query: { limit: "4", ...(before ? { before } : {}) } }, { read: (r) => r.json() });
      if (sent.kind !== "response") throw new Error(`no response: ${sent.kind}`);
      const check = checkReply("memory.conversation", sent.status, sent.value);
      if (!check.ok) throw new Error(check.error);
      const reply = check.data as ConversationReply;
      seen.push(...reply.messages.map((m) => m.id));
      if (reply.next_before === null) break;
      before = reply.next_before;
    }
    expect(seen).toEqual(expectedOrder);
  });
});

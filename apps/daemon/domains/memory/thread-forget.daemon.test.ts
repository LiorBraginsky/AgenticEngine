/**
 * POST /memory/forget has no whole-thread target any more (one conversation: forget a message, a
 * day or a fact). A thread-shaped body is refused by the schema as 400 bad_body and erases nothing.
 * Real store/hatch/tokenStore, no mocked internals.
 */
import { test, expect } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { handleMemoryHttp, type MemoryHttpDeps } from "./http-routes.js";
import { MemoryStore } from "./store.js";
import { WriteGate } from "./write-gate.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { Hatch } from "./hatch.js";
import { TokenStore } from "@agentic/kernel";

async function withSeededThread(run: (h: { deps: MemoryHttpDeps; token: string; threadId: string; store: MemoryStore }) => Promise<void>): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "thread-forget-http-"));
  const store = new MemoryStore({ dataDir });
  try {
    const gate = new WriteGate(store, new RuleBasedScanner());
    const hatch = new Hatch(store, gate);
    const tokenStore = new TokenStore(dataDir);
    const threadId = store.createThread("seeded thread");
    store.appendMessages(threadId, [{ role: "user", content: "seeded content" }], "seed-session");
    await run({ deps: { hatch, store, tokenStore }, token: tokenStore.token(), threadId, store });
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

function forgetReq(token: string | undefined, body: unknown): Request {
  return new Request("http://127.0.0.1:7777/memory/forget", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
}

async function expectBadBody(res: Response): Promise<void> {
  expect(res.status).toBe(400);
  expect((await res.json() as { error: string }).error).toBe("bad_body");
}

test("POST /memory/forget target_type:thread on a real thread → 400 bad_body; the thread keeps its words", async () => {
  await withSeededThread(async ({ deps, token, threadId, store }) => {
    const req = forgetReq(token, { target_type: "thread", thread_id: threadId });
    await expectBadBody(await handleMemoryHttp(req, new URL(req.url), deps));
    expect(store.readThreadMeta(threadId)?.status).toBe("active");
    expect(store.readThreadArchive(threadId).map((m) => m.content)).toEqual(["seeded content"]);
  });
});

test("POST /memory/forget target_type:thread with a non-UUID or missing thread_id → 400 bad_body", async () => {
  await withSeededThread(async ({ deps, token }) => {
    for (const body of [{ target_type: "thread", thread_id: "not-a-uuid" }, { target_type: "thread" }]) {
      const req = forgetReq(token, body);
      await expectBadBody(await handleMemoryHttp(req, new URL(req.url), deps));
    }
  });
});

test("POST /memory/forget target_type:message with a thread_id instead of a message_id → 400 bad_body", async () => {
  await withSeededThread(async ({ deps, token, threadId }) => {
    const req = forgetReq(token, { target_type: "message", thread_id: threadId });
    await expectBadBody(await handleMemoryHttp(req, new URL(req.url), deps));
  });
});

test("POST /memory/forget target_type:garbage → 400 bad_body", async () => {
  await withSeededThread(async ({ deps, token }) => {
    const req = forgetReq(token, { target_type: "garbage" });
    await expectBadBody(await handleMemoryHttp(req, new URL(req.url), deps));
  });
});

test("POST /memory/forget with no token → 401, whatever the body", async () => {
  await withSeededThread(async ({ deps, threadId }) => {
    const req = forgetReq(undefined, { target_type: "thread", thread_id: threadId });
    expect((await handleMemoryHttp(req, new URL(req.url), deps)).status).toBe(401);
  });
});

/**
 * Producer → consumer for the memory routes: the REAL daemon over a real MemoryStore (seeded
 * before boot on the same data dir) answers every memory route the overlay calls, and each
 * success reply passes the client's check declared in @agentic/contracts ROUTE_IO.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReply, type HatchView, type HttpRouteId, type ThreadsReply } from "@agentic/contracts";
import { TokenStore } from "@agentic/kernel";
import { MemoryStore } from "./store.js";

let dataDir: string;
let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let token: string;
let threadId: string;
let factId: string;
const prevEnv = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, LLM_PROVIDER: process.env.LLM_PROVIDER, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER };

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "memory-route-io-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = "none";
  const seed = new MemoryStore({ dataDir });
  threadId = seed.createThread("route io");
  seed.appendMessages(threadId, [{ role: "user", content: "seeded message" }], "seed-session");
  factId = seed.insertFact(
    { fact: "likes tea", canonical: "likes tea", provenance: `thread:${threadId}`, scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: [] },
    "seed",
  );
  seed.close();
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0);
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await server.stop(true);
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

async function call(id: HttpRouteId, path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const check = checkReply(id, res.status, res.status === 204 ? undefined : await res.json());
  expect(check).toMatchObject({ ok: true });
  return check.ok ? check.data : undefined;
}

test("every memory route the overlay calls answers what ROUTE_IO declares", async () => {
  // These replies are unchecked today (a bare cast); the declared types carry the shape.
  const threads = (await call("memory.threads", "/memory/threads")) as ThreadsReply;
  expect(threads.threads.map((t) => t.thread_id)).toContain(threadId);
  const hatch = (await call("memory.thread", `/memory/thread/${encodeURIComponent(threadId)}`)) as HatchView;
  expect(hatch.distilledFacts.map((f) => f.id)).toContain(factId);
  expect(Array.isArray(hatch.messages) && Array.isArray(hatch.distillationEvents) && Array.isArray(hatch.memoryActionEvents)).toBe(true);

  await call("memory.edit", "/memory/edit", { target_type: "fact", fact_id: factId, replacement: "likes green tea", reason: "hatch-fact-edit" });
  await call("memory.forget", "/memory/forget", { target_type: "fact", fact_id: factId, reason: "hatch-forget" });
  const messageId = hatch.messages[0]!.id;
  expect(await call("memory.forget", "/memory/forget", { target_type: "message", message_id: messageId })).toEqual({ erased: 1 });
});

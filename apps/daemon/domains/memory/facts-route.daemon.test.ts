/**
 * GET /memory/facts on the real daemon: the facts a thread view shows in `distilledFacts`, with the
 * same fields, cap and order; the same gates as the other memory reads; the reply checked with the
 * contract schema and fetched through the daemon client.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReply, FactsReply, MEMORY_FACTS_CAP, type HatchView } from "@agentic/contracts";
import { createDaemonClient } from "@agentic/daemon-client";
import { TokenStore } from "@agentic/kernel";
import { HATCH_VIEW_FACT_CAP } from "./hatch.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { MemoryStore, type InsertFactInput } from "./store.js";
import { WriteGate } from "./write-gate.js";

const prevEnv = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, LLM_PROVIDER: process.env.LLM_PROVIDER, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER };
let errorSpy: ReturnType<typeof spyOn> | undefined;

interface Daemon {
  dir: string;
  server: ReturnType<typeof import("../../src/index.js").startDaemon>;
  base: string;
  token: string;
}

/** Starts a daemon over a fresh data dir after `seed` has written to its store. */
async function startOn(seed: (store: MemoryStore) => void): Promise<Daemon> {
  const dir = mkdtempSync(join(tmpdir(), "memory-facts-"));
  process.env.AGENTIC_DATA_DIR = dir;
  const store = new MemoryStore({ dataDir: dir });
  seed(store);
  store.close();
  const { startDaemon } = await import("../../src/index.js");
  const server = startDaemon(0);
  return { dir, server, base: `http://127.0.0.1:${server.port}`, token: new TokenStore(dir).token() };
}

async function stopDaemon(d: Daemon | undefined): Promise<void> {
  if (!d) return;
  await d.server.stop(true);
  rmSync(d.dir, { recursive: true, force: true });
}

function fact(text: string, over: Partial<InsertFactInput> = {}): InsertFactInput {
  return { fact: text, canonical: text, provenance: "thread:x", scope: "global", expiry: null, confidence: 0.8, authored_by: "machine", topics: [], ...over };
}

let seeded: Daemon;
let empty: Daemon | undefined;
let threadId: string;
let editedId: string;
let forgottenId: string;
let expiredId: string;
/** Fact ids in the order both routes must give them (derived_at DESC). */
let expectedOrder: string[];

beforeAll(async () => {
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = "none";
  // Refusals are logged; keep them out of the test output.
  errorSpy = spyOn(console, "error").mockImplementation(() => undefined);
  seeded = await startOn((store) => {
    threadId = store.createThread("t");
    const other = store.createThread("o");
    const ctx = { actor: "user", authored_by: "human" } as const;
    const plain = store.insertFact(fact("likes tea"), "v-test");
    expiredId = store.insertFact(fact("in Lisbon this week", { expiry: 1 }), "v-test");
    const local = store.insertFact(fact("drafting a letter", { provenance: `thread:${other}`, confidence: 0.4 }), "v-test");
    // A legacy row: code can no longer write this scope, a disk may still hold it.
    store.rawDb().query("UPDATE distilled_facts SET scope = 'thread-local' WHERE id = ?").run(local);
    editedId = store.insertFact(fact("works at night"), "v-test");
    forgottenId = store.insertFact(fact("a fact to forget"), "v-test");
    const human = store.insertFact(fact("name is Sam", { authored_by: "human", confidence: 1 }), "v-test");
    const gate = new WriteGate(store, new RuleBasedScanner());
    expect(gate.editFact(editedId, "works early mornings", ctx, "test")).toBe(true);
    gate.forgetFactById(forgottenId, ctx, "test");
    // Distinct times after the writes (an edit restamps derived_at), so the order is known.
    expectedOrder = [human, editedId, local, expiredId, plain];
    expectedOrder.forEach((id, i) => store.rawDb().query("UPDATE distilled_facts SET derived_at = ? WHERE id = ?").run(10_000 - i * 100, id));
  });
});

afterAll(async () => {
  await stopDaemon(seeded);
  await stopDaemon(empty);
  errorSpy?.mockRestore();
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function get(d: Daemon, init: RequestInit = { headers: { authorization: `Bearer ${d.token}` } }): Promise<Response> {
  return fetch(`${d.base}/memory/facts`, init);
}

async function facts(d: Daemon): Promise<FactsReply> {
  const res = await get(d);
  expect(res.status).toBe(200);
  return FactsReply.parse(await res.json());
}

describe("what it returns", () => {
  test("exactly the facts, fields and order of distilledFacts in GET /memory/thread/:id", async () => {
    const res = await fetch(`${seeded.base}/memory/thread/${encodeURIComponent(threadId)}`, { headers: { authorization: `Bearer ${seeded.token}` } });
    const view = (await res.json()) as HatchView;
    const reply = (await (await get(seeded)).json()) as { facts: unknown[] };
    expect(Object.keys(reply)).toEqual(["facts"]);
    expect(reply.facts).toEqual(view.distilledFacts);
    expect(reply.facts.map((f) => (f as { id: string }).id)).toEqual(expectedOrder);
  });

  test("an expired fact is shown as the thread view shows it; an edited one with its new text; a forgotten one not at all", async () => {
    const reply = await facts(seeded);
    expect(reply.facts.find((f) => f.id === expiredId)?.expiry).toBe(1);
    const edited = reply.facts.find((f) => f.id === editedId);
    expect(edited?.fact).toBe("works early mornings");
    expect(edited?.authored_by).toBe("human");
    expect(reply.facts.some((f) => f.id === forgottenId)).toBe(false);
    const text = JSON.stringify(reply);
    expect(text).not.toContain("a fact to forget");
    expect(text).not.toContain("works at night");
  });

  test("each fact carries exactly the fields of the thread view", async () => {
    const reply = (await (await get(seeded)).json()) as { facts: Record<string, unknown>[] };
    for (const f of reply.facts) expect(Object.keys(f).sort()).toEqual(["authored_by", "confidence", "expiry", "fact", "id", "provenance", "scope"]);
  });

  test("the cap is the thread view's cap", () => {
    expect(HATCH_VIEW_FACT_CAP).toBe(MEMORY_FACTS_CAP);
  });

  test("an empty store answers { facts: [] }", async () => {
    empty = await startOn(() => undefined);
    const res = await get(empty);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ facts: [] });
  });
});

describe("gates", () => {
  test("no token or a bad token is refused like the other memory reads", async () => {
    for (const headers of [{}, { authorization: "Bearer nope" }] as Record<string, string>[]) {
      const res = await get(seeded, { headers });
      const threads = await fetch(`${seeded.base}/memory/threads`, { headers });
      expect(res.status).toBe(401);
      expect(await res.text()).toBe(await threads.text());
    }
  });

  test("a foreign Origin is refused; an allowlisted one is answered", async () => {
    const auth = `Bearer ${seeded.token}`;
    expect((await get(seeded, { headers: { authorization: auth, origin: "http://evil.example" } })).status).toBe(403);
    const ok = await get(seeded, { headers: { authorization: auth, origin: "tauri://localhost" } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBe("tauri://localhost");
  });

  test("a foreign Host is refused before the token", async () => {
    const res = await get(seeded, { headers: { authorization: `Bearer ${seeded.token}`, host: "evil.example" } });
    expect(`${res.status} ${await res.text()}`).toBe("403 forbidden host");
  });

  test.each(["POST", "PUT", "DELETE", "PATCH"])("%s is not served", async (method) => {
    const res = await get(seeded, { method, headers: { authorization: `Bearer ${seeded.token}`, "content-type": "application/json" }, body: "{}" });
    expect(res.status).not.toBe(200);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await res.text()).not.toContain("likes tea");
  });
});

describe("contract and client", () => {
  test("the reply passes the client's ROUTE_IO check", async () => {
    const res = await get(seeded);
    expect(checkReply("memory.facts", res.status, await res.json())).toMatchObject({ ok: true });
  });

  test("the daemon client reads the facts from the real daemon", async () => {
    const client = createDaemonClient({ fetchFn: (url, init) => fetch(url, init), token: seeded.token, baseUrl: seeded.base });
    const sent = await client.send("memory.facts", undefined, { read: (r) => r.json() });
    if (sent.kind !== "response") throw new Error(`no response: ${sent.kind}`);
    expect(sent.status).toBe(200);
    const check = checkReply("memory.facts", sent.status, sent.value);
    if (!check.ok) throw new Error(check.error);
    expect((check.data as FactsReply).facts.map((f) => f.id)).toEqual(expectedOrder);
  });
});

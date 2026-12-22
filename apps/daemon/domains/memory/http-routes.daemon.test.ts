import { test, expect, beforeAll, afterAll } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MemoryStore } from "./store.js";

let sharedDataDir: string;
let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let PORT: number;

let seededThreadId: string;

let seededMessageId: string;

let seededFactId: string;

beforeAll(async () => {
  sharedDataDir = mkdtempSync(join(tmpdir(), "mf05-t21a-"));
  process.env.AGENTIC_DATA_DIR = sharedDataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";

  const seedStore = new MemoryStore({ dataDir: sharedDataDir });
  seededThreadId = seedStore.createThread("test thread title");
  const seededIds = seedStore.appendMessages(seededThreadId, [{ role: "user", content: "seeded message" }], "seed-session");
  seededMessageId = seededIds[0]!;
  seededFactId = seedStore.insertFact({
    fact: "favourite colour blue", canonical: "favourite colour blue",
    provenance: `thread:${seededThreadId}`, scope: "cross-thread", expiry: null,
    confidence: 1, authored_by: "machine", topics: ["#preferences"],
  }, "seed");
  seedStore.close();

  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0);
  PORT = server.port!;
});

afterAll(() => server.stop(true));

test("read-gate: GET /memory/threads WITHOUT token → 401", async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/memory/threads`);
  expect(res.status).toBe(401);
});

test("read-gate: GET /memory/threads with BAD token → 401", async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/memory/threads`, {
    headers: { Authorization: "Bearer deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef" },
  });
  expect(res.status).toBe(401);
});

test("read-gate: GET /memory/threads with VALID Bearer → 200 + seeded thread", async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/memory/threads`, {
    headers: { Authorization: `Bearer ${readToken()}` },
  });
  expect(res.status).toBe(200);
  const body = await res.json() as { threads: { thread_id: string }[] };
  expect(body.threads.some((t) => t.thread_id === seededThreadId)).toBe(true);
});

test("read-gate: GET /memory/thread/:id WITHOUT token → 401", async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/memory/thread/${encodeURIComponent(seededThreadId)}`);
  expect(res.status).toBe(401);
});

test("read-gate: GET /memory/thread/:id with VALID Bearer → 200 + HatchViewResult shape", async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/memory/thread/${encodeURIComponent(seededThreadId)}`, {
    headers: { Authorization: `Bearer ${readToken()}` },
  });
  expect(res.status).toBe(200);
  const body = await res.json() as Record<string, unknown>;
  expect(Array.isArray(body["messages"])).toBe(true);
  expect(Array.isArray(body["distilledFacts"])).toBe(true);
  expect(Array.isArray(body["distillationEvents"])).toBe(true);
  expect(Array.isArray(body["memoryActionEvents"])).toBe(true);
});

test("T2.1a-3: WS upgrade on / with disallowed Origin and no token → 401 (token gate fires first)", async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/`, {
    headers: { Origin: "https://evil.example" },
  });
  expect(res.status).toBe(401);
});

test("T2.1a-3b: WS upgrade on / with valid token but disallowed Origin → 403 (origin gate is layer 2)", async () => {
  const validToken = readToken();
  const res = await fetch(`http://127.0.0.1:${PORT}/`, {
    headers: {
      Origin: "https://evil.example",
      "Sec-WebSocket-Protocol": validToken,
    },
  });
  expect(res.status).toBe(403);
});

function readToken(): string {
  return readFileSync(join(sharedDataDir, "auth-token"), "utf8").trim();
}

test("T2.1c-1: POST /memory/forget without Authorization header → 401", async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/memory/forget`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target_type: "message", target: seededMessageId }),
  });
  expect(res.status).toBe(401);
});

test("T2.1c-6: POST /memory/forget target_type=fact with fact_id does NOT scrub the source message", async () => {
  const token = readToken();
  const setupStore = new MemoryStore({ dataDir: sharedDataDir });
  const factTestThread = setupStore.createThread("fact-forget-test-thread");
  const [factTestMsgId] = setupStore.appendMessages(factTestThread, [{ role: "user", content: "fact source content" }], "fact-test");
  setupStore.insertDistilledFacts([
    { fact: "fav colour blue", provenance: factTestMsgId!, scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
  ], "t21c6-test");
  const t21c6Facts = setupStore.readDistilledFacts(10);
  const t21c6Fact = t21c6Facts.find((f) => f.fact === "fav colour blue")!;
  setupStore.close();

  const res = await fetch(`http://127.0.0.1:${PORT}/memory/forget`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ target_type: "fact", fact_id: t21c6Fact.id, fact_text: "fav colour blue", provenance: factTestMsgId!, reason: "test" }),
  });
  expect(res.status).toBe(204);

  const verifyStore = new MemoryStore({ dataDir: sharedDataDir });
  const archive = verifyStore.readThreadArchive(factTestThread);
  verifyStore.close();
  const msg = archive.find((m) => m.id === factTestMsgId);
  expect(msg).toBeDefined();
  expect(msg!.content).toBe("fact source content");
});

test("T2.1c-7: POST /memory/forget with missing target_type → 400 bad_body", async () => {
  const token = readToken();
  const res = await fetch(`http://127.0.0.1:${PORT}/memory/forget`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ target: seededMessageId }),
  });
  expect(res.status).toBe(400);
  const body = await res.json() as { error: string };
  expect(body.error).toBe("bad_body");
});

test("guard: GET /memory/thread/<malformed-%> → 400 bad_target_shape (not 500 URIError)", async () => {
  const { handleMemoryHttp } = await import("./http-routes.js");
  const { MemoryStore } = await import("./store.js");
  const { TokenStore } = await import("@agentic/kernel");
  const { Hatch } = await import("./hatch.js");
  const { WriteGate } = await import("./write-gate.js");
  const { RuleBasedScanner } = await import("./scanner/memory-scanner.js");
  const { mkdtempSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");

  const dir = mkdtempSync(join(tmpdir(), "mf05-malform-"));
  const store = new MemoryStore({ dataDir: dir });
  const tokenStore = new TokenStore(dir);
  const gate = new WriteGate(store, new RuleBasedScanner());
  const hatch = new Hatch(store, gate);
  const deps = { hatch, store, tokenStore };

  const malformedPath = "http://localhost/memory/thread/%ZZ";
  const url = new URL(malformedPath);
  expect((await handleMemoryHttp(new Request(malformedPath, { method: "GET" }), url, deps)).status).toBe(401);
  const req = new Request(malformedPath, { method: "GET", headers: { authorization: `Bearer ${tokenStore.token()}` } });

  const res = await handleMemoryHttp(req, url, deps);
  expect(res.status).toBe(400);
  const body = await res.json() as { error: string };
  expect(body.error).toBe("bad_target_shape");

  store.close();
});

test("dns-rebind-1: GET /memory/threads with Host: evil.com:<port> → 403 forbidden host", async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/memory/threads`, {
    headers: { Host: `evil.com:${PORT}` },
  });
  expect(res.status).toBe(403);
  expect(await res.text()).toBe("forbidden host");
});

test("dns-rebind-3: GET /memory/threads with Host: localhost:<port> + token → 200 (allowed)", async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/memory/threads`, {
    headers: { Host: `localhost:${PORT}`, Authorization: `Bearer ${readToken()}` },
  });
  expect(res.status).toBe(200);
});

test("dns-rebind-4: POST /memory/forget with valid token but bad Host → 403 (Host check runs first)", async () => {
  const token = readToken();
  const res = await fetch(`http://127.0.0.1:${PORT}/memory/forget`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      Host: `evil.com:${PORT}`,
    },
    body: JSON.stringify({ target_type: "message", target: seededMessageId }),
  });
  expect(res.status).toBe(403);
  expect(await res.text()).toBe("forbidden host");
});

test("history-removed: GET /history.html is not served, with or without the token", async () => {
  const token = readToken();
  const asks: Record<string, string>[] = [{}, { Authorization: `Bearer ${token}`, Origin: "tauri://localhost" }, { Authorization: `Bearer ${token}` }];
  for (const headers of asks) {
    const res = await fetch(`http://127.0.0.1:${PORT}/history.html`, { headers });
    const body = await res.text();
    expect(res.status >= 200 && res.status < 300).toBe(false);
    expect(res.headers.get("content-type") ?? "").not.toContain("text/html");
    expect(body).not.toContain("<!DOCTYPE html>");
  }
});

test("v2-04: POST /memory/forget target_type=message → 400 (user route removed)", async () => {
  const token = readToken();
  const res = await fetch(`http://127.0.0.1:${PORT}/memory/forget`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ target_type: "message", target: seededMessageId }),
  });
  expect(res.status).toBe(400);
});

test("v2-04: GET /memory/cofed → 404 (route removed)", async () => {
  const token = readToken();
  const res = await fetch(`http://127.0.0.1:${PORT}/memory/cofed?provenance=abc`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(res.status).toBe(404);
});

test("v2-07: POST /memory/forget target_type=fact with fact_id → 204, source message intact (also_forget_sources flag ignored)", async () => {
  const token = readToken();
  const setupStore = new MemoryStore({ dataDir: sharedDataDir });
  const atsThread = setupStore.createThread("also-forget-sources-test");
  const [atsMsgId] = setupStore.appendMessages(
    atsThread,
    [{ role: "user", content: "source content stays intact" }],
    "ats-session",
  );
  setupStore.insertDistilledFacts([
    { fact: "some fact to forget", provenance: atsMsgId!, scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
  ], "ats-test");
  const atsFacts = setupStore.readDistilledFacts(10);
  const atsFact = atsFacts.find((f) => f.fact === "some fact to forget")!;
  setupStore.close();

  const res = await fetch(`http://127.0.0.1:${PORT}/memory/forget`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      target_type: "fact",
      fact_id: atsFact.id,
      fact_text: "some fact to forget",
      provenance: atsMsgId!,
      also_forget_sources: true,
      reason: "v2-07-test",
    }),
  });
  expect(res.status).toBe(204);

  const verifyStore = new MemoryStore({ dataDir: sharedDataDir });
  const archive = verifyStore.readThreadArchive(atsThread);
  verifyStore.close();
  const msg = archive.find((m) => m.id === atsMsgId);
  expect(msg).toBeDefined();
  expect(msg!.content).toBe("source content stays intact");
});

test("v2-07: POST /memory/forget target_type=fact with NO fact_id → 400 bad_body (text/provenance fallback removed)", async () => {
  const token = readToken();
  const res = await fetch(`http://127.0.0.1:${PORT}/memory/forget`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      target_type: "fact",
      fact_text: "some fact text",
      provenance: "thread:00000000-0000-0000-0000-000000000001",
    }),
  });
  expect(res.status).toBe(400);
  const body = await res.json() as { error: string };
  expect(body.error).toBe("bad_body");
});

test("v2-07: POST /memory/forget target_type=fact with malformed fact_id → 400 bad_body", async () => {
  const token = readToken();
  const res = await fetch(`http://127.0.0.1:${PORT}/memory/forget`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      target_type: "fact",
      fact_id: "not-a-uuid",
      fact_text: "some fact text",
      provenance: "thread:00000000-0000-0000-0000-000000000001",
    }),
  });
  expect(res.status).toBe(400);
  const body = await res.json() as { error: string };
  expect(body.error).toBe("bad_body");
});

test("v2-06: POST /memory/forget with target_type=fact + fact_id deletes exactly that row (one of three sharing provenance)", async () => {
  const token = readToken();

  const setupStore = new MemoryStore({ dataDir: sharedDataDir });
  const factIdThread = setupStore.createThread("fact-id-test-thread");
  const sharedProv = `thread:${factIdThread}`;
  setupStore.insertDistilledFacts([
    { fact: "alpha fact", provenance: sharedProv, scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
    { fact: "beta fact",  provenance: sharedProv, scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
    { fact: "gamma fact", provenance: sharedProv, scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
  ], "dumb-tail");
  const allFacts = setupStore.readDistilledFacts(100);
  const betaFact = allFacts.find((f) => f.fact === "beta fact")!;
  const betaId = betaFact.id;
  setupStore.close();

  const res = await fetch(`http://127.0.0.1:${PORT}/memory/forget`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      target_type: "fact",
      fact_id: betaId,
      fact_text: "beta fact",
      provenance: sharedProv,
      reason: "v2-06-test",
    }),
  });
  expect(res.status).toBe(204);

  const getRes = await fetch(`http://127.0.0.1:${PORT}/memory/thread/${encodeURIComponent(factIdThread)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(getRes.status).toBe(200);
  const body = await getRes.json() as { distilledFacts: { fact: string; id: string }[] };
  const factsRemaining = body.distilledFacts.filter((f) => ["alpha fact", "beta fact", "gamma fact"].includes(f.fact));
  expect(factsRemaining.length).toBe(2);
  expect(factsRemaining.some((f) => f.fact === "alpha fact")).toBe(true);
  expect(factsRemaining.some((f) => f.fact === "gamma fact")).toBe(true);
  expect(factsRemaining.some((f) => f.fact === "beta fact")).toBe(false);
});

test("v2-06: POST /memory/forget with target_type=message → 400 (unchanged after v2-06)", async () => {
  const token = readToken();
  const res = await fetch(`http://127.0.0.1:${PORT}/memory/forget`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ target_type: "message", target: seededMessageId }),
  });
  expect(res.status).toBe(400);
});

function editPost(body: unknown, withToken = true): Promise<Response> {
  return fetch(`http://127.0.0.1:${PORT}/memory/edit`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(withToken ? { Authorization: `Bearer ${readToken()}` } : {}) },
    body: JSON.stringify(body),
  });
}

test("fact-edit: valid → 204 + text updated + authored_by=human on disk", async () => {
  const res = await editPost({ target_type: "fact", fact_id: seededFactId, replacement: "favourite colour green", reason: "t" });
  expect(res.status).toBe(204);
  const s = new MemoryStore({ dataDir: sharedDataDir });
  const row = s.rawDb().query("SELECT fact, authored_by FROM distilled_facts WHERE id = ?").get(seededFactId) as { fact: string; authored_by: string };
  s.close();
  expect(row.fact).toBe("favourite colour green");
  expect(row.authored_by).toBe("human");
});

test("fact-edit: missing fact_id → 400", async () => {
  expect((await editPost({ target_type: "fact", replacement: "x" })).status).toBe(400);
});

test("fact-edit: non-uuid fact_id → 400", async () => {
  expect((await editPost({ target_type: "fact", fact_id: "not-a-uuid", replacement: "x" })).status).toBe(400);
});

test("fact-edit: empty replacement → 400", async () => {
  expect((await editPost({ target_type: "fact", fact_id: seededFactId, replacement: "" })).status).toBe(400);
});

test("fact-edit: unknown uuid fact_id → 404 target_not_found", async () => {
  const res = await editPost({ target_type: "fact", fact_id: crypto.randomUUID(), replacement: "x" });
  expect(res.status).toBe(404);
  expect((await res.json() as { error: string }).error).toBe("target_not_found");
});

test("fact-edit: no token → 401", async () => {
  expect((await editPost({ target_type: "fact", fact_id: seededFactId, replacement: "x" }, false)).status).toBe(401);
});

test("hybrid-retrieval chunk-01: message-edit REMOVED — {target,replacement} (no target_type) → 400 bad_body", async () => {
  const res = await editPost({ target: seededMessageId, replacement: "corrected msg" });
  expect(res.status).toBe(400);
  expect((await res.json() as { error: string }).error).toBe("bad_body");
});

const FOREIGN_ORIGIN = "https://foreign-site.example";
const OVERLAY_ORIGIN = "tauri://localhost";

const MEMORY_ROUTES: [string, string, () => string, unknown, number][] = [
  ["GET /memory/threads", "GET", () => "/memory/threads", undefined, 200],
  ["GET /memory/thread/:id", "GET", () => `/memory/thread/${encodeURIComponent(seededThreadId)}`, undefined, 200],
  ["POST /memory/forget", "POST", () => "/memory/forget", { target_type: "fact", fact_id: "00000000-0000-4000-8000-000000000000" }, 204],
  ["POST /memory/edit", "POST", () => "/memory/edit", { target_type: "fact", fact_id: "00000000-0000-4000-8000-000000000000", replacement: "x" }, 404],
];

function memoryRequest(method: string, path: string, body: unknown, origin: string | null): Promise<Response> {
  const headers: Record<string, string> = { Authorization: `Bearer ${readToken()}` };
  if (origin !== null) headers["Origin"] = origin;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return fetch(`http://127.0.0.1:${PORT}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

for (const [route, method, path, body, through] of MEMORY_ROUTES) {
  test(`origin-gate: ${route} with the right token from a foreign Origin → 403`, async () => {
    const res = await memoryRequest(method, path(), body, FOREIGN_ORIGIN);
    expect(res.status).toBe(403);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    await res.arrayBuffer();
  });

  test(`origin-gate: ${route} with the right token from the overlay Origin → through, CORS reflected`, async () => {
    const res = await memoryRequest(method, path(), body, OVERLAY_ORIGIN);
    expect(res.status).toBe(through);
    expect(res.headers.get("access-control-allow-origin")).toBe(OVERLAY_ORIGIN);
    await res.arrayBuffer();
  });

  test(`origin-gate: ${route} with the right token and no Origin → through`, async () => {
    const res = await memoryRequest(method, path(), body, null);
    expect(res.status).toBe(through);
    await res.arrayBuffer();
  });
}

test("origin-gate: CORS preflight from a foreign Origin → 403, no CORS headers", async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/memory/threads`, {
    method: "OPTIONS",
    headers: { Origin: FOREIGN_ORIGIN, "Access-Control-Request-Headers": "authorization" },
  });
  expect(res.status).toBe(403);
  expect(res.headers.get("access-control-allow-origin")).toBeNull();
  await res.arrayBuffer();
});

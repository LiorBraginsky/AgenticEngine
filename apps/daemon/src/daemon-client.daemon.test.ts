/**
 * Producer → consumer for @agentic/daemon-client: the REAL daemon (startDaemon on an ephemeral
 * port, real settings, memory and rituals stores seeded on a temp data dir) answers requests that
 * the client builds from the route table alone, and each success reply passes `parseReply`.
 * Covered: a GET, a PUT with if-match (current and stale), a GET and a POST with path parameters,
 * a query route, a 204 route, a wrong token (401), a refused parameter (nothing sent) and a
 * closed port (network).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EngineSettings } from "@agentic/contracts";
import { createDaemonClient, parseReply, type DaemonClient } from "@agentic/daemon-client";
import { TokenStore } from "@agentic/kernel";
import { MemoryStore } from "../domains/memory/index.js";
import { SqliteRitualStore } from "../domains/rituals/index.js";
import { defaultSettings, SettingsStore } from "../domains/settings/index.js";

const NOW = new Date(2026, 11, 10, 21, 0).getTime();
let dataDir: string;
let server: ReturnType<typeof import("./index.js").startDaemon>;
let client: DaemonClient;
let baseUrl: string;
let token: string;
const ids = { thread: "", fact: "", run: "" };
const prevEnv = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, LLM_PROVIDER: process.env.LLM_PROVIDER, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER };

const json = (res: Response): Promise<unknown> => (res.status === 204 ? Promise.resolve(undefined) : res.json());

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "daemon-client-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = "none";
  const memory = new MemoryStore({ dataDir });
  ids.thread = memory.createThread("daemon client");
  memory.appendMessages(ids.thread, [{ role: "user", content: "seeded message" }], "seed-session");
  ids.fact = memory.insertFact(
    { fact: "likes tea", canonical: "likes tea", provenance: `thread:${ids.thread}`, scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: [] },
    "seed",
  );
  memory.close();
  const rituals = new SqliteRitualStore({ dataDir });
  const ritual = rituals.createRitual({ name: "Close the day", purpose: "what to close", times: ["20:30"] }, NOW - 3_600_000);
  if (!ritual.ok) throw new Error(ritual.error);
  ids.run = rituals.insertRun(ritual.value.id, NOW - 1_800_000, "due")!.id;
  rituals.close();
  const settings = new SettingsStore(dataDir);
  expect(settings.save(defaultSettings()).ok).toBe(true);
  const { startDaemon } = await import("./index.js");
  server = startDaemon(0, undefined, undefined, null, {
    settings,
    env: { ...process.env },
    keyStatus: () => "missing",
    setKey: () => Promise.resolve({ ok: true }),
    ritualsNow: () => NOW,
    proactivity: { offer: () => Promise.resolve({ delivered: "card", reason: "allowed" }) },
  });
  token = new TokenStore(dataDir).token();
  baseUrl = `http://127.0.0.1:${server.port}`;
  client = createDaemonClient({ fetchFn: fetch, token, baseUrl });
});

afterAll(async () => {
  await server.stop(true);
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

test("a GET and a PUT with if-match: the current revision saves, a stale one is refused", async () => {
  const view = await client.send("settings.view", undefined, { read: json });
  expect(view).toMatchObject({ kind: "response", status: 200 });
  if (view.kind !== "response") return;
  const checked = parseReply("settings.view", view.status, view.value);
  expect(checked.ok).toBe(true);
  const current = view.value as { settings: EngineSettings; revision: string };
  expect(typeof current.revision).toBe("string");

  const saved = await client.send("settings.save", { body: current.settings }, { headers: { "if-match": `"${current.revision}"` }, read: json });
  expect(saved).toMatchObject({ kind: "response", status: 200 });
  if (saved.kind === "response") expect(parseReply("settings.save", saved.status, saved.value).ok).toBe(true);

  const stale = await client.send("settings.save", { body: current.settings }, { headers: { "if-match": '"stale-revision"' }, read: json });
  expect(stale).toMatchObject({ kind: "response", status: 412 });
});

test("routes with path parameters, a query route and a 204 route", async () => {
  const thread = await client.send("memory.thread", { params: { id: ids.thread } }, { read: json });
  expect(thread).toMatchObject({ kind: "response", status: 200 });
  if (thread.kind === "response") {
    expect(parseReply("memory.thread", thread.status, thread.value).ok).toBe(true);
    expect((thread.value as { distilledFacts: { id: string }[] }).distilledFacts.map((f) => f.id)).toContain(ids.fact);
  }

  const start = await client.send("rituals.run-start", { params: { id: ids.run }, body: { threadId: crypto.randomUUID() } }, { read: json });
  expect(start).toMatchObject({ kind: "response", status: 200 });
  if (start.kind === "response") expect(parseReply("rituals.run-start", start.status, start.value)).toMatchObject({ ok: true, data: { opening: "▶ Close the day" } });

  const outbox = await client.send("proactive.list", { query: { after: "0" } }, { read: json });
  expect(outbox).toMatchObject({ kind: "response", status: 200 });
  if (outbox.kind === "response") expect(parseReply("proactive.list", outbox.status, outbox.value).ok).toBe(true);

  const forget = await client.send("memory.forget", { body: { target_type: "fact", fact_id: ids.fact, reason: "hatch-forget" } });
  expect(forget).toMatchObject({ kind: "response", status: 204, ok: true });
  if (forget.kind === "response") expect(parseReply("memory.forget", forget.status, undefined)).toEqual({ ok: true, data: undefined });
});

test("a wrong token is a 401, a refused parameter sends nothing, a closed port is network", async () => {
  const wrong = createDaemonClient({ fetchFn: fetch, token: `${token}-wrong`, baseUrl });
  const refused = await wrong.send("settings.view");
  expect(refused).toMatchObject({ kind: "response", status: 401, ok: false });

  let sent = 0;
  const counting = createDaemonClient({ fetchFn: (u, i) => ((sent += 1), fetch(u, i)), token, baseUrl });
  expect(await counting.send("memory.thread", { params: { id: ".." } })).toMatchObject({ kind: "refused" });
  expect(sent).toBe(0);

  const gone = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
  const closedPort = gone.port;
  await gone.stop(true);
  const down = createDaemonClient({ fetchFn: fetch, token, baseUrl: `http://127.0.0.1:${closedPort}` });
  expect(await down.send("settings.view")).toEqual({ kind: "network" });
});

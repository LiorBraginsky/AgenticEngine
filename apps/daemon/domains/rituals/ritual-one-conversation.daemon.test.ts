/**
 * A ritual is a labelled block inside the one conversation: the REAL daemon (socket + HTTP), only
 * the model scripted and the rituals clock injected. Start takes no thread id: the daemon binds
 * the run to the current conversation (made when there is none), so the ritual's turns continue
 * that thread with its earlier messages, and the guide reaches only turns inside the run's window.
 */
import { afterEach, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { TokenStore } from "@agentic/kernel";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/index.js";
import { MemoryStore } from "../memory/index.js";
import { SqliteRitualStore, RUN_ACTIVE_MS } from "./store.js";

const ORIGIN = "tauri://localhost";
const USAGE = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const GUIDE = "Ritual in progress";
const T0 = new Date(2026, 11, 10, 8, 0).getTime();

function echoBrain(): { client: ModelClient; requests: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  const client: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req): AsyncIterable<ModelEvent> {
      requests.push(structuredClone(req));
      yield { type: "text", delta: `answer ${requests.length}` };
      yield { type: "done", stopReason: "end", usage: USAGE };
    },
  };
  return { client, requests };
}

/** One turn with NO thread id, as the overlay sends every turn now. */
function turn(port: number, token: string, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    const timer = setTimeout(() => { ws.close(); reject(new Error("timeout")); }, 5000);
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: "c" })));
    ws.addEventListener("message", (e) => {
      if ((JSON.parse(e.data as string) as { type: string }).type === "session_end") {
        clearTimeout(timer);
        ws.close();
        resolve();
      }
    });
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("ws error")); });
  });
}

async function until(cond: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!(await cond())) {
    if (Date.now() > deadline) throw new Error("deadline");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const textOf = (req: ModelRequest): string => JSON.stringify(req.messages);

interface Harness {
  port: number;
  dataDir: string;
  brain: ReturnType<typeof echoBrain>;
  setNow(t: number): void;
  api<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; body: T }>;
  turn(text: string): Promise<void>;
  /** Wait until the conversation holds `n` messages (a turn's words are stored after its end). */
  messages(n: number): Promise<void>;
  /** Stop the daemon, run `between` on its stopped data dir, start it again. */
  restart(between?: () => void): Promise<void>;
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A data dir seeded with one ritual and one due run, and a daemon on it. */
async function boot(): Promise<Harness & { runId: string }> {
  const dataDir = mkdtempSync(join(tmpdir(), "ritual-one-conv-"));
  const prev = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER, AGENTIC_MEMORY_IDLE_MS: process.env.AGENTIC_MEMORY_IDLE_MS };
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = "none";
  process.env.AGENTIC_MEMORY_IDLE_MS = "0";
  const seed = new SqliteRitualStore({ dataDir });
  const ritual = seed.createRitual({ name: "Morning check-in", purpose: "plan the day", times: ["08:00"] }, T0 - 86_400_000);
  if (!ritual.ok) throw new Error(ritual.error);
  const runId = seed.insertRun(ritual.value.id, T0, "due")!.id;
  seed.close();

  let now = T0;
  const brain = echoBrain();
  const { startDaemon } = await import("../../src/index.js");
  const start = (): ReturnType<typeof startDaemon> =>
    startDaemon(0, undefined, undefined, null, {
      brainModel: brain.client,
      env: { ...process.env },
      ritualsNow: () => now,
      proactivity: { offer: () => Promise.resolve({ delivered: "card", reason: "allowed" }) },
    });
  let server = start();
  const token = new TokenStore(dataDir).token();
  cleanups.push(async () => {
    await server.stop(true);
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dataDir, { recursive: true, force: true });
  });
  const h: Harness & { runId: string } = {
    get port() { return server.port!; },
    dataDir,
    brain,
    runId,
    setNow: (t) => { now = t; },
    async api<T>(method: "GET" | "POST", path: string, body?: unknown) {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, body: (await res.json()) as T };
    },
    turn: (text) => turn(server.port!, token, text),
    async messages(n) {
      await until(async () => (await h.api<{ messages: unknown[] }>("GET", "/memory/conversation?limit=50")).body.messages.length >= n);
    },
    async restart(between) {
      await server.stop(true);
      between?.();
      server = start();
    },
  };
  return h;
}

type Threads = { threads: Array<{ thread_id: string; status: string }> };
type View = { active: { id: string; threadId: string } | null; started?: Array<{ id: string; ritualName: string; startedAt: number }> };

test("a ritual started with no thread id runs inside the one conversation, with its earlier words", async () => {
  const h = await boot();
  await h.turn("first ordinary words");
  await h.messages(2);
  await h.turn("second ordinary words");
  await h.messages(4);
  const before = (await h.api<Threads>("GET", "/memory/threads")).body.threads;
  expect(before).toHaveLength(1);
  const thread = before[0]!.thread_id;

  h.setNow(T0 + 60_000);
  const started = await h.api<{ opening: string }>("POST", `/rituals/runs/${h.runId}/start`, {});
  expect(started.status).toBe(200);
  expect(started.body.opening).toBe("▶ Morning check-in");
  // Bound by the daemon to the current conversation; the view labels the start, no thread id.
  const view = (await h.api<View>("GET", "/rituals")).body;
  expect(view.active?.threadId).toBe(thread);
  expect(view.started).toEqual([{ id: h.runId, ritualName: "Morning check-in", startedAt: T0 + 60_000 }]);

  await h.turn(started.body.opening);
  await h.messages(6);
  h.setNow(T0 + 60_000 + RUN_ACTIVE_MS - 1);
  await h.turn("one more inside the ritual");
  await h.messages(8);

  // All eight messages are in ONE thread.
  const after = (await h.api<Threads>("GET", "/memory/threads")).body.threads;
  expect(after.map((t) => t.thread_id)).toEqual([thread]);

  const reqs = h.brain.requests;
  expect(reqs).toHaveLength(4);
  // Before the Start: no guide.
  expect(reqs[0]!.system).not.toContain(GUIDE);
  expect(reqs[1]!.system).not.toContain(GUIDE);
  // The ritual's turns: the guide, and the pre-ritual words as prior context.
  for (const r of [reqs[2]!, reqs[3]!]) {
    expect(r.system).toContain(GUIDE);
    expect(textOf(r)).toContain("first ordinary words");
    expect(textOf(r)).toContain("second ordinary words");
  }
  expect(textOf(reqs[3]!)).toContain("▶ Morning check-in");

  // After the run's window an ordinary turn gets no guide (same thread still).
  h.setNow(T0 + 60_000 + RUN_ACTIVE_MS + 1);
  await h.turn("later that day");
  expect(h.brain.requests[4]!.system).not.toContain(GUIDE);
  expect((await h.api<Threads>("GET", "/memory/threads")).body.threads).toHaveLength(1);
}, 20_000);

test("Start with no conversation yet makes the thread; a restart inside the window keeps the run active", async () => {
  const h = await boot();
  expect((await h.api<Threads>("GET", "/memory/threads")).body.threads).toHaveLength(0);
  // An older overlay's body (a thread id) is accepted and ignored.
  const started = await h.api<{ opening: string }>("POST", `/rituals/runs/${h.runId}/start`, { threadId: crypto.randomUUID() });
  expect(started.status).toBe(200);
  const made = (await h.api<Threads>("GET", "/memory/threads")).body.threads;
  expect(made).toHaveLength(1);
  expect((await h.api<View>("GET", "/rituals")).body.active?.threadId).toBe(made[0]!.thread_id);
  // A retried Start (lost reply) answers again and makes no second thread.
  expect((await h.api("POST", `/rituals/runs/${h.runId}/start`, {})).status).toBe(200);

  await h.turn(started.body.opening);
  await h.messages(2);
  expect(h.brain.requests[0]!.system).toContain(GUIDE);

  await h.restart();
  h.setNow(T0 + RUN_ACTIVE_MS / 2);
  await h.turn("still in the ritual");
  expect(h.brain.requests[1]!.system).toContain(GUIDE);
  expect(textOf(h.brain.requests[1]!)).toContain("▶ Morning check-in");
  expect((await h.api<Threads>("GET", "/memory/threads")).body.threads.map((t) => t.thread_id)).toEqual([made[0]!.thread_id]);
}, 20_000);

test("a run that cannot start makes no thread", async () => {
  const h = await boot();
  expect((await h.api("POST", `/rituals/runs/${h.runId}/skip`, {})).status).toBe(200);
  // A skipped run may still start; a done one may not.
  const seed = new SqliteRitualStore({ dataDir: h.dataDir });
  seed.setRunStatus(h.runId, "done");
  seed.close();
  expect((await h.api("POST", `/rituals/runs/${h.runId}/start`, {})).status).toBe(409);
  expect((await h.api("POST", `/rituals/runs/${crypto.randomUUID()}/start`, {})).status).toBe(404);
  expect((await h.api<Threads>("GET", "/memory/threads")).body.threads).toHaveLength(0);
});

test("a Start on a started run is a retry only inside the window on the current conversation", async () => {
  const h = await boot();
  expect((await h.api("POST", `/rituals/runs/${h.runId}/start`, {})).status).toBe(200);
  const made = (await h.api<Threads>("GET", "/memory/threads")).body.threads;
  expect(made).toHaveLength(1);
  // Inside the window on the same conversation: a retry, no second thread.
  h.setNow(T0 + RUN_ACTIVE_MS);
  expect((await h.api("POST", `/rituals/runs/${h.runId}/start`, {})).status).toBe(200);
  expect((await h.api<Threads>("GET", "/memory/threads")).body.threads).toHaveLength(1);
  // After the window: the run is no longer in progress, so a Start is refused as for a done run.
  h.setNow(T0 + RUN_ACTIVE_MS + 1);
  expect((await h.api<{ error: string }>("POST", `/rituals/runs/${h.runId}/start`, {})).status).toBe(409);
  expect((await h.api<Threads>("GET", "/memory/threads")).body.threads).toHaveLength(1);
});

test("a Start on a started run whose thread is no longer the current conversation is refused and makes no thread", async () => {
  const h = await boot();
  expect((await h.api("POST", `/rituals/runs/${h.runId}/start`, {})).status).toBe(200);
  const made = (await h.api<Threads>("GET", "/memory/threads")).body.threads;
  expect(made).toHaveLength(1);
  // The run's thread becomes a forgotten thread, as an earlier version left one on disk.
  await h.restart(() => {
    const memory = new MemoryStore({ dataDir: h.dataDir });
    memory.rawDb().query("UPDATE threads SET status = 'forgotten' WHERE thread_id = ?").run(made[0]!.thread_id);
    memory.close();
  });
  const res = await h.api<{ error: string }>("POST", `/rituals/runs/${h.runId}/start`, {});
  expect(res.status).toBe(409);
  expect(res.body.error).toBe("not_startable");
  const after = (await h.api<Threads>("GET", "/memory/threads")).body.threads;
  expect(after.map((t) => t.thread_id)).toEqual([made[0]!.thread_id]);
});

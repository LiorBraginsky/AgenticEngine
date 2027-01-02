import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedTestToken } from "./test-token.js";
import type { AgentProvider } from "../domains/providers/index.js";
import { openDb } from "@agentic/kernel";
import type { DaemonOptions } from "./compose.js";
import { UNKNOWN_USAGE, type ModelClient } from "../domains/models/index.js";
import { DumbTailProvider, type MemoryProvider } from "../domains/memory/index.js";

const answering: AgentProvider = {
  id: "answering",
  advance: (state, inbound) => {
    const sid = crypto.randomUUID();
    const text = inbound.type === "session_start" ? (inbound.text ?? "") : "";
    return Promise.resolve({
      ok: true as const,
      nextState: { phase: "done" as const, session_id: sid, messages: [...(state?.messages ?? []), { role: "user", content: text }, { role: "assistant", content: "ok." }] },
      outbound: [{ type: "session_end" as const, session_id: sid, reason: "completed" as const }],
    });
  },
};

let dataDir: string;
let prev: Record<string, string | undefined>;
beforeEach(() => {
  prev = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER };
  dataDir = mkdtempSync(join(tmpdir(), "background-switches-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = "none";
});
afterEach(() => {
  setSystemTime();
  for (const [k, v] of Object.entries(prev)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

interface Memory { facts: string | null; summaries: string | null; since: number | null }

async function withDaemon(body: (d: { say(text: string): Promise<void>; distilled(times: number): Promise<void>; set(memory: Partial<Memory>): Promise<Memory> }) => Promise<void>, opts: Pick<DaemonOptions, "dayRecords"> = {}): Promise<string[][]> {
  const token = seedTestToken(dataDir);
  const read: string[][] = [];
  const tail = new DumbTailProvider();
  const memory: MemoryProvider = {
    id: tail.id,
    retrieve: (store, thread) => tail.retrieve(store, thread),
    distill: (store, thread) => {
      read.push(store.readNewTailSince(thread, store.readThreadDistillState(thread).distilled_through_turn).filter((m) => m.role === "user").map((m) => m.content));
      return tail.distill(store, thread);
    },
  };
  const { startDaemon } = await import("./index.js");
  const server = startDaemon(0, answering, memory, null, { env: { ...process.env, AGENTIC_MEMORY_IDLE_MS: "0" }, ...opts });
  const url = `http://127.0.0.1:${server.port}/settings`;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  try {
    await body({
      say: async (text) => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.port}`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
        await new Promise<void>((resolve, reject) => {
          ws.addEventListener("error", () => reject(new Error("ws error")));
          ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: crypto.randomUUID() })));
          ws.addEventListener("message", (e) => { if ((JSON.parse(String(e.data)) as { type: string }).type === "session_end") resolve(); });
        });
        const closed = new Promise<void>((resolve) => ws.addEventListener("close", () => resolve()));
        ws.close();
        await closed;
      },
      distilled: async (times) => {
        for (const end = Date.now() + 5000; read.length < times; await Bun.sleep(5)) if (Date.now() > end) throw new Error(`distilled ${read.length} of ${times} times`);
      },
      set: async (change) => {
        const got = await fetch(url, { headers });
        const { settings, revision } = (await got.json()) as { settings: { memory: Memory }; revision: string };
        const put = await fetch(url, { method: "PUT", headers: { ...headers, "if-match": `"${revision}"` }, body: JSON.stringify({ ...settings, memory: { ...settings.memory, ...change } }) });
        expect(put.status).toBe(200);
        return ((await (await fetch(url, { headers })).json()) as { settings: { memory: Memory } }).settings.memory;
      },
    });
  } finally {
    await server.stop(true);
  }
  return read;
}

test("without an answer nothing is distilled", async () => {
  expect(await withDaemon((d) => d.say("my cat is Rudy"))).toEqual([]);
});

test("with facts off nothing is distilled, and turning summaries on does not turn facts on", async () => {
  const read = await withDaemon(async (d) => {
    await d.set({ facts: "off" });
    await d.say("my cat is Rudy");
    const after = await d.set({ summaries: "on" });
    expect([after.facts, after.summaries, typeof after.since]).toEqual(["off", "on", "number"]);
    await d.say("my dog is Rex");
  });
  expect(read).toEqual([]);
});

test("facts on: only what is said from then on is read; off again stops it", async () => {
  const read = await withDaemon(async (d) => {
    await d.say("said before the answer");
    expect((await d.set({ facts: "on" })).summaries).toBeNull();
    await d.say("said while on");
    await d.distilled(1);
    await d.set({ facts: "off" });
    await d.say("said while off");
    await d.set({ facts: "on" });
    await d.say("said while on again");
  });
  expect(read).toEqual([["said while on"], ["said while on again"]]);
});

test("a day is summarised only with summaries on, the day after, on the daemon's own ticks", async () => {
  setSystemTime(new Date("2027-01-13T12:00:00Z"));
  const asked: string[] = [];
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: {} as ModelClient["capabilities"],
    async *stream(req) {
      asked.push(JSON.stringify(req.messages));
      yield { type: "text", delta: "1| Got a dog called Rex" };
      yield { type: "done", stopReason: "end", usage: UNKNOWN_USAGE };
    },
  };
  let ahead = 0;
  let tick = (): void => {};
  let cancelled = false;
  const every = (fn: () => void): (() => void) => { tick = fn; return () => { cancelled = true; }; };
  await withDaemon(async (d) => {
    await d.say("my cat is Rudy");
    ahead = 2 * 86_400_000;
    tick();
    await d.set({ facts: "on" });
    tick();
    ahead = 0;
    setSystemTime(new Date("2027-01-13T12:00:01Z"));
    await d.set({ summaries: "on" });
    await d.say("my dog is Rex");
    tick();
    expect(asked).toEqual([]);
    const db = openDb(join(dataDir, "memory.sqlite"));
    try {
      const now = Date.now();
      db.query("INSERT INTO tasks (id, thread_id, title, status, created_at, updated_at, ended_at) VALUES ('t', 'th', 'Compare note apps', 'done', ?1, ?1, ?1)").run(now);
      ahead = 2 * 86_400_000;
      const lines = (): unknown[] => db.query("SELECT text FROM period_lines").all();
      for (const end = performance.now() + 4000; lines().length === 0; await Bun.sleep(5), tick()) if (performance.now() > end) throw new Error("no day was summarised");
      expect(lines()).toEqual([{ text: "Got a dog called Rex" }]);
      expect(db.query("SELECT state, provider, model FROM model_calls WHERE activity = 'memory'").all()).toEqual([{ state: "done", provider: "fake", model: "m" }]);
    } finally {
      db.close();
    }
  }, { dayRecords: { model: () => model, now: () => Date.now() + ahead, every } });
  expect(cancelled).toBe(true);
  expect(asked).toHaveLength(1);
  expect([asked[0]!.includes("Rex"), asked[0]!.includes("task: Compare note apps (done)"), asked[0]!.includes("Rudy")]).toEqual([true, true, false]);
});

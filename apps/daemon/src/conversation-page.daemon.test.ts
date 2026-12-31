import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NowReply } from "@agentic/contracts";
import { openDb } from "@agentic/kernel";
import { DumbTailProvider, MemoryStore } from "../domains/memory/index.js";
import { type ModelClient, UNKNOWN_USAGE } from "../domains/models/index.js";
import type { AgentProvider, ProviderSessionState } from "../domains/providers/index.js";
import { seedTestToken } from "./test-token.js";

let dataDir: string;
let token: string;
let running: { stop(): Promise<void> }[] = [];
let prev: Record<string, string | undefined>;
beforeEach(() => {
  prev = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER };
  dataDir = mkdtempSync(join(tmpdir(), "conversation-page-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = "none";
  token = seedTestToken(dataDir);
});
afterEach(async () => {
  for (const d of running.splice(0)) await d.stop();
  for (const [k, v] of Object.entries(prev)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

function seed(messages: number): string {
  const store = new MemoryStore({ dataDir });
  const thread = store.createThread();
  store.appendMessages(thread, Array.from({ length: messages }, (_, i) => ({ role: i % 2 === 0 ? ("user" as const) : ("assistant" as const), content: `m${i}` })), "s");
  const factId = store.insertFact({ fact: "Allergic to peanuts", provenance: `thread:${thread}`, authored_by: "human", canonical: "allergy", topics: [], scope: "global", expiry: null, confidence: 1 }, "v");
  store.close();
  return factId;
}

async function start(over: { idleMs?: string; local?: boolean; hold?: Promise<void> } = {}) {
  const db = openDb(join(dataDir, "memory.sqlite"));
  const states: (ProviderSessionState | undefined)[] = [];
  const answering: AgentProvider = {
    id: "answering",
    advance: (state, inbound) => {
      states.push(state);
      const sid = crypto.randomUUID();
      const text = inbound.type === "session_start" ? (inbound.text ?? "") : "";
      return Promise.resolve({
        ok: true as const,
        nextState: { phase: "done" as const, session_id: sid, messages: [...(state?.messages ?? []), { role: "user", content: text }, { role: "assistant", content: "ok." }] },
        outbound: [{ type: "session_end" as const, session_id: sid, reason: "completed" as const }],
      });
    },
  };
  const signals: AbortSignal[] = [];
  const model: ModelClient = {
    ref: { provider: "fake", model: "m", ...(over.local ? { local: true } : {}) },
    capabilities: {} as ModelClient["capabilities"],
    async *stream(_req, signal) {
      signals.push(signal!);
      await over.hold;
      yield { type: "text", delta: "topic #1| Trip to Lisbon\ndetails #1| No peanuts at dinner" };
      yield { type: "done", stopReason: "end", usage: UNKNOWN_USAGE };
    },
  };
  const { startDaemon } = await import("./index.js");
  const server = startDaemon(0, answering, new DumbTailProvider(), null, { env: { ...process.env, AGENTIC_MEMORY_IDLE_MS: over.idleMs ?? "0" }, dayRecords: { model: () => model } });
  const base = `http://127.0.0.1:${server.port}`;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const open: WebSocket[] = [];
  const daemon = {
    db,
    states,
    signals,
    lines: (): string[] => (db.query("SELECT text FROM conversation_page_lines ORDER BY text").all() as { text: string }[]).map((r) => r.text),
    summaries: async (value: "on" | "off"): Promise<void> => {
      const { settings, revision } = (await (await fetch(`${base}/settings`, { headers })).json()) as { settings: { memory: object }; revision: string };
      const put = await fetch(`${base}/settings`, { method: "PUT", headers: { ...headers, "if-match": `"${revision}"` }, body: JSON.stringify({ ...settings, memory: { ...settings.memory, summaries: value } }) });
      expect(put.status).toBe(200);
      if (value === "on") db.query("UPDATE messages SET created_at = ?").run(Date.now() + 1_000);
    },
    now: async (): Promise<unknown> => {
      const res = await fetch(`${base}/memory/now`, { headers });
      return NowReply.parse(await res.json());
    },
    remove: async (lineId: string, text: string): Promise<number> => (await fetch(`${base}/memory/now/remove`, { method: "POST", headers, body: JSON.stringify({ line_id: lineId, text }) })).status,
    forget: (factId: string) => fetch(`${base}/memory/forget`, { method: "POST", headers, body: JSON.stringify({ target_type: "fact", fact_id: factId }) }),
    say: async (text: string): Promise<void> => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
      open.push(ws);
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("error", () => reject(new Error("ws error")));
        ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: crypto.randomUUID() })));
        ws.addEventListener("message", (e) => { if ((JSON.parse(String(e.data)) as { type: string }).type === "session_end") resolve(); });
      });
    },
    stop: async (): Promise<void> => {
      running = running.filter((d) => d !== daemon);
      for (const ws of open) ws.close();
      db.close();
      await server.stop(true);
    },
  };
  running.push(daemon);
  return daemon;
}

async function until(what: string, ready: () => boolean): Promise<void> {
  for (const end = Date.now() + 5000; !ready(); await Bun.sleep(5)) if (Date.now() > end) throw new Error(`never: ${what}`);
}

test("near the limit the page is written after a reply, the next question gets it, a forgotten fact leaves it, and switching summaries off removes it", async () => {
  const factId = seed(98);
  const d = await start();
  await d.say("before the answer");
  expect(d.states[0]!.page).toBeUndefined();
  expect(d.signals).toHaveLength(0);

  await d.summaries("on");
  await d.say("now");
  await until("a page", () => d.lines().length === 2);
  await d.say("and next");
  const third = d.states[2]!;
  expect(third.page!.map((l) => l.text)).toStrictEqual(["Trip to Lisbon", "No peanuts at dinner"]);
  const { through_turn: through } = d.db.query("SELECT through_turn FROM conversation_page").get() as { through_turn: number };
  expect(third.messages.find((m) => /^m\d+$/.test(m.content))!.content).toBe(`m${through + 1}`);

  expect((await d.forget(factId)).status).toBe(204);
  await until("the forgotten line gone", () => d.lines().length === 1);
  expect(d.lines()).toStrictEqual(["Trip to Lisbon"]);

  await d.summaries("off");
  expect(d.lines()).toStrictEqual([]);
  await d.say("last");
  expect(d.states[3]!.page).toBeUndefined();
});

test("a quiet moment is enough well before the limit, and a page left behind with summaries off is removed at the next start", async () => {
  seed(74);
  const d = await start({ idleMs: "10" });
  await d.summaries("on");
  await d.say("now");
  await until("a page", () => d.lines().length === 2);
  await d.stop();

  const file = join(dataDir, "settings.json");
  const settings = JSON.parse(readFileSync(file, "utf8")) as { memory: object };
  writeFileSync(file, JSON.stringify({ ...settings, memory: { ...settings.memory, summaries: "off" } }));
  const again = await start();
  expect(again.lines()).toStrictEqual([]);
});

test("a new question stops a page update that runs on the person's own computer, and stopping the app ends one that runs elsewhere", async () => {
  seed(98);
  let release = (): void => {};
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const local = await start({ local: true, hold });
  await local.summaries("on");
  await local.say("now");
  await until("an update", () => local.signals.length === 1);
  await local.say("next");
  expect(local.signals[0]!.aborted).toBe(true);
  release();
  await local.stop();

  let releaseCloud = (): void => {};
  const cloud = await start({ hold: new Promise<void>((resolve) => { releaseCloud = resolve; }) });
  await cloud.say("more");
  await until("an update", () => cloud.signals.length === 1);
  const stopped = cloud.stop();
  expect(cloud.signals[0]!.aborted).toBe(true);
  releaseCloud();
  await stopped;
});

test("the person sees the page and can delete a line, and sees nothing with summaries off", async () => {
  seed(98);
  const d = await start();
  expect(await d.now()).toStrictEqual({ on: false, lines: [] });
  await d.summaries("on");
  await d.say("now");
  await until("a page", () => d.lines().length === 2);
  const { lines } = NowReply.parse(await d.now());
  expect(lines.map(({ section, text }) => [section, text])).toStrictEqual([["topic", "Trip to Lisbon"], ["details", "No peanuts at dinner"]]);
  expect(await d.remove(lines[1]!.id, "What it said before a rewrite")).toBe(404);
  expect(d.lines()).toHaveLength(2);
  expect(await d.remove(lines[1]!.id, lines[1]!.text)).toBe(204);
  expect(await d.remove(lines[1]!.id, lines[1]!.text)).toBe(404);
  expect(await d.remove("not an id", "x")).toBe(400);
  expect(d.lines()).toStrictEqual(["Trip to Lisbon"]);
  await d.say("next");
  expect(d.states.at(-1)!.page!.map((l) => l.text)).toStrictEqual(["Trip to Lisbon"]);
});

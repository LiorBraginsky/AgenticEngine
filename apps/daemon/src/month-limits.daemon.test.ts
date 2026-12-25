import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { type MonthLimits, monthName, TasksReply, withMark } from "@agentic/contracts";
import { daemonEnv } from "../../../test-setup/daemon-env.js";
import type { MemoryProvider } from "../domains/memory/index.js";
import { DumbTailProvider } from "../domains/memory/index.js";
import type { ModelClient, ModelEvent, ModelRequest } from "../domains/models/index.js";
import type { ProactiveOffer } from "../domains/proactivity/index.js";
import { SettingsStore } from "../domains/settings/index.js";
import { startDaemon } from "./index.js";
import { seedTestToken } from "./test-token.js";

const ORIGIN = "tauri://localhost";
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const done = (stopReason: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, chargedUsd: 1 } });

async function until(what: string, cond: () => boolean): Promise<void> {
  for (const end = Date.now() + 10_000; !cond(); await Bun.sleep(5)) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
}

function engine(limits: MonthLimits) {
  const dataDir = mkdtempSync(join(tmpdir(), "limits-daemon-"));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const before = process.env["AGENTIC_DATA_DIR"];
  process.env["AGENTIC_DATA_DIR"] = dataDir;
  cleanups.push(() => {
    if (before === undefined) delete process.env["AGENTIC_DATA_DIR"];
    else process.env["AGENTIC_DATA_DIR"] = before;
  });
  const token = seedTestToken(dataDir);
  const settings = new SettingsStore(dataDir);
  settings.save({ ...settings.get(), memory: { ...settings.get().memory, facts: "on" }, limits });
  const requests: ModelRequest[] = [];
  const offers: ProactiveOffer[] = [];
  const brainModel: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone(req));
      if (JSON.stringify(req.messages.at(-1)).includes("in the background") && req.tools?.some((t) => t.name === "task_start")) {
        yield { type: "tool_call", call: { id: "c", name: "task_start", input: { title: "Compare", brief: "Compare two apps." } } };
        yield done("tool_use");
        return;
      }
      yield { type: "text", delta: "ok" };
      yield done("end");
    },
  };
  const distilled: string[][] = [];
  const tail = new DumbTailProvider();
  const memory: MemoryProvider = {
    id: tail.id,
    retrieve: (store, thread) => tail.retrieve(store, thread),
    distill: (store, thread) => {
      distilled.push(store.readNewTailSince(thread, store.readThreadDistillState(thread).distilled_through_turn).filter((m) => m.role === "user").map((m) => m.content));
      return tail.distill(store, thread);
    },
  };
  const server = startDaemon(0, undefined, memory, null, {
    brainModel, settings, env: daemonEnv({ home: homedir(), dataDir, port: 0 }, { LLM_PROVIDER: "llm", AGENTIC_MEMORY_IDLE_MS: "0" }),
    proactivity: { offer: (o) => { offers.push(o); return Promise.resolve({ delivered: "card", reason: "level" }); } },
  });
  cleanups.push(() => server.stop(true));
  const say = async (text: string): Promise<void> => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    cleanups.push(() => ws.close());
    const ended = new Promise<void>((resolve) => ws.addEventListener("message", (e) => { if ((JSON.parse(String(e.data)) as { type: string }).type === "session_end") resolve(); }));
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: crypto.randomUUID() })));
    await ended;
    const closed = new Promise<void>((resolve) => ws.addEventListener("close", () => resolve()));
    ws.close();
    await closed;
  };
  const task = async () => TasksReply.parse(await (await fetch(`http://127.0.0.1:${server.port}/tasks`, { headers: { Origin: ORIGIN, Authorization: `Bearer ${token}` } })).json()).tasks[0];
  const taskIs = async (what: string, is: (t: NonNullable<Awaited<ReturnType<typeof task>>>) => boolean): Promise<void> => {
    for (const end = Date.now() + 10_000; ; await Bun.sleep(10)) {
      const row = await task();
      if (row && is(row)) return;
      if (Date.now() > end) throw new Error(`the task is not ${what}: ${row?.status} ${row?.pausedBy}`);
    }
  };
  const goOn = (key: "task" | "total", usd: number): void => {
    const now = settings.get();
    settings.save({ ...now, limits: { ...now.limits!, goOn: withMark(now.limits!.goOn, { month: monthName(new Date()), usd: { [key]: usd } }) } });
  };
  return { settings, requests, offers, distilled, say, taskIs, goOn };
}

test("a paid answer that reaches the limit brings one card, and the talk goes on", async () => {
  const { offers, requests, say, settings } = engine({ usd: { conversation: 2 }, reached: "ask" });
  await say("one");
  expect(offers).toStrictEqual([]);
  await say("two");
  await until("the card", () => offers.length > 0);
  await say("three");
  expect(requests).toHaveLength(3);
  expect(offers).toMatchObject([{ trigger: { kind: "limit" }, text: "You reached your $2 limit for conversation this month.", action: { kind: "open_limits" } }]);
  expect(settings.get().limits?.told?.usd).toStrictEqual({ conversation: 2 });
});

const isTask = (req: ModelRequest): boolean => req.system?.startsWith("You are doing one background task") === true;

test("over the limit a new task and the facts of a talk wait, the talk itself goes on; after the yes both are done", async () => {
  const { requests, offers, distilled, say, taskIs, goOn } = engine({ usd: { total: 1 }, reached: "ask" });
  await say("my cat is Rudy, compare them in the background");
  await taskIs("paused by the limit", (t) => t.status === "working" && t.pausedBy === "limit");
  await say("still there?");
  expect([requests.filter(isTask), distilled]).toStrictEqual([[], []]);
  expect(offers).toMatchObject([{ action: { kind: "open_limits", ask: { usd: { total: 1 } } } }]);
  goOn("total", 1);
  await taskIs("done", (t) => t.status === "done");
  await until("the facts", () => distilled.flat().some((m) => m.includes("Rudy")));
}, 20_000);

test("the facts that waited are saved once memory moves to a model that costs nothing", async () => {
  const { distilled, say, settings, offers } = engine({ usd: { total: 1 }, reached: "pause" });
  await say("my cat is Rudy");
  await until("the news", () => offers.length > 0);
  await say("still there?");
  expect([offers[0]?.text.split(" until ")[0], distilled]).toStrictEqual(["You reached your $1 limit for this month, so tasks and memory wait", []]);
  const now = settings.get();
  settings.save({ ...now, models: { ...now.models, memory: `openai-compat:small@${Object.keys(now.endpoints)[0]}` } });
  await until("the facts", () => distilled.flat().some((m) => m.includes("Rudy")));
}, 20_000);

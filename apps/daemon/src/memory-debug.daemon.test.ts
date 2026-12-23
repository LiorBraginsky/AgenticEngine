import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConsolidationHook,
  DumbTailProvider,
  MEMORY_SEARCH_MAX_PER_TURN,
  MemoryActionPort,
  MemoryStore,
  normalizeFactText,
  registerDistiller,
  RuleBasedScanner,
  SmartDistillerProvider,
  WriteGate,
} from "../domains/memory/index.js";
import type { ModelClient, ModelEvent } from "../domains/models/index.js";
import { type AgentProvider, createBrainProvider } from "../domains/providers/index.js";
import { fakeAnthropicOpts, type FakeAnthropicClient } from "../../../test-setup/model-fakes/fake-anthropic-fetch.js";
import { DONE, startTestDaemon } from "./test-daemon.test-util.js";

const SECRET = "zanzibar";
const ENV = ["MEMORY_DEBUG", "AGENTIC_DATA_DIR", "EMBEDDING_PROVIDER", "LLM_PROVIDER"] as const;

const answering: AgentProvider = {
  id: "answering",
  async advance(state, inbound) {
    if (inbound.type !== "session_start") throw new Error("only turns are expected here");
    const session_id = crypto.randomUUID();
    const messages = [...(state?.messages ?? []), { role: "user" as const, content: inbound.text ?? "" }];
    return {
      ok: true,
      nextState: { phase: "done", session_id, messages },
      outbound: [
        { type: "session_ack", session_id, client_session_id: inbound.client_session_id },
        { type: "session_end", session_id, reason: "completed" },
      ],
    };
  },
};

let dir: string;
let printed: string[];
let saved: Array<[string, string | undefined]>;
let spies: Array<{ mockRestore(): void }>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "memory-debug-"));
  saved = ENV.map((k) => [k, process.env[k]]);
  process.env.MEMORY_DEBUG = "1";
  printed = [];
  spies = (["log", "info", "debug", "warn", "error"] as const).map((m) =>
    spyOn(console, m).mockImplementation((...args: unknown[]) => void printed.push(Bun.inspect(args, { depth: 8 }))),
  );
});

afterEach(() => {
  for (const s of spies) s.mockRestore();
  for (const [k, v] of saved) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dir, { recursive: true, force: true });
});

function debugLines(stage: string): string[] {
  return printed.filter((l) => l.includes(`[memory-debug] ${stage} `));
}

function expectNothingSaid(): void {
  expect(printed.filter((l) => l.toLowerCase().includes(SECRET))).toEqual([]);
}

function say(port: number, token: string, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
    ws.addEventListener("error", () => reject(new Error("ws error")));
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: crypto.randomUUID() })));
    ws.addEventListener("message", (e) => {
      if ((JSON.parse(e.data as string) as { type: string }).type !== "session_end") return;
      ws.addEventListener("close", () => resolve());
      ws.close();
    });
  });
}

test("MEMORY_DEBUG=1 logs a turn without what the user said or the earlier conversation", async () => {
  const daemon = await startTestDaemon(dir, { LLM_PROVIDER: "mock" }, async () => {
    const { startDaemon } = await import("./index.js");
    return (port) => startDaemon(port, answering);
  });
  try {
    await say(daemon.port, daemon.token, `my first trip was to ${SECRET}`);
    await say(daemon.port, daemon.token, `and the second to ${SECRET} too`);
  } finally {
    await daemon.server.stop(true);
  }
  expect(debugLines("inject")).toHaveLength(2);
  expectNothingSaid();
});

test("MEMORY_DEBUG=1 logs distilling, recalling and forgetting without the messages or the facts", async () => {
  const store = new MemoryStore({ dataDir: dir });
  try {
    store.insertFact(
      { fact: `Visited ${SECRET}`, canonical: `visited ${SECRET}`, topics: [], provenance: "thread:seed", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
      "seed",
    );
    const forgotten = `Hates ${SECRET}`;
    store.recordForgottenFact({ raw_text: forgotten, provenance: null, actor: "user", authored_by: "human" });
    const t = store.createThread();
    store.appendMessages(t, [{ role: "user", content: `I went back to ${SECRET}` }], "s1");
    const ops = [
      { op: "replace", fact: `Visited ${SECRET} twice`, canonical: `visited ${SECRET} twice`, topics: [], targetOrdinal: 1, expectedTargetText: `Visited ${SECRET}` },
      { op: "new", fact: forgotten, canonical: normalizeFactText(forgotten), topics: [] },
    ];
    const model = { messages: { create: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(ops) }] }) } } as unknown as FakeAnthropicClient;
    const smart = new SmartDistillerProvider(fakeAnthropicOpts(model));
    const hook = new ConsolidationHook(store);
    registerDistiller(hook, store, smart, new RuleBasedScanner());
    await hook.dismiss([t]);
    const tail = new DumbTailProvider();
    const t2 = store.createThread();
    store.appendMessages(t2, [{ role: "user", content: `${SECRET} again` }], "s2");
    await tail.distill(store, t2);
    await smart.retrieve(store, t2);
    await tail.retrieve(store, t2);
    new WriteGate(store, new RuleBasedScanner()).forgetFact(`Visited ${SECRET}`, "thread:seed", { actor: "user", authored_by: "human" });
  } finally {
    store.close();
  }
  expect(debugLines("distill").some((l) => l.includes("forgottenSuppressed"))).toBe(true);
  expect(debugLines("distill").some((l) => l.includes("targetOrdinal"))).toBe(true);
  expect(debugLines("retrieve")).toHaveLength(2);
  expect(debugLines("forget")).toHaveLength(1);
  expectNothingSaid();
});

test("MEMORY_DEBUG=1 logs memory tool calls without the fact or the search words", async () => {
  const store = new MemoryStore({ dataDir: dir });
  try {
    const threadId = store.createThread();
    const scanner = new RuleBasedScanner();
    const call = (id: string, name: string, input: unknown): ModelEvent => ({ type: "tool_call", call: { id, name, input } });
    const search = (id: string): ModelEvent => call(id, "memory_search", { query: SECRET, scope: "all" });
    const rounds: ModelEvent[][] = [
      [
        call("1", "memory_remember", { fact: `Loves ${SECRET}` }),
        call("2", "memory_forget", { ordinal: 9, expected_text: `Loves ${SECRET}` }),
        ...Array.from({ length: MEMORY_SEARCH_MAX_PER_TURN + 1 }, (_, i) => search(`s${i}`)),
        DONE("tool_use"),
      ],
      [{ type: "text", delta: "ok" }, DONE("end")],
    ];
    let round = 0;
    const ranker = { searchFacts: async () => [], searchArchive: async () => [] };
    const modelClient: ModelClient = {
      ref: { provider: "fake", model: "m" },
      capabilities: { tools: true, streaming: true, promptCaching: false },
      async *stream() {
        yield* rounds[Math.min(round++, 1)]!;
      },
    };
    const brain = createBrainProvider({ modelClient, memoryActionPort: new MemoryActionPort(store, new WriteGate(store, scanner), scanner, ranker) });
    await brain.advance(
      { phase: "done", session_id: "", messages: [], memoryActionSlice: { threadId, ordinalMap: new Map() } },
      { type: "session_start", trigger: "user", text: "go", client_session_id: "c1" },
    );
  } finally {
    store.close();
  }
  expect(debugLines("action").some((l) => l.includes("memory_remember") && l.includes("applied"))).toBe(true);
  expect(debugLines("action").some((l) => l.includes("memory_forget") && l.includes("refused"))).toBe(true);
  expect(debugLines("search").some((l) => l.includes("resultCount"))).toBe(true);
  expect(debugLines("search").some((l) => l.includes("refused"))).toBe(true);
  expectNothingSaid();
});

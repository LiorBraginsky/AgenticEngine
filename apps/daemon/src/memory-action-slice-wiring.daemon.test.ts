import { test, expect } from "bun:test";
import { fakeAnthropicFetch } from "../../../test-setup/model-fakes/fake-anthropic-fetch.js";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { MemoryStore, WriteGate, RuleBasedScanner, MemoryActionPort } from "../domains/memory/index.js";
import { type AgentProvider, MEMORY_SECTION_HEADING } from "../domains/providers/index.js";
import { TokenStore } from "@agentic/kernel";

const ORIGIN = "tauri://localhost";

interface FakeToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
}
interface FakeTextBlock {
  type: "text";
  text: string;
}
type FakeBlock = FakeToolUseBlock | FakeTextBlock;
interface FakeScriptedResponse {
  content: FakeBlock[];
  stop_reason: string;
}

function makeScriptedClient(
  responses: FakeScriptedResponse[],
  onCall?: (callIndex: number, params: { system?: unknown; messages: Array<{ role: string; content: unknown }> }) => void,
) {
  let calls = 0;
  return {
    messages: {
      create: async (params: unknown) => {
        onCall?.(calls, params as { system?: unknown; messages: Array<{ role: string; content: unknown }> });
        const idx = Math.min(calls, responses.length - 1);
        calls++;
        return responses[idx]!;
      },
    },
  };
}

function newestThreadId(dataDir: string): string {
  const db = new Database(join(dataDir, "memory.sqlite"));
  const row = db
    .query("SELECT thread_id FROM threads ORDER BY created_at DESC LIMIT 1")
    .get() as { thread_id: string } | null;
  db.close();
  if (!row) throw new Error("no threads in DB");
  return row.thread_id;
}

function runTurn(
  port: number,
  token: string,
  text: string,
): Promise<Array<{ type: string; [key: string]: unknown }>> {
  return new Promise((resolve, reject) => {
    const envelopes: Array<{ type: string; [key: string]: unknown }> = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    ws.addEventListener("open", () =>
      ws.send(
        JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: "c" }),
      ),
    );
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data as string) as { type: string; [key: string]: unknown };
      envelopes.push(m);
      if (m.type === "session_end") {
        ws.close();
        resolve(envelopes);
      }
    });
    ws.addEventListener("error", () => reject(new Error("ws error")));
    setTimeout(() => reject(new Error("timeout")), 5000);
  });
}

test("FIX 2: fresh store, NO injected facts, first 'remember X' turn -> memoryActionSlice survives with the REAL threadId (not the '' floor)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "2c02-fix2-"));
  const prevDataDir = process.env.AGENTIC_DATA_DIR;
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";

  const portStore = new MemoryStore({ dataDir });
  const scanner = new RuleBasedScanner();
  const gate = new WriteGate(portStore, scanner);
  const port = new MemoryActionPort(portStore, gate, scanner);

  const scriptedClient = makeScriptedClient([
    {
      stop_reason: "tool_use",
      content: [{ type: "tool_use", id: "tu-1", name: "memory_remember", input: { fact: "loves oolong tea in the afternoon" } }],
    },
    { stop_reason: "end_turn", content: [{ type: "text", text: "Got it." }] },
  ]);

  const { createBrainProvider } = await import("../domains/providers/index.js");
  const fakeProvider: AgentProvider = createBrainProvider({
    apiKey: "sk-ant-fake",
    fetch: fakeAnthropicFetch(scriptedClient), maxRetries: 0,
    memoryActionPort: port,
  });

  const { startDaemon } = await import("./index.js");
  const server = startDaemon(0, fakeProvider);
  const p = server.port!;
  const token = new TokenStore(dataDir).token();

  try {
    const envelopes = await runTurn(p, token, "please remember I love oolong tea in the afternoon");
    expect(envelopes.some((e) => e.type === "session_end")).toBe(true);

    const realThreadId = newestThreadId(dataDir);

    const facts = portStore.readDistilledFacts(50);
    const inserted = facts.find((f) => f.fact === "loves oolong tea in the afternoon");
    expect(inserted).toBeDefined();
    expect(inserted!.provenance).toBe(`thread:${realThreadId}`);
    expect(inserted!.provenance).not.toBe("thread:");

    const events = portStore.readMemoryActionEvents(realThreadId);
    expect(events.some((e) => e.action === "remember" && e.outcome === "applied")).toBe(true);
    expect(portStore.readMemoryActionEvents("").length).toBe(0);
  } finally {
    server.stop(true);
    portStore.close();
    process.env.AGENTIC_DATA_DIR = prevDataDir;
  }
});

test("FIX 2: with-facts case -- fact 1 reaches the model's remembered section and the ordinal round-trips (forget)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "2c02-fix2-facts-"));
  const prevDataDir = process.env.AGENTIC_DATA_DIR;
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";

  const seedStore = new MemoryStore({ dataDir });
  const seedThreadId = seedStore.createThread("seed");
  const factId = seedStore.insertFact(
    {
      fact: "favourite colour: blue",
      canonical: "favourite colour: blue",
      provenance: `thread:${seedThreadId}`,
      scope: "cross-thread",
      expiry: null,
      confidence: 1,
      authored_by: "machine",
      topics: [],
    },
    "seed",
  );
  seedStore.close();

  const portStore = new MemoryStore({ dataDir });
  const scanner = new RuleBasedScanner();
  const gate = new WriteGate(portStore, scanner);
  const port = new MemoryActionPort(portStore, gate, scanner);

  let firstCallSystem: { text: string; cache_control?: unknown }[] | undefined;
  let firstCallMessages: Array<{ role: string; content: unknown }> | undefined;
  const scriptedClient = makeScriptedClient(
    [
      {
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id: "tu-1", name: "memory_forget", input: { ordinal: 1, expected_text: "favourite colour: blue" } }],
      },
      { stop_reason: "end_turn", content: [{ type: "text", text: "Forgotten." }] },
    ],
    (callIndex, params) => {
      if (callIndex === 0) {
        firstCallMessages = params.messages;
        firstCallSystem = params.system as typeof firstCallSystem;
      }
    },
  );

  const { createBrainProvider } = await import("../domains/providers/index.js");
  const fakeProvider: AgentProvider = createBrainProvider({
    apiKey: "sk-ant-fake",
    fetch: fakeAnthropicFetch(scriptedClient), maxRetries: 0,
    memoryActionPort: port,
  });

  const { startDaemon } = await import("./index.js");
  const server = startDaemon(0, fakeProvider);
  const p = server.port!;
  const token = new TokenStore(dataDir).token();

  try {
    const envelopes = await runTurn(p, token, "please forget my favourite colour");
    expect(envelopes.some((e) => e.type === "session_end")).toBe(true);

    expect(firstCallMessages).toBeDefined();
    const lasting = firstCallSystem?.find((b) => b.text.startsWith(`## ${MEMORY_SECTION_HEADING}`));
    expect(lasting?.cache_control).toEqual({ type: "ephemeral" });
    expect(lasting?.text).toContain("\n1. favourite colour: blue");
    const contents = (firstCallMessages ?? []).filter((m) => m.role !== "system").flatMap((m) =>
      typeof m.content === "string" ? [m.content] : (m.content as Array<{ type: string; text?: string }>).map((b) => b.text),
    );
    expect(contents.some((t) => (t?.includes("[remembered]") || t?.includes("blue")) ?? false)).toBe(false);
    expect(contents).toContain("please forget my favourite colour");

    expect(portStore.readFactById(factId)).toBeNull();
  } finally {
    server.stop(true);
    portStore.close();
    process.env.AGENTIC_DATA_DIR = prevDataDir;
  }
});

test("S1: capability, not provider id — a non-Anthropic brain gets the indexed slice and forgets by ordinal", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "s1-capability-"));
  const seedStore = new MemoryStore({ dataDir });
  const seedThreadId = seedStore.createThread("seed");
  const factId = seedStore.insertFact(
    {
      fact: "favourite colour: blue",
      canonical: "favourite colour: blue",
      provenance: `thread:${seedThreadId}`,
      scope: "cross-thread",
      expiry: null,
      confidence: 1,
      authored_by: "machine",
      topics: [],
    },
    "seed",
  );
  seedStore.close();

  const prevDataDir = process.env.AGENTIC_DATA_DIR;
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";
  const portStore = new MemoryStore({ dataDir });
  const scanner = new RuleBasedScanner();
  const port = new MemoryActionPort(portStore, new WriteGate(portStore, scanner), scanner);

  const { createLlmAgentProvider } = await import("../domains/providers/index.js");
  type ModelClient = import("../domains/models/index.js").ModelClient;
  type ModelRequest = import("../domains/models/index.js").ModelRequest;
  const requests: ModelRequest[] = [];
  let call = 0;
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const model: ModelClient = {
    ref: { provider: "not-anthropic", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone(req));
      if (call++ === 0) {
        yield { type: "tool_call", call: { id: "t1", name: "memory_forget", input: { ordinal: 1, expected_text: "favourite colour: blue" } } };
        yield { type: "done", stopReason: "tool_use", usage };
      } else {
        yield { type: "text", delta: "Forgotten." };
        yield { type: "done", stopReason: "end", usage };
      }
    },
  };
  const provider: AgentProvider = createLlmAgentProvider({ id: "some-other-brain", model, memoryActionPort: port });

  const { startDaemon } = await import("./index.js");
  const server = startDaemon(0, provider);
  const token = new TokenStore(dataDir).token();
  try {
    const envelopes = await runTurn(server.port!, token, "please forget my favourite colour");
    expect(envelopes.some((e) => e.type === "session_end")).toBe(true);
    const firstTexts = requests[0]!.messages.flatMap((m) => (m.role === "tool" ? [] : [m.content]));
    expect(firstTexts).toEqual(["please forget my favourite colour"]);
    expect(requests[0]!.system).toContain(`## ${MEMORY_SECTION_HEADING}`);
    expect(requests[0]!.system).toContain("\n1. favourite colour: blue");
    expect(portStore.readFactById(factId)).toBeNull();
  } finally {
    server.stop(true);
    portStore.close();
    process.env.AGENTIC_DATA_DIR = prevDataDir;
  }
});

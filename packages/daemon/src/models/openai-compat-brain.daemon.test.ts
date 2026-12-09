/**
 * Phase 2 S2b: a non-Anthropic brain runs the memory tools end to end.
 *
 * REAL daemon (startDaemon on an ephemeral port), REAL MemoryStore / WriteGate / scanner /
 * MemoryActionPort, REAL OpenAI-compatible adapter stack. Only the HTTP endpoint is faked
 * (the Chat Completions shape Ollama serves).
 */
import { test, expect, spyOn } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { MemoryStore } from "../memory/store.js";
import { WriteGate } from "../memory/write-gate.js";
import { RuleBasedScanner } from "../memory/scanner/memory-scanner.js";
import { MemoryActionPort } from "../memory/memory-action-port.js";
import { TokenStore } from "../memory/token-store.js";
import { createOpenAICompatModelClient } from "./adapters/openai-compat.js";
import type { EndpointConfig } from "./config.js";
import { fakeOpenAIFetch, type FakeOpenAIReply } from "./testing/fake-openai-fetch.js";
import type { StallWatchOptions } from "./adapters/stall-watch.js";

const ORIGIN = "tauri://localhost";
const OLLAMA: EndpointConfig = { name: "ollama", baseUrl: "http://127.0.0.1:11434/v1", loopback: true, profile: "ollama" };

function runTurn(port: number, token: string, text: string): Promise<Array<{ type: string; [k: string]: unknown }>> {
  return new Promise((resolve, reject) => {
    const envelopes: Array<{ type: string; [k: string]: unknown }> = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    const fail = (err: Error): void => {
      clearTimeout(timer);
      ws.close();
      reject(err);
    };
    const timer = setTimeout(() => fail(new Error("timeout")), 5000);
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: "c" })));
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data as string) as { type: string; [k: string]: unknown };
      envelopes.push(m);
      if (m.type === "session_end") {
        clearTimeout(timer);
        ws.close();
        resolve(envelopes);
      }
    });
    ws.addEventListener("error", () => fail(new Error("ws error")));
  });
}

async function withDaemon(
  replies: FakeOpenAIReply[],
  tools: boolean,
  body: (ctx: { port: number; token: string; store: MemoryStore; requests: ReturnType<typeof fakeOpenAIFetch>["requests"] }) => Promise<void>,
  stall?: StallWatchOptions,
): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "s2b-brain-"));
  const prev = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER };
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = "none"; // lexical only: no local embedding model in tests
  const store = new MemoryStore({ dataDir });
  const scanner = new RuleBasedScanner();
  const memoryActionPort = new MemoryActionPort(store, new WriteGate(store, scanner), scanner);
  const fake = fakeOpenAIFetch(replies);
  const modelClient = createOpenAICompatModelClient({
    ref: { provider: "openai-compat", model: "qwen3:8b", endpoint: "ollama", local: true },
    endpoint: OLLAMA, secret: null, tools, fetch: fake.fetch, maxRetries: 0, ...(stall ? { stall } : {}) });
  const { createBrainProvider } = await import("../providers/brain-provider.js");
  const provider = createBrainProvider({ modelClient, memoryActionPort });
  const { startDaemon } = await import("../index.js");
  const server = startDaemon(0, provider);
  try {
    await body({ port: server.port!, token: new TokenStore(dataDir).token(), store, requests: fake.requests });
  } finally {
    server.stop(true);
    store.close();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dataDir, { recursive: true, force: true });
  }
}

test("an OpenAI-compatible brain calls memory_remember, the fact is stored, and the final round sends no tools", async () => {
  await withDaemon(
    [
      { toolCalls: [{ id: "call_1", name: "memory_remember", args: { fact: "loves oolong tea in the afternoon" } }] },
      { text: "Got it." },
    ],
    true,
    async ({ port, token, store, requests }) => {
      const envelopes = await runTurn(port, token, "please remember I love oolong tea in the afternoon");
      expect(envelopes.some((e) => e.type === "session_end")).toBe(true);
      expect(store.readDistilledFacts(50).some((f) => f.fact === "loves oolong tea in the afternoon")).toBe(true);
      // Round 1 declared the tools; round 2 carried the tool result back.
      expect((requests[0]!.body["tools"] as unknown[]).length).toBeGreaterThan(0);
      const round2 = requests[1]!.body["messages"] as Array<Record<string, unknown>>;
      expect(round2.some((m) => m["role"] === "tool" && m["tool_call_id"] === "call_1")).toBe(true);
    },
  );
});

test("a model without tool support gets no tools and replies with text only", async () => {
  await withDaemon([{ text: "Hello from a local model." }], false, async ({ port, token, store, requests }) => {
    const envelopes = await runTurn(port, token, "please remember I love oolong tea");
    expect(envelopes.some((e) => e.type === "session_end")).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.body["tools"]).toBeUndefined();
    expect(store.readDistilledFacts(50)).toHaveLength(0);
  });
});

// Gate 2 (producer → consumer): a silent model server must reach the client as
// session_end{error} once the stall watch fires, not leave the turn hanging.
test("a model server that sends nothing: the client gets session_ack + session_end{error} after the first-byte limit", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    await withDaemon(
      [{ hang: true }],
      false,
      async ({ port, token }) => {
        const started = Date.now();
        const envelopes = await runTurn(port, token, "hello");
        expect(Date.now() - started).toBeLessThan(3000);
        expect(envelopes.map((e) => e.type)).toEqual(["session_ack", "session_end"]);
        expect(envelopes[1]!["reason"]).toBe("error");
        expect(err.mock.calls.some((c) => c.map(String).join(" ").includes("provider sent no response in 100ms"))).toBe(true);
      },
      { firstByteMs: 100 },
    );
  } finally {
    err.mockRestore();
  }
});

/**
 * The "used memory" mark never reaches the user: a reply that drew on a remembered fact arrives
 * as the plain reply, with no mark and no line about memory (live test 2026-12-14: the line
 * "this reply used remembered context" was removed from replies), and is stored plain.
 *
 * Real daemon (startDaemon on an ephemeral port) with a real MemoryStore and a fake in-process
 * model client. A distilled fact is seeded before the daemon starts, so retrieve() shows the
 * model one fact on every turn.
 */

import { test, expect, beforeAll, afterAll } from "bun:test";
import { fakeAnthropicFetch } from "../models/testing/fake-anthropic-fetch.js";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { MemoryStore } from "./store.js";
import type { AgentProvider } from "../providers/provider.js";
import { TokenStore } from "@agentic/kernel";

const ORIGIN = "tauri://localhost";

let dataDir: string;
let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let PORT: number;
let token: string;

/** A fake Anthropic client returning a fixed text reply synchronously. */
interface FakeClient {
  messages: { create: (params: unknown) => Promise<{ content: [{ type: "text"; text: string }] }> };
}
/** The request bodies the model received, newest last. */
const modelRequests: string[] = [];
function makeFakeClient(replyText: () => string): FakeClient {
  return {
    messages: {
      create: async (params) => {
        modelRequests.push(JSON.stringify(params));
        return { content: [{ type: "text" as const, text: replyText() }] };
      },
    },
  };
}

/**
 * What the model says. It ends a reply with ⟦n⟧ when it used remembered fact n (memory-block.ts);
 * the daemon removes the mark.
 */
const REPLY = "The LLM reply.";
const MARKED_REPLY = `${REPLY} ⟦1⟧`;
let modelReply = MARKED_REPLY;

/** Thread seeded BEFORE the daemon so retrieve() can inject its fact. */
let sourceThreadId: string;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "mf05-t23a-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  // hybrid-retrieval chunk-03 (reviewer MINOR fix): pin lexical-only so this daemon boot
  // never constructs a real LocalWasmEmbeddingProvider (ENOENT noise; CI never has the model).
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";

  // Seed: create a source thread and insert a cross-thread distilled fact into it
  // so the DumbTailProvider's retrieve() returns ≥1 prior message on every new-thread
  // session started against this daemon. No distillation cycle required.
  const seedStore = new MemoryStore({ dataDir });
  sourceThreadId = seedStore.createThread("source thread");
  const [msgId] = seedStore.appendMessages(
    sourceThreadId,
    [{ role: "user", content: "Paris is the capital of France." }],
    "seed-session",
  );
  // Insert the distilled fact directly — mirrors what distill() would produce.
  seedStore.insertDistilledFacts(
    [
      {
        fact: "Paris is the capital of France.",
        provenance: msgId!,
        scope: "cross-thread",
        expiry: null,
        confidence: 1.0,
        authored_by: "machine",
      },
    ],
    "dumb-tail@test",
  );
  seedStore.close();

  // Build a fake Anthropic provider (no network, no real key).
  const { createBrainProvider } = await import("../providers/brain-provider.js");
  const fakeProvider: AgentProvider = createBrainProvider({
    apiKey: "sk-ant-fake",
    fetch: fakeAnthropicFetch(makeFakeClient(() => modelReply)), maxRetries: 0,
  });

  const { startDaemon } = await import("../../src/index.js");
  // Inject the fake Anthropic provider so the daemon emits show_text envelopes.
  server = startDaemon(0, fakeProvider);
  PORT = server.port!;
  // chunk-02 step-3: read the per-install token minted by the daemon at boot.
  token = new TokenStore(dataDir).token();
});

afterAll(() => server.stop(true));

/** Drive one full Anthropic turn and collect all outbound envelopes. */
function runTurn(
  text: string,
  threadId?: string,
): Promise<Array<{ type: string; [key: string]: unknown }>> {
  return new Promise((resolve, reject) => {
    const envelopes: Array<{ type: string; [key: string]: unknown }> = [];
    // chunk-02 step-3: present token as Sec-WebSocket-Protocol subprotocol (layer-1 gate).
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    ws.addEventListener("open", () =>
      ws.send(
        JSON.stringify({
          type: "session_start",
          trigger: "user",
          text,
          client_session_id: "c",
          ...(threadId ? { thread_id: threadId } : {}),
        }),
      ),
    );
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("timeout"));
    }, 5000);
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data as string) as { type: string; [key: string]: unknown };
      envelopes.push(m);
      if (m.type === "session_end") {
        clearTimeout(timer);
        ws.close();
        resolve(envelopes);
      }
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("ws error"));
    });
  });
}

/** Extract the show_text content from a collection of envelopes, or undefined. */
function findShowTextContent(
  envelopes: Array<{ type: string; [key: string]: unknown }>,
): string | undefined {
  const env = envelopes.find(
    (e) =>
      e.type === "tool_call" &&
      (e as { type: string; payload?: { tool?: string } }).payload?.tool === "show_text",
  ) as
    | { type: string; payload: { tool: string; args: { text: { content: string } } } }
    | undefined;
  return env?.payload.args.text.content;
}

test("a fact is injected but the model did not mark the reply as using memory → the plain reply", async () => {
  for (const unmarked of [REPLY, `${REPLY} ⟦99⟧`]) { // ⟦99⟧: no such fact this turn
    modelReply = unmarked;
    try {
      expect(findShowTextContent(await runTurn("How are you?"))).toBe(REPLY);
    } finally {
      modelReply = MARKED_REPLY;
    }
  }
});

test("a reply the model marked as using memory reaches the user as the plain reply: no mark, no memory line", async () => {
  for (const threadId of [crypto.randomUUID(), sourceThreadId]) { // a new thread, and a known one
    const content = findShowTextContent(await runTurn("What do you know?", threadId));
    // The remembered fact is in this turn's numbered list (the system prompt), not only in history.
    const system = JSON.stringify((JSON.parse(modelRequests.at(-1)!) as { system?: unknown }).system);
    expect(system).toMatch(/\d+\. Paris is the capital of France\./);
    expect(content).toBe(REPLY);
  }
  const db = new Database(join(dataDir, "memory.sqlite"));
  const stored = db.query("SELECT content FROM messages WHERE role = 'assistant'").all() as Array<{ content: string }>;
  db.close();
  expect(stored.length).toBeGreaterThan(0);
  expect(stored.filter((m) => m.content.includes("⟦") || m.content.includes("remembered context"))).toEqual([]);
});

/**
 * Memory audit 2026-12-10: the overlay keeps ONE socket and ONE thread open until the user picks
 * "New conversation" (main.ts resetConversation), and voice turns use the same path. Distillation
 * used to run only on dismiss (socket close), so a user who never starts a new conversation never
 * got a remembered fact into the next thread. These tests run the REAL daemon, store, write gate and
 * distiller registration with the keyless DumbTail distiller; only the brain's HTTP endpoint is fake.
 */
import { test, expect } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { MemoryStore } from "./store.js";
import { TokenStore } from "./token-store.js";
import { DumbTailProvider } from "./providers/dumb-tail-provider.js";
import { createOpenAICompatModelClient } from "../models/adapters/openai-compat.js";
import type { EndpointConfig } from "../models/config.js";
import { fakeOpenAIFetch } from "../models/testing/fake-openai-fetch.js";

const ORIGIN = "tauri://localhost";
const OLLAMA: EndpointConfig = { name: "ollama", baseUrl: "http://127.0.0.1:11434/v1", loopback: true, profile: "ollama" };

/** A socket that stays open across turns, like the overlay's ConnectionManager. */
async function openSocket(port: number, token: string): Promise<{
  turn: (text: string, threadId: string) => Promise<void>;
  close: () => void;
}> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("ws error")), { once: true });
  });
  let pending: { resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> } | undefined;
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data as string) as { type: string };
    if (m.type === "session_end" && pending) {
      clearTimeout(pending.timer);
      const p = pending;
      pending = undefined;
      p.resolve();
    }
  });
  return {
    turn: (text, threadId) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("turn timeout")), 5000);
        pending = { resolve, reject, timer };
        ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: crypto.randomUUID(), thread_id: threadId }));
      }),
    close: () => ws.close(),
  };
}

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("condition not met before deadline");
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function withDaemon(
  env: Record<string, string>,
  body: (ctx: { port: number; token: string; store: MemoryStore; systemPrompts: () => string[] }) => Promise<void>,
): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "idle-consolidate-"));
  const keys = ["AGENTIC_DATA_DIR", "EMBEDDING_PROVIDER", ...Object.keys(env)];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = "none";
  Object.assign(process.env, env);
  const fake = fakeOpenAIFetch(Array.from({ length: 10 }, () => ({ text: "OK." })));
  const brainModel = createOpenAICompatModelClient({
    ref: { provider: "openai-compat", model: "qwen3:8b", endpoint: "ollama", local: true },
    endpoint: OLLAMA, secret: null, tools: false, fetch: fake.fetch, maxRetries: 0,
  });
  const { startDaemon } = await import("../index.js");
  const server = startDaemon(0, undefined, new DumbTailProvider(), null, { brainModel, env: { ...process.env } });
  const store = new MemoryStore({ dataDir });
  const systemPrompts = (): string[] =>
    fake.requests.map((r) => {
      const msgs = r.body["messages"] as Array<{ role: string; content: string }>;
      return msgs.filter((m) => m.role === "system").map((m) => m.content).join("\n");
    });
  try {
    await body({ port: server.port!, token: new TokenStore(dataDir).token(), store, systemPrompts });
  } finally {
    await server.stop(true);
    store.close();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dataDir, { recursive: true, force: true });
  }
}

test("a thread left open (no New conversation) is distilled after it goes idle, and the next thread remembers it", async () => {
  await withDaemon({ AGENTIC_MEMORY_IDLE_MS: "50" }, async ({ port, token, store, systemPrompts }) => {
    const sock = await openSocket(port, token);
    const threadA = crypto.randomUUID();
    await sock.turn("my sister is called Dana", threadA);
    // The socket stays open: the overlay never closed it. The fact must still land.
    await until(() => store.readDistilledFacts(50).some((f) => f.fact.includes("sister is called Dana")));
    // A new thread (on the same socket, like after an app restart re-using the connection) sees it.
    await sock.turn("who is my sister?", crypto.randomUUID());
    expect(systemPrompts().at(-1)).toContain("sister is called Dana");
    expect(store.rawDb().query("SELECT status FROM threads WHERE thread_id = ?").get(threadA)).toEqual({ status: "active" });
    sock.close();
  });
});

test("a turn arriving before the idle delay postpones the distill; idle distills are incremental", async () => {
  await withDaemon({ AGENTIC_MEMORY_IDLE_MS: "300" }, async ({ port, token, store }) => {
    const sock = await openSocket(port, token);
    const thread = crypto.randomUUID();
    await sock.turn("first fact: I live in Haifa", thread);
    await sock.turn("second fact: I work on Engine", thread);
    expect(store.readDistilledFacts(50)).toHaveLength(0); // still talking: nothing distilled yet
    await until(() => store.readDistilledFacts(50).some((f) => f.fact.includes("I work on Engine")));
    const afterFirst = store.readDistilledFacts(50).length;
    await sock.turn("third fact: I like tea", thread);
    await until(() => store.readDistilledFacts(50).some((f) => f.fact.includes("I like tea")));
    // Only the new tail was distilled the second time (no duplicates of the first two).
    const facts = store.readDistilledFacts(50).map((f) => f.fact);
    expect(facts.filter((f) => f.includes("I live in Haifa"))).toHaveLength(1);
    expect(store.readDistilledFacts(50).length).toBeGreaterThan(afterFirst);
    sock.close();
  });
});

test("AGENTIC_MEMORY_IDLE_MS=0 turns idle distillation off (dismiss still distills)", async () => {
  await withDaemon({ AGENTIC_MEMORY_IDLE_MS: "0" }, async ({ port, token, store }) => {
    const sock = await openSocket(port, token);
    await sock.turn("I own a red bike", crypto.randomUUID());
    await new Promise((r) => setTimeout(r, 150));
    expect(store.readDistilledFacts(50)).toHaveLength(0);
    sock.close();
    await until(() => store.readDistilledFacts(50).some((f) => f.fact.includes("red bike")));
  });
});

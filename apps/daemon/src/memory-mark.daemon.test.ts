import { test, expect, beforeAll, afterAll } from "bun:test";
import { fakeAnthropicFetch } from "../../../test-setup/model-fakes/fake-anthropic-fetch.js";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { MemoryStore } from "../domains/memory/index.js";
import type { AgentProvider } from "../domains/providers/index.js";
import { TokenStore } from "@agentic/kernel";

const ORIGIN = "tauri://localhost";

let dataDir: string;
let server: ReturnType<typeof import("./index.js").startDaemon>;
let PORT: number;
let token: string;

interface FakeClient {
  messages: { create: (params: unknown) => Promise<{ content: [{ type: "text"; text: string }] }> };
}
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

const REPLY = "The LLM reply.";
const MARKED_REPLY = `${REPLY} ⟦1⟧`;
let modelReply = MARKED_REPLY;

let sourceThreadId: string;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "mf05-t23a-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";

  const seedStore = new MemoryStore({ dataDir });
  sourceThreadId = seedStore.createThread("source thread");
  const [msgId] = seedStore.appendMessages(
    sourceThreadId,
    [{ role: "user", content: "Paris is the capital of France." }],
    "seed-session",
  );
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

  const { createBrainProvider } = await import("../domains/providers/index.js");
  const fakeProvider: AgentProvider = createBrainProvider({
    apiKey: "sk-ant-fake",
    fetch: fakeAnthropicFetch(makeFakeClient(() => modelReply)), maxRetries: 0,
  });

  const { startDaemon } = await import("./index.js");
  server = startDaemon(0, fakeProvider);
  PORT = server.port!;
  token = new TokenStore(dataDir).token();
});

afterAll(() => server.stop(true));

function runTurn(
  text: string,
  threadId?: string,
): Promise<Array<{ type: string; [key: string]: unknown }>> {
  return new Promise((resolve, reject) => {
    const envelopes: Array<{ type: string; [key: string]: unknown }> = [];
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
  for (const unmarked of [REPLY, `${REPLY} ⟦99⟧`]) {
    modelReply = unmarked;
    try {
      expect(findShowTextContent(await runTurn("How are you?"))).toBe(REPLY);
    } finally {
      modelReply = MARKED_REPLY;
    }
  }
});

test("a reply the model marked as using memory reaches the user as the plain reply: no mark, no memory line", async () => {
  for (const threadId of [crypto.randomUUID(), sourceThreadId]) {
    const content = findShowTextContent(await runTurn("What do you know?", threadId));
    const { system, messages } = JSON.parse(modelRequests.at(-1)!) as { system: unknown; messages: Array<{ role: string }> };
    expect(JSON.stringify([system, messages.filter((m) => m.role === "system")])).toMatch(/\d+\. Paris is the capital of France\./);
    expect(content).toBe(REPLY);
  }
  const db = new Database(join(dataDir, "memory.sqlite"));
  const stored = db.query("SELECT content FROM messages WHERE role = 'assistant'").all() as Array<{ content: string }>;
  db.close();
  expect(stored.length).toBeGreaterThan(0);
  expect(stored.filter((m) => m.content.includes("⟦") || m.content.includes("remembered context"))).toEqual([]);
});

import { test, expect } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { MemoryActionPort, MemoryStore, RuleBasedScanner, WriteGate } from "../memory/index.js";
import type { AgentProvider } from "./provider.js";
import type { ModelClient, ModelRequest } from "../models/index.js";
import { TokenStore } from "@agentic/kernel";
import { ACTION_SECTION_HEADING } from "./action-record.js";
import { requestOfTurn } from "../../../../test-setup/turn-request.js";

const ORIGIN = "tauri://localhost";
const THREAD = "6f1c2b9e-4d3a-4e8b-9a71-2c5d8e0f1a23";
const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

function scriptedModel(requests: ModelRequest[]): ModelClient {
  return {
    ref: { provider: "not-anthropic", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone(req));
      const last = req.messages[req.messages.length - 1]!;
      if (last.role === "user" && last.content.includes("remember")) {
        yield { type: "tool_call", call: { id: `t${requests.length}`, name: "memory_remember", input: { fact: "likes oolong tea" } } };
        yield { type: "done", stopReason: "tool_use", usage };
      } else {
        yield { type: "text", delta: last.role === "tool" ? "Saved: you like oolong tea." : "Yes." };
        yield { type: "done", stopReason: "end", usage };
      }
    },
  };
}

function runTurn(port: number, token: string, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("timeout"));
    }, 5000);
    ws.addEventListener("open", () =>
      ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: "c", thread_id: THREAD })),
    );
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data as string) as { type: string };
      if (m.type === "session_end") {
        clearTimeout(timer);
        ws.close();
        resolve();
      }
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("ws error"));
    });
  });
}

async function withDaemon<T>(dataDir: string, requests: ModelRequest[], body: (port: number, token: string) => Promise<T>): Promise<T> {
  const store = new MemoryStore({ dataDir });
  const scanner = new RuleBasedScanner();
  const memoryActionPort = new MemoryActionPort(store, new WriteGate(store, scanner), scanner);
  const { createLlmAgentProvider } = await import("./llm-agent-provider.js");
  const provider: AgentProvider = createLlmAgentProvider({ id: "some-brain", model: scriptedModel(requests), memoryActionPort });
  const { startDaemon } = await import("../../src/index.js");
  const server = startDaemon(0, provider);
  try {
    return await body(server.port!, new TokenStore(dataDir).token());
  } finally {
    await server.stop(true);
    store.close();
  }
}

function useDataDir(prefix: string): { dataDir: string; restore: () => void } {
  const dataDir = mkdtempSync(join(tmpdir(), prefix));
  const prevDataDir = process.env.AGENTIC_DATA_DIR;
  const prevEmbedding = process.env.EMBEDDING_PROVIDER;
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = "none";
  return {
    dataDir,
    restore: () => {
      if (prevDataDir === undefined) delete process.env.AGENTIC_DATA_DIR;
      else process.env.AGENTIC_DATA_DIR = prevDataDir;
      if (prevEmbedding === undefined) delete process.env.EMBEDDING_PROVIDER;
      else process.env.EMBEDDING_PROVIDER = prevEmbedding;
    },
  };
}

test("the turn after a remember is told the remember ran, with its reply", async () => {
  const { dataDir, restore } = useDataDir("reply-actions-");
  const requests: ModelRequest[] = [];
  try {
    await withDaemon(dataDir, requests, async (port, token) => {
      await runTurn(port, token, "please remember I like oolong tea");
      expect(requests[0]!.system).not.toContain(ACTION_SECTION_HEADING);
      await runTurn(port, token, "did you save it?");
    });
    const turn2 = requestOfTurn(requests, "did you save it?");
    expect(turn2.system).toContain(`## ${ACTION_SECTION_HEADING}`);
    expect(turn2.system).toContain('- Your reply "Saved: you like oolong tea.": memory_remember (done)');
    expect(turn2.messages.map((m) => (m.role === "tool" ? "" : m.content))).toEqual([
      "please remember I like oolong tea",
      "Saved: you like oolong tea.",
      "did you save it?",
    ]);
  } finally {
    restore();
  }
});

function expectSavedFactNamed(system: string | undefined): void {
  const ordinal = /^(\d+)\. likes oolong tea \[saved [\d-]+\]$/m.exec(system ?? "")?.[1];
  expect(ordinal).toBeDefined();
  expect(system).toContain(`- Your reply "Saved: you like oolong tea.": memory_remember (done), and what you saved then is fact ${ordinal} in "What you remember about this user"`);
}

test("the turn after a remember, also after a restart, is told which remembered fact that reply saved", async () => {
  const { dataDir, restore } = useDataDir("reply-actions-saved-");
  const requests: ModelRequest[] = [];
  try {
    await withDaemon(dataDir, requests, async (port, token) => {
      await runTurn(port, token, "please remember I like oolong tea");
      await runTurn(port, token, "what is the weather?");
    });
    expectSavedFactNamed(requestOfTurn(requests, "what is the weather?").system);
    await withDaemon(dataDir, requests, (port, token) => runTurn(port, token, "and tomorrow?"));
    expectSavedFactNamed(requestOfTurn(requests, "and tomorrow?").system);
  } finally {
    restore();
  }
});

test("after a daemon restart the durable memory audit still tells the model what it did", async () => {
  const { dataDir, restore } = useDataDir("reply-actions-restart-");
  const requests: ModelRequest[] = [];
  try {
    await withDaemon(dataDir, requests, (port, token) => runTurn(port, token, "please remember I like oolong tea"));
    await withDaemon(dataDir, requests, (port, token) => runTurn(port, token, "did you save it?"));
    expect(requestOfTurn(requests, "did you save it?").system).toContain('- Your reply "Saved: you like oolong tea.": memory_remember (done)');
    const store = new MemoryStore({ dataDir });
    try {
      expect(store.readThreadTail(THREAD, 10)).toEqual([
        { role: "user", content: "please remember I like oolong tea" },
        { role: "assistant", content: "Saved: you like oolong tea." },
        { role: "user", content: "did you save it?" },
        { role: "assistant", content: "Yes." },
      ]);
    } finally {
      store.close();
    }
  } finally {
    restore();
  }
});

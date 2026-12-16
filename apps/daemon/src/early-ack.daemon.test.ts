/**
 * Early ack (spec early-session-ack.md): the llm provider acks a turn before its model call,
 * so the daemon must deliver the rest of the turn even when its own post-turn bookkeeping
 * throws; otherwise the overlay holds an ack and waits for its 11-minute turn timer.
 */
import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenStore } from "../domains/memory/token-store.js";
import { ThreadLifecycle } from "../domains/memory/thread-lifecycle.js";
import { createLlmAgentProvider } from "../domains/providers/llm-agent-provider.js";
import type { ModelClient } from "../domains/models/types.js";

const ORIGIN = "tauri://localhost";
const cleanups: Array<() => void> = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); });

function collectTurn(port: number, token: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const types: string[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    const timer = setTimeout(() => { ws.close(); reject(new Error(`no session_end; got ${types.join(",")}`)); }, 5000);
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "hi", client_session_id: "c" })));
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data as string) as { type: string };
      types.push(m.type);
      if (m.type === "session_end") { clearTimeout(timer); ws.close(); resolve(types); }
    });
  });
}

test("a throw in the post-turn thread flush still delivers the reply and session_end after the early ack", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "early-ack-daemon-"));
  const prev = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER };
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = "none";
  cleanups.push(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dataDir, { recursive: true, force: true });
  });
  const endTurn = spyOn(ThreadLifecycle.prototype, "endTurn").mockImplementation(() => {
    throw new Error("disk full (test)");
  });
  cleanups.push(() => endTurn.mockRestore());

  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const model: ModelClient = {
    ref: { provider: "test", model: "m" },
    capabilities: { tools: false, streaming: true, promptCaching: false },
    async *stream() {
      yield { type: "text", delta: "hello" };
      yield { type: "done", stopReason: "end", usage };
    },
  };
  const { startDaemon } = await import("./index.js");
  const server = startDaemon(0, createLlmAgentProvider({ id: "llm", model }));
  cleanups.push(() => server.stop(true));

  const types = await collectTurn(server.port!, new TokenStore(dataDir).token());
  expect(types).toEqual(["session_ack", "tool_call", "session_end"]);
  expect(endTurn).toHaveBeenCalled();
});

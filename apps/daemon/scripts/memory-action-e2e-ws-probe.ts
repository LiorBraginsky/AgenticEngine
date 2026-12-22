console.log("");
console.log("╔══════════════════════════════════════════════════════════════════════════════╗");
console.log("║  memory-action-e2e-ws-probe — Strike-5 EXECUTED evidence (chunk 2c-04)     ║");
console.log("║  Real WS turn -> real tool loop -> real MemoryActionPort -> real durable   ║");
console.log("║  delete -> real GET /memory/thread/:id (the Memory-window read endpoint). ║");
console.log("║  ONLY the LLM `client` is scripted (no key, no network, deterministic).    ║");
console.log("║  Type-check alone is NOT evidence. ORCHESTRATOR runs this for DoD.         ║");
console.log("╚══════════════════════════════════════════════════════════════════════════════╝");
console.log("");

import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DumbTailProvider, MemoryActionPort, MemoryStore, RuleBasedScanner, WriteGate } from "../domains/memory/index.js";
import { createBrainProvider } from "../domains/providers/index.js";
import { startDaemon } from "../src/index.js";
import { fakeAnthropicFetch, type FakeAnthropicClient } from "../../../test-setup/model-fakes/fake-anthropic-fetch.js";

function assert(condition: boolean, label: string, detail?: string): void {
  if (!condition) {
    console.error(`[memory-action-e2e-ws-probe] PROBE FAILED: ${label}${detail ? ` — ${detail}` : ""}`);
    process.exit(1);
  }
}

const FACT_TEXT = "favourite colour: blue";
const SOURCE_CONTENT = "my favourite colour is blue";

const tmpDir = mkdtempSync(join(tmpdir(), "memory-action-e2e-ws-probe-"));
process.env.AGENTIC_DATA_DIR = tmpDir;

let server: ReturnType<typeof startDaemon> | null = null;

function cleanup(): void {
  if (server) {
    try { server.stop(true); } catch {}
    server = null;
  }
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch {}
}
process.on("exit", cleanup);

try {
  const store = new MemoryStore({ dataDir: tmpDir });
  const scanner = new RuleBasedScanner();
  const gate = new WriteGate(store, scanner);
  const port = new MemoryActionPort(store, gate, scanner);

  const threadSeed = store.createThread();
  const [msgId] = store.appendMessages(
    threadSeed,
    [{ role: "user", content: SOURCE_CONTENT }],
    "e2e-ws-probe-session",
  );
  if (!msgId) throw new Error("appendMessages returned no id");

  const factId = store.insertFact(
    {
      fact: FACT_TEXT,
      canonical: FACT_TEXT.toLowerCase(),
      provenance: `thread:${threadSeed}`,
      scope: "cross-thread",
      expiry: null,
      confidence: 1,
      authored_by: "machine",
      topics: [],
    },
    "e2e-ws-probe-seed",
  );

  console.log(`[memory-action-e2e-ws-probe] seed: threadSeed=${threadSeed} msgId=${msgId} factId=${factId}`);
  console.log("");

  let callCount = 0;
  let observedToolUseInput: unknown;
  let observedToolResultJSON: string | undefined;

  const scriptedClient = {
    messages: {
      create: async (raw: unknown) => {
        const params = raw as { messages: Array<{ content: unknown }> };
        callCount++;
        const last = params.messages[params.messages.length - 1];
        const lastHasToolResult =
          !!last &&
          Array.isArray(last.content) &&
          last.content.some(
            (block: unknown) => typeof block === "object" && block !== null && "type" in block && block.type === "tool_result",
          );

        if (lastHasToolResult && Array.isArray(last!.content)) {
          for (const block of last!.content as unknown[]) {
            if (typeof block === "object" && block !== null && "type" in block && block.type === "tool_result") {
              const trBlock = block as unknown as { content: unknown };
              observedToolResultJSON = typeof trBlock.content === "string" ? trBlock.content : JSON.stringify(trBlock.content);
              console.log(`[memory-action-e2e-ws-probe] tool_result -> ${observedToolResultJSON}`);
            }
          }
        }

        if (!lastHasToolResult) {
          const toolUseInput = { ordinal: 1, expected_text: FACT_TEXT };
          observedToolUseInput = toolUseInput;
          console.log(`[memory-action-e2e-ws-probe] tool_use observed: name=memory_forget input=${JSON.stringify(toolUseInput)}`);
          return {
            id: "e2e-ws-probe-msg-1",
            type: "message",
            role: "assistant",
            model: "e2e-ws-probe-scripted",
            content: [
              { type: "tool_use", id: "tu1", name: "memory_forget", input: toolUseInput },
            ],
            stop_reason: "tool_use",
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 },
          };
        }

        const finalText = "Done — forgotten.";
        console.log(`[memory-action-e2e-ws-probe] final text: ${JSON.stringify(finalText)}`);
        return {
          id: "e2e-ws-probe-msg-2",
          type: "message",
          role: "assistant",
          model: "e2e-ws-probe-scripted",
          content: [{ type: "text", text: finalText }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        };
      },
    },
  } satisfies FakeAnthropicClient;

  const provider = createBrainProvider({
    apiKey: "e2e-ws-probe-not-a-real-key",
    fetch: fakeAnthropicFetch(scriptedClient),
    maxRetries: 0,
    memoryActionPort: port,
  });

  server = startDaemon(0, provider, new DumbTailProvider());
  const PORT = server.port!;
  const token = readFileSync(join(tmpDir, "auth-token"), "utf8").trim();
  console.log(`[memory-action-e2e-ws-probe] daemon on port ${PORT}, auth token: ${token.slice(0, 8)}…`);
  console.log("");

  const turnThreadId = crypto.randomUUID();
  const userText = "please forget my favourite colour";
  console.log(`[memory-action-e2e-ws-probe] driving WS turn on FRESH thread ${turnThreadId}: ${JSON.stringify(userText)}`);

  const { reply } = await new Promise<{ reply: string; sessionId: string }>((resolve, reject) => {
    const ORIGIN = "tauri://localhost";
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, {
      headers: { Origin: ORIGIN },
      protocols: [token],
    });

    let replyText = "";
    let sessionId = "";
    const timeout = setTimeout(() => {
      ws.close();
      reject(new Error(`WS turn timeout (text="${userText}")`));
    }, 5_000);

    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({
        type: "session_start",
        trigger: "user",
        text: userText,
        client_session_id: crypto.randomUUID(),
        thread_id: turnThreadId,
      }));
    });

    ws.addEventListener("message", (e: MessageEvent) => {
      const m = JSON.parse(e.data as string) as {
        type: string;
        session_id?: string;
        payload?: { tool?: string; args?: { text?: { content?: string } } };
      };
      if (m.type === "session_ack") sessionId = m.session_id ?? "";
      if (m.type === "tool_call" && m.payload?.tool === "show_text") {
        replyText = m.payload?.args?.text?.content ?? "";
      }
      if (m.type === "session_end") {
        clearTimeout(timeout);
        ws.close();
        resolve({ reply: replyText, sessionId });
      }
    });

    ws.addEventListener("error", () => {
      clearTimeout(timeout);
      reject(new Error("WebSocket error"));
    });
  });

  console.log(`[memory-action-e2e-ws-probe] WS reply (show_text): ${JSON.stringify(reply)}`);
  console.log("");

  await new Promise((r) => setTimeout(r, 300));

  assert(callCount >= 2, "the scripted client was called at least twice (tool round + final round)", `callCount=${callCount}`);
  assert(observedToolUseInput !== undefined, "a memory_forget tool_use was observed", JSON.stringify(observedToolUseInput));
  assert(observedToolResultJSON !== undefined, "a tool_result round was observed", observedToolResultJSON);

  const res = await fetch(`http://127.0.0.1:${PORT}/memory/thread/${encodeURIComponent(turnThreadId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert(res.status === 200, "GET /memory/thread/:id returned 200", `status=${res.status}`);
  const view = await res.json() as {
    distilledFacts: { id: string; fact: string }[];
    memoryActionEvents: { action: string; outcome: string; fact_text: string; actor: string; created_at: number }[];
  };

  const factGone = !view.distilledFacts.some((f) => f.id === factId);
  console.log(`[memory-action-e2e-ws-probe] GET /memory/thread/:id -> fact GONE: ${factGone}`);
  assert(factGone, "the forgotten fact is GONE from distilledFacts via the Memory-window read path");

  const appliedForget = view.memoryActionEvents.some((e) => e.action === "forget" && e.outcome === "applied");
  console.log(`[memory-action-e2e-ws-probe] GET /memory/thread/:id -> audit row {forget,applied} present: ${appliedForget}`);
  console.log(`[memory-action-e2e-ws-probe] memoryActionEvents: ${JSON.stringify(view.memoryActionEvents)}`);
  assert(appliedForget, "a memoryActionEvents row {action:'forget', outcome:'applied'} is present via GET /memory/thread/:id");

  console.log("");
  store.close();

  console.log("╔══════════════════════════════════════════════════════════════════════════════╗");
  console.log("║  PROBE PASSED                                                               ║");
  console.log("║  • the real WS turn drove the real tool loop -> tool_use(memory_forget)   ║");
  console.log("║  • the real MemoryActionPort durably deleted the fact via a real WriteGate ║");
  console.log("║  • GET /memory/thread/:id (the Memory-window read endpoint) confirms:      ║");
  console.log("║      - the fact is GONE from distilledFacts                                ║");
  console.log("║      - a {action:'forget', outcome:'applied'} memoryActionEvents row exists║");
  console.log("║  Paste this stdout into the PR body = Strike-5 EXECUTED evidence (2c-04). ║");
  console.log("╚══════════════════════════════════════════════════════════════════════════════╝");
  console.log("");

  cleanup();
  process.exit(0);
} catch (err) {
  console.error(
    `[memory-action-e2e-ws-probe] PROBE FAILED — unexpected error:\n  ${err instanceof Error ? err.message : String(err)}`,
  );
  if (err instanceof Error && err.stack) {
    console.error(err.stack);
  }
  cleanup();
  process.exit(1);
}

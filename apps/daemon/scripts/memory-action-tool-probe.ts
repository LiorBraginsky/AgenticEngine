console.log("");
console.log("╔══════════════════════════════════════════════════════════════════════════════╗");
console.log("║  memory-action-tool-probe — Strike-5 EXECUTED evidence (chunk 2c-02)       ║");
console.log("║  Scenario 1: advance() -> tool_use(memory_forget) -> MemoryActionPort ->   ║");
console.log("║              durable delete, on a REAL model call (AGENTIC_MODEL_BRAIN).  ║");
console.log("║  Scenario 2: review FIX 1 — forced-final shape (tools declared +          ║");
console.log("║              tool_choice:none w/ tool blocks in history) is API-valid.    ║");
console.log("║  Type-check alone is NOT evidence. ORCHESTRATOR runs this for DoD.         ║");
console.log("╚══════════════════════════════════════════════════════════════════════════════╝");
console.log("");

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryActionPort, MemoryStore, RuleBasedScanner, WriteGate } from "../domains/memory/index.js";
import { composeSystemPrompt, createBrainProvider, MEMORY_ACTION_TOOLS_PARAM, type ProviderSessionState, serializeToolResult } from "../domains/providers/index.js";
import { complete, createRoleBaseClient, createRoleModelClient, type ModelMessage } from "../domains/models/index.js";
import { observeModelClient } from "../domains/models/observe.js";

function assert(condition: boolean, label: string, detail?: string): void {
  if (!condition) {
    console.error(`[memory-action-tool-probe] PROBE FAILED: ${label}${detail ? ` — ${detail}` : ""}`);
    process.exit(1);
  }
}

const FACT_TEXT = "favourite colour: blue";
const SOURCE_CONTENT = "my favourite colour is blue";

const tmpDir = mkdtempSync(join(tmpdir(), "memory-action-tool-probe-"));

function cleanup(): void {
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch {}
}
process.on("exit", cleanup);

try {
  const store = new MemoryStore({ dataDir: tmpDir });
  const scanner = new RuleBasedScanner();
  const gate = new WriteGate(store, scanner);
  const port = new MemoryActionPort(store, gate, scanner);

  const threadId = store.createThread();
  const [msgId] = store.appendMessages(
    threadId,
    [{ role: "user", content: SOURCE_CONTENT }],
    "probe-session",
  );
  if (!msgId) throw new Error("appendMessages returned no id");

  const factId = store.insertFact(
    {
      fact: FACT_TEXT,
      canonical: FACT_TEXT.toLowerCase(),
      provenance: `thread:${threadId}`,
      scope: "cross-thread",
      expiry: null,
      confidence: 1,
      authored_by: "machine",
      topics: [],
    },
    "probe-seed",
  );

  console.log(`[memory-action-tool-probe] pre-seed: threadId=${threadId}`);
  console.log(`[memory-action-tool-probe] pre-seed: msgId=${msgId}`);
  console.log(`[memory-action-tool-probe] pre-seed: factId=${factId}`);
  console.log("");

  let toolUseObserved = false;
  let observedToolUseName: string | undefined;
  let observedToolUseInput: unknown;
  let observedToolResultJSON: string | undefined;

  let replyTextSoFar = "";
  const provider = createBrainProvider({
    memoryActionPort: port,
    modelClient: observeModelClient(createRoleBaseClient("brain"), {
      onRequest: (req) => {
        const last = req.messages[req.messages.length - 1];
        if (last?.role === "tool") {
          for (const r of last.results) {
            observedToolResultJSON = r.content;
            console.log(`[memory-action-tool-probe] tool_result → ${observedToolResultJSON}`);
          }
        }
        replyTextSoFar = "";
      },
      onEvent: (ev) => {
        if (ev.type === "tool_call") {
          toolUseObserved = toolUseObserved || ev.call.name === "memory_forget";
          observedToolUseName = ev.call.name;
          observedToolUseInput = ev.call.input;
          console.log(`[memory-action-tool-probe] tool_use observed: name=${ev.call.name} input=${JSON.stringify(ev.call.input)}`);
        } else if (ev.type === "text") {
          replyTextSoFar += ev.delta;
        } else if (ev.type === "done" && replyTextSoFar) {
          console.log(`[memory-action-tool-probe] text block: ${JSON.stringify(replyTextSoFar)}`);
        }
      },
    }),
  });

  const priorState: ProviderSessionState = {
    phase: "done",
    session_id: "",
    messages: [{ role: "user", content: `[remembered] 1. ${FACT_TEXT}` }],
    memoryActionSlice: { threadId, ordinalMap: new Map([[1, factId]]) },
    rememberedCount: 1,
  };

  const userText = "please forget my favourite colour";
  console.log(`[memory-action-tool-probe] calling advance() with text: ${JSON.stringify(userText)}`);
  console.log("  (Live model call: a cloud model needs a valid key and billing; a local one needs its server running)");
  console.log("");

  const result = await provider.advance(priorState, {
    type: "session_start",
    trigger: "user",
    text: userText,
    client_session_id: "memory-action-tool-probe",
  });

  console.log("");

  if (!toolUseObserved) {
    console.error("╔══════════════════════════════════════════════════════════════════════════════╗");
    console.error("║  Q1 CONTINGENCY: the model did NOT call memory_forget                      ║");
    console.error("╚══════════════════════════════════════════════════════════════════════════════╝");
    console.error(`[memory-action-tool-probe] observed tool_use name (if any): ${observedToolUseName ?? "(none)"}`);
    console.error(`[memory-action-tool-probe] observed tool_use input (if any): ${observedToolUseInput ? JSON.stringify(observedToolUseInput) : "(none)"}`);
    console.error(`[memory-action-tool-probe] final text: ${result.ok ? JSON.stringify(result.finalText) : "(error path)"}`);
    console.error("[memory-action-tool-probe] This is a sequencing finding for the orchestrator/decompose");
    console.error("  (the stale chunk-03 self-concept may be suppressing the tool call) — NOT a bug to mask here.");
    process.exit(1);
  }

  assert(result.ok, "advance() returned ok:true");

  const factGone = store.readFactById(factId) === null;
  console.log(`[memory-action-tool-probe] fact row GONE: ${factGone}`);
  assert(factGone, "distilled_facts row is GONE after the tool-loop forget");

  const events = store.readMemoryActionEvents(threadId);
  const appliedForget = events.some((e) => e.action === "forget" && e.outcome === "applied");
  console.log(`[memory-action-tool-probe] memory_action_events audit row (forget/applied): ${appliedForget}`);
  assert(appliedForget, "a memory_action_events row {action:'forget', outcome:'applied'} exists");

  const rawRow = store.rawDb().query<{ content: string }, string>("SELECT content FROM messages WHERE id = ?").get(msgId);
  const sourceIntact = rawRow?.content === SOURCE_CONTENT;
  console.log(`[memory-action-tool-probe] source message content byte-intact: ${sourceIntact}  <-- B1 structural invariant`);
  console.log(`[memory-action-tool-probe] source message content: ${JSON.stringify(rawRow?.content)}`);
  assert(sourceIntact, "B1: source message content byte-intact (fact-forget never scrubs messages)");

  if (result.ok) {
    console.log(`[memory-action-tool-probe] final text: ${JSON.stringify(result.finalText)}`);
  }
  console.log("");

  store.close();

  console.log("╔══════════════════════════════════════════════════════════════════════════════╗");
  console.log("║  SCENARIO 2 — forced-final call shape (review FIX 1)                       ║");
  console.log("║  tools DECLARED + tool_choice:{type:\"none\"} on a convo that ALREADY has    ║");
  console.log("║  a completed tool_use/tool_result round. Proves the real API accepts it.  ║");
  console.log("╚══════════════════════════════════════════════════════════════════════════════╝");
  console.log("");

  const scenario2Client = createRoleModelClient("brain");

  const simulatedToolUseId = "tu-sim-1";
  const convoWithCompletedToolRound: ModelMessage[] = [
    { role: "user", content: `[remembered] 1. ${FACT_TEXT}\n\n${userText}` },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: simulatedToolUseId, name: "memory_forget", input: { ordinal: 1, expected_text: FACT_TEXT } }],
    },
    {
      role: "tool",
      results: [
        {
          callId: simulatedToolUseId,
          name: "memory_forget",
          content: serializeToolResult({ ok: true, action: "forget", factId, message: "Forgotten." }),
        },
      ],
    },
  ];

  try {
    const forcedFinal = await complete(scenario2Client, {
      system: composeSystemPrompt(true),
      cacheSystem: true,
      messages: convoWithCompletedToolRound,
      tools: MEMORY_ACTION_TOOLS_PARAM,
      toolChoice: "none",
      maxTokens: 512,
    });
    if (!forcedFinal.ok && forcedFinal.kind !== "bad_request") {
      console.error(`[memory-action-tool-probe] PROBE FAILED: scenario 2 could not reach the API — ${forcedFinal.kind}: ${forcedFinal.detail}`);
      process.exit(1);
    }
    if (!forcedFinal.ok) throw new Error(`${forcedFinal.kind}: ${forcedFinal.detail}`);

    console.log(`[memory-action-tool-probe] scenario 2: HTTP 200 — stopReason=${forcedFinal.stopReason}`);
    console.log(`[memory-action-tool-probe] scenario 2: text present: ${forcedFinal.text !== ""}`);
    console.log(`[memory-action-tool-probe] scenario 2: text: ${JSON.stringify(forcedFinal.text)}`);
    assert(forcedFinal.text !== "", "scenario 2: forced-final response contains text");
  } catch (err) {
    console.error("╔══════════════════════════════════════════════════════════════════════════════╗");
    console.error("║  SCENARIO 2 FAILED — the forced-final shape was REJECTED by the real API   ║");
    console.error("╚══════════════════════════════════════════════════════════════════════════════╝");
    console.error(`[memory-action-tool-probe] error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  console.log("");

  console.log("╔══════════════════════════════════════════════════════════════════════════════╗");
  console.log("║  PROBE PASSED                                                               ║");
  console.log("║  • SCENARIO 1: the model called memory_forget via a REAL tool_use block   ║");
  console.log("║    - the REAL loop + REAL MemoryActionPort durably deleted the fact row   ║");
  console.log("║    - a memory_action_events {forget, applied} audit row exists            ║");
  console.log("║    - source message content byte-intact (B1 invariant)                   ║");
  console.log("║  • SCENARIO 2: the forced-final shape (tools declared + tool_choice:none) ║");
  console.log("║    with tool blocks already in history was ACCEPTED (200) by the real API ║");
  console.log("║  Paste this stdout into the PR body = Strike-5 EXECUTED evidence (2c-02). ║");
  console.log("╚══════════════════════════════════════════════════════════════════════════════╝");
  console.log("");

  process.exit(0);
} catch (err) {
  console.error(
    `[memory-action-tool-probe] PROBE FAILED — unexpected error:\n  ${err instanceof Error ? err.message : String(err)}`,
  );
  if (err instanceof Error && err.stack) {
    console.error(err.stack);
  }
  process.exit(1);
}

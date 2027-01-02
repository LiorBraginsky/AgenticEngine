import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore, RuleBasedScanner, ThreadLifecycle, WriteGate } from "../memory/index.js";
import { TurnRecord } from "./turn-record.js";
import { ACTION_SECTION_HEADING, renderActionSection, toolOutcome } from "./action-record.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/index.js";
import type { EngineToolPort } from "./engine-tools.js";
import type { SessionMessage } from "./provider.js";

test("toolOutcome reads the ok/status convention every tool plane answers with", () => {
  expect(toolOutcome('{"ok":true,"saved":1}')).toBe("done");
  expect(toolOutcome('{"ok":false,"error":"refused"}')).toBe("failed");
  expect(toolOutcome('{"ok":false,"status":"needs_approval","note":"x"}')).toBe("needs_approval");
  expect(toolOutcome("plain words from a tool")).toBe("done");
  expect(toolOutcome('["no ok field"]')).toBe("done");
});

test("renderActionSection lists only replies that ran tools, newest kept, outcomes in words", () => {
  const conversation: SessionMessage[] = [
    { role: "user", content: "remember tea" },
    { role: "assistant", content: "Saved.", actions: [{ tool: "memory_remember", outcome: "done" }] },
    { role: "user", content: "hi" },
    { role: "assistant", content: "Hello!" },
    { role: "user", content: "add it to my calendar" },
    {
      role: "assistant",
      content: "I need your OK first.\nPress Allow.",
      actions: [
        { tool: "calendar__create_event", outcome: "needs_approval" },
        { tool: "memory_forget", outcome: "failed" },
      ],
    },
  ];
  expect(renderActionSection(conversation)).toBe(
    `## ${ACTION_SECTION_HEADING}\n` +
      "(Recorded by the app, not written by you: these tool calls really ran, with the outcome shown. " +
      "When the user asks what you did, answer from this record: never deny an action marked done, " +
      "and never claim an action that is not here or did not succeed. Never quote this list in your reply.)\n" +
      '- Your reply "Saved.": memory_remember (done)\n' +
      '- Your reply "I need your OK first. Press Allow.": calendar__create_event (waited for the user\'s approval, did not run), memory_forget (failed, nothing changed)',
  );
  expect(renderActionSection([{ role: "user", content: "x" }, { role: "assistant", content: "y" }])).toBe("");
});

test("a connector's action without a good answer is not told in the next turn as one that changed nothing", async () => {
  const r = new TurnRecord(new Map(), { describe: (n) => ({ connectorName: "Mac", toolName: n.slice(3), readOnly: false, runsSteps: n === "m__do_steps" }) });
  r.noteResults([
    { callId: "1", name: "m__press", content: '{"ok":false,"error":"the Mac connector failed: no answer"}' },
    { callId: "2", name: "m__do_steps", content: '{"ok":false,"steps":[{"tool":"m__type_text","outcome":"done"},{"tool":"m__press_final","outcome":"unknown"}]}' },
  ]);
  r.noteApproved({ kind: undefined, connectorId: "mac", connectorName: "Mac", toolName: "delete" }, false);
  const dataDir = mkdtempSync(join(tmpdir(), "action-record-"));
  const store = new MemoryStore({ dataDir });
  try {
    const lifecycle = new ThreadLifecycle(store, new WriteGate(store, new RuleBasedScanner()));
    const thread = store.createThread();
    lifecycle.endTurn(thread, "s", [{ role: "user", content: "press Next" }, { role: "assistant", content: "Trying.", ...r.fields() }]);
    const { priorMessages } = await lifecycle.beginTurn({ type: "session_start", trigger: "user", thread_id: thread });
    const [line] = renderActionSection(priorMessages).split("\n").slice(2);
    const open = "(failed, or no answer came: look before you do it again)";
    expect(line).toBe(`- Your reply "Trying.": m__press ${open}, m__type_text (done), m__press_final ${open}, delete ${open}`);
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("renderActionSection names the shown facts a reply saved, and stays silent about one that is not shown", () => {
  const conversation: SessionMessage[] = [
    { role: "assistant", content: "Saved.", actions: [{ tool: "memory_remember", outcome: "done" }], savedFactIds: ["b", "gone", "a"] },
    { role: "assistant", content: "Kept.", actions: [{ tool: "memory_remember", outcome: "done" }], savedFactIds: ["gone"] },
  ];
  const lines = renderActionSection(conversation, new Map([[1, "a"], [2, "b"]])).split("\n").slice(2);
  expect(lines).toEqual([
    '- Your reply "Saved.": memory_remember (done), and what you saved then is fact 1, 2 in "What you remember about this user"',
    '- Your reply "Kept.": memory_remember (done)',
  ]);
});

test("renderActionSection cuts long replies and keeps the last 20", () => {
  const conversation: SessionMessage[] = Array.from({ length: 25 }, (_, i) => ({
    role: "assistant" as const,
    content: `${i} ${"x".repeat(80)}`,
    actions: [{ tool: "t", outcome: "done" as const }],
  }));
  const lines = renderActionSection(conversation).split("\n").slice(2);
  expect(lines).toHaveLength(20);
  expect(lines[0]).toStartWith(`- Your reply "5 ${"x".repeat(58)}…"`);
});

const DONE = (stop: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason: stop, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });

test("the reply carries every tool its turn ran, and a later turn shows them in the system prompt", async () => {
  const requests: ModelRequest[] = [];
  const rounds: ModelEvent[][] = [
    [{ type: "tool_call", call: { id: "t1", name: "open_project", input: {} } }, DONE("tool_use")],
    [{ type: "text", delta: "Could not open it." }, DONE("end")],
    [{ type: "text", delta: "No, it did not open." }, DONE("end")],
  ];
  let i = 0;
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone(req));
      for (const e of rounds[i++]!) yield e;
    },
  };
  const engineToolPort: EngineToolPort = {
    tools: () => [{ name: "open_project", description: "d", inputSchema: { type: "object" } }],
    handles: (n) => n === "open_project",
    call: async () => ({ content: '{"ok":false,"error":"no such project"}', summary: "Did it" }),
  };
  const provider = createLlmAgentProvider({ id: "llm", model, engineToolPort });
  const first = await provider.advance(undefined, { type: "session_start", trigger: "user", text: "open my blog", client_session_id: "c" });
  expect(first.ok).toBe(true);
  expect(first.nextState.messages.at(-1)).toEqual({
    role: "assistant",
    content: "Could not open it.",
    actions: [{ tool: "open_project", outcome: "failed", label: { kind: "tool", place: "Engine", summary: "Did it" } }],
  });
  await provider.advance(first.nextState, { type: "session_start", trigger: "user", text: "did it open?", client_session_id: "c" });
  expect(requests[2]!.system).toContain('- Your reply "Could not open it.": open_project (failed, nothing changed)');
});

test("a reply that ran no tool carries no actions", async () => {
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream() {
      yield { type: "text", delta: "Hi." };
      yield DONE("end");
    },
  };
  const r = await createLlmAgentProvider({ id: "llm", model }).advance(undefined, { type: "session_start", trigger: "user", text: "hi", client_session_id: "c" });
  expect(r.nextState.messages.at(-1)).toEqual({ role: "assistant", content: "Hi." });
});

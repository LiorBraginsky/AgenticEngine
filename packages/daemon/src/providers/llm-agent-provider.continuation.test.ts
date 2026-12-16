/**
 * The voice continuation gate (AdvanceHooks.turnKept): a spoken turn the user went on with is
 * taken back and merged into the next one. Its brain must not act on the half (no tool that
 * acts, no stored reply), and a final turn acts as before.
 */
import { expect, test } from "bun:test";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import type { ModelClient, ModelEvent } from "../models/types.js";
import type { ProviderInput, SessionMessage } from "./provider.js";
import type { EngineToolPort } from "./engine-tools.js";
import { PendingApprovals } from "../connectors/approvals.js";
import type { ApprovalGatePort, ConnectorToolPort } from "../connectors/connector-plane.js";

const START: Extract<ProviderInput, { type: "session_start" }> = { type: "session_start", trigger: "user", text: "Remind me tomorrow morning.", client_session_id: "c" };
const DONE = (stop: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason: stop, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });
const CALL = (id: string, name: string, input: unknown): ModelEvent => ({ type: "tool_call", call: { id, name, input } });
const TEXT = (t: string): ModelEvent => ({ type: "text", delta: t });
const PRIOR: SessionMessage[] = [
  { role: "user", content: "hi" },
  { role: "assistant", content: "Hello." },
];

function scriptedModel(rounds: ModelEvent[][]) {
  let i = 0;
  const client: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream() {
      for (const e of rounds[Math.min(i++, rounds.length - 1)]!) yield e;
    },
  };
  return client;
}

/** A reminder-like engine tool that records every call (an effect). */
function remindPort() {
  const calls: unknown[] = [];
  const port: EngineToolPort = {
    tools: () => [{ name: "remind", description: "d", inputSchema: { type: "object" } }],
    handles: (n) => n === "remind",
    call: async (_name, input) => {
      calls.push(input);
      return { content: '{"ok":true}' };
    },
  };
  return { port, calls };
}

/** A gate the test opens by hand, counting how often the provider asked. */
function gate() {
  let decide: (kept: boolean) => void = () => undefined;
  const p = new Promise<boolean>((r) => (decide = r));
  let asked = 0;
  return {
    turnKept: () => {
      asked++;
      return p;
    },
    decide: (kept: boolean) => decide(kept),
    asked: () => asked,
  };
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

test("taken back before its tool runs: the tool never acts, the turn ends cancelled and stores nothing", async () => {
  const { port, calls } = remindPort();
  const model = scriptedModel([[CALL("t1", "remind", { what: "?" }), DONE("tool_use")], [TEXT("Done."), DONE("end")]]);
  const g = gate();
  const done = createLlmAgentProvider({ id: "llm", model, engineToolPort: port }).advance(
    { phase: "done", session_id: "old", messages: PRIOR },
    START,
    { turnKept: g.turnKept },
  );
  await settle();
  expect(g.asked()).toBe(1);
  expect(calls).toEqual([]); // waits for the window
  g.decide(false);
  const r = await done;
  expect(calls).toEqual([]);
  expect(r.ok).toBe(true);
  expect(r.nextState.messages).toEqual(PRIOR); // the half is not in the thread
  expect(r.outbound.map((e) => e.type)).toEqual(["session_ack", "session_end"]);
  expect(r.outbound.at(-1)).toMatchObject({ type: "session_end", reason: "cancelled" });
  expect(r.ok && r.finalText).toBeUndefined();
});

test("a final turn: the tool acts once the window passed, and the reply is stored", async () => {
  const { port, calls } = remindPort();
  const model = scriptedModel([[CALL("t1", "remind", { what: "call mum" }), DONE("tool_use")], [TEXT("Done."), DONE("end")]]);
  const g = gate();
  const done = createLlmAgentProvider({ id: "llm", model, engineToolPort: port }).advance(undefined, START, { turnKept: g.turnKept });
  await settle();
  expect(calls).toEqual([]);
  g.decide(true);
  const r = await done;
  expect(calls).toEqual([{ what: "call mum" }]);
  expect(r.ok && r.finalText).toBe("Done.");
  expect(r.nextState.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  expect(g.asked()).toBe(1); // asked once per turn
});

test("a reply with no tools taken back: nothing is stored and no text is shown", async () => {
  const model = scriptedModel([[TEXT("What should I remind you about?"), DONE("end")]]);
  const r = await createLlmAgentProvider({ id: "llm", model }).advance({ phase: "done", session_id: "old", messages: PRIOR }, START, {
    turnKept: async () => false,
  });
  expect(r.ok).toBe(true);
  expect(r.nextState.messages).toEqual(PRIOR);
  expect(r.outbound.some((e) => e.type === "tool_call")).toBe(false);
});

test("the streamed reply text is closed (done) when a taken-back turn stops before its tool", async () => {
  const { port } = remindPort();
  const model = scriptedModel([[TEXT("Sure."), CALL("t1", "remind", {}), DONE("tool_use")]]);
  const events: string[] = [];
  await createLlmAgentProvider({ id: "llm", model, engineToolPort: port }).advance(undefined, START, {
    turnKept: async () => false,
    onReplyText: (ev) => events.push(ev.type),
  });
  expect(events.at(-1)).toBe("done");
});

test("no gate (a typed turn): acts at once, as before", async () => {
  const { port, calls } = remindPort();
  const model = scriptedModel([[CALL("t1", "remind", { what: "x" }), DONE("tool_use")], [TEXT("Done."), DONE("end")]]);
  const r = await createLlmAgentProvider({ id: "llm", model, engineToolPort: port }).advance(undefined, START);
  expect(calls).toHaveLength(1);
  expect(r.ok && r.finalText).toBe("Done.");
});

test("a spoken 'yes' to a shown approval card, then the user goes on: nothing runs and the card still waits", async () => {
  let runs = 0;
  const gate: ApprovalGatePort = {
    pending: new PendingApprovals(),
    run: async () => {
      runs++;
      return { ok: true, result: { content: [] } };
    },
  };
  const approval = gate.pending.create({ threadId: "th", connectorId: "mail", connectorName: "Mail", toolName: "send", arguments: {} });
  gate.pending.markShown(approval.id);
  const connectors: ConnectorToolPort = {
    hasEnabledConnectors: () => false,
    listTools: async () => [],
    callTool: async () => ({ content: [] }),
    readResource: async (_id, uri) => ({ contents: [{ uri, text: "" }] }),
    approvals: gate,
  };
  const model = scriptedModel([[TEXT("Sent."), DONE("end")]]);
  const provider = createLlmAgentProvider({ id: "llm", model, connectorToolPort: connectors });
  const r = await provider.advance(undefined, { ...START, text: "Yes" }, { threadId: "th", turnKept: async () => false });
  expect(runs).toBe(0);
  expect(r.ok && r.finalText).toBeUndefined();
  const left = gate.pending.forThread("th");
  expect(left.map((a) => a.id)).toEqual([approval.id]);
  expect(left[0]!.cardShownAt).toBeDefined(); // the merged turn can still answer it by voice
  // the merged turn, final: the answer is taken
  await provider.advance(undefined, { ...START, text: "Yes" }, { threadId: "th", turnKept: async () => true });
  expect(runs).toBe(1);
});

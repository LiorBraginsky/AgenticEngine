import { afterEach, test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/index.js";
import { MemoryStore } from "../memory/index.js";
import { WriteGate } from "../memory/index.js";
import { RuleBasedScanner } from "../memory/index.js";
import { MemoryActionPort } from "../memory/index.js";
import type { ProviderInput } from "./provider.js";

const START: Extract<ProviderInput, { type: "session_start" }> = { type: "session_start", trigger: "user", text: "remember I like tea", client_session_id: "c" };
const DONE = (stop: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason: stop, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });

function scriptedModel(rounds: ModelEvent[][], tools: boolean) {
  const requests: ModelRequest[] = [];
  let i = 0;
  const client: ModelClient = {
    ref: { provider: "some-other-vendor", model: "m" },
    capabilities: { tools, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone(req));
      for (const e of rounds[Math.min(i++, rounds.length - 1)]!) yield e;
    },
  };
  return { client, requests };
}

const openStores: MemoryStore[] = [];
afterEach(() => {
  for (const s of openStores.splice(0)) s.close();
});

function port() {
  const store = new MemoryStore({ dataDir: mkdtempSync(join(tmpdir(), "llm-agent-")) });
  openStores.push(store);
  const scanner = new RuleBasedScanner();
  return { store, port: new MemoryActionPort(store, new WriteGate(store, scanner), scanner) };
}

test("a non-Anthropic model with tools runs the memory-action loop end to end", async () => {
  const { port: p } = port();
  const { client, requests } = scriptedModel(
    [
      [{ type: "tool_call", call: { id: "t1", name: "memory_remember", input: { fact: "likes tea" } } }, DONE("tool_use")],
      [{ type: "text", delta: "Got " }, { type: "text", delta: "it." }, DONE("end")],
    ],
    true,
  );
  const provider = createLlmAgentProvider({ id: "llm", model: client, memoryActionPort: p });
  expect(provider.supportsMemoryActions).toBe(true);
  const r = await provider.advance({ phase: "done", session_id: "", messages: [], memoryActionSlice: { threadId: "t", ordinalMap: new Map() } }, START);
  expect(r.ok).toBe(true);
  if (r.ok) expect(r.finalText).toBe("Got it.");
  expect(requests).toHaveLength(2);
  expect(requests[0]!.tools?.map((t) => t.name)).toEqual(["memory_forget", "memory_remember"]);
  const last = requests[1]!.messages.at(-1)!;
  expect(last.role).toBe("tool");
  if (last.role === "tool") expect(JSON.parse(last.results[0]!.content)).toMatchObject({ ok: true, action: "remember" });
});

test("a model without tool support never gets tools, even with a port wired", async () => {
  const { port: p } = port();
  const { client, requests } = scriptedModel([[{ type: "text", delta: "hi" }, DONE("end")]], false);
  const provider = createLlmAgentProvider({ id: "llm", model: client, memoryActionPort: p });
  expect(provider.supportsMemoryActions).toBe(false);
  const r = await provider.advance(undefined, START);
  expect(r.ok).toBe(true);
  expect(requests[0]!.tools).toBeUndefined();
});

test("every turn gets its own session id, and its frames carry that id and the client's id", async () => {
  const { client } = scriptedModel([[{ type: "text", delta: "Hi." }, DONE("end")]], false);
  const provider = createLlmAgentProvider({ id: "llm", model: client });
  const turn = async (client_session_id: string): Promise<string> => {
    const r = await provider.advance({ phase: "done", session_id: "", messages: [] }, { ...START, client_session_id });
    const [ack] = r.outbound;
    expect(ack).toMatchObject({ type: "session_ack", client_session_id });
    const ids = new Set(r.outbound.map((e) => ("session_id" in e ? e.session_id : undefined)));
    expect([...ids]).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/)]);
    return String([...ids][0]);
  };
  expect(await turn("c-1")).not.toBe(await turn("c-2"));
});

test.each([
  ["auth", false, "key"],
  ["no_credit", false, "credit"],
  ["rate_limit", false, "busy"],
  ["unavailable", false, "unreachable"],
  ["unavailable", true, "local_unreachable"],
  ["bad_request", false, "refused"],
  ["too_long", false, "too_long"],
] as const)("a turn that failed with %s (local: %p) ends with the reason %s and none of the service's words", async (kind, local, reason) => {
  const { client } = scriptedModel([[{ type: "error", kind, detail: "words of the service" }]], false);
  const model: ModelClient = { ...client, ref: { ...client.ref, local } };
  const r = await createLlmAgentProvider({ id: "llm", model }).advance(undefined, START);
  expect(r.outbound.at(-1)).toMatchObject({ type: "session_end", reason });
  expect(JSON.stringify(r.outbound)).not.toContain("words of the service");
});

test("a model error becomes provider_failure with [session_ack, session_end{error}]", async () => {
  const { client } = scriptedModel([[{ type: "error", kind: "rate_limit", detail: "rate limited" }]], true);
  const r = await createLlmAgentProvider({ id: "llm", model: client }).advance(undefined, START);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toEqual({ kind: "provider_failure", detail: "rate limited" });
  expect(r.outbound.map((e) => e.type)).toEqual(["session_ack", "session_end"]);
});

test("remembered facts go to the system prompt as a numbered section, not as user messages", async () => {
  const { client, requests } = scriptedModel([[{ type: "text", delta: "Tea." }, DONE("end")]], false);
  const provider = createLlmAgentProvider({ id: "llm", model: client });
  const r = await provider.advance(
    {
      phase: "done",
      session_id: "",
      messages: [
        { role: "user", content: "[remembered] likes tea" },
        { role: "user", content: "earlier question" },
        { role: "assistant", content: "earlier answer" },
      ],
      rememberedCount: 1,
    },
    { ...START, text: "what do I like?" },
  );
  expect(r.ok).toBe(true);
  const req = requests[0]!;
  expect(req.system).toContain("## What you remember about this user");
  expect(req.system).toMatch(/\n1\. likes tea$/);
  expect(req.messages.map((m) => (m.role === "tool" ? "" : m.content))).toEqual([
    "earlier question",
    "earlier answer",
    "what do I like?",
  ]);
  if (r.ok) expect(r.nextState.messages[0]).toEqual({ role: "user", content: "[remembered] likes tea" });
});

test("lasting facts stand right after the fixed instructions, and the rest of the list goes on at the end with the next numbers", async () => {
  const { client, requests } = scriptedModel([[{ type: "text", delta: "Tea." }, DONE("end")]], false);
  const remembered = ["likes tea", "lives in Kyiv", "bought a boat"].map((f) => ({ role: "user" as const, content: `[remembered] ${f}` }));
  await createLlmAgentProvider({ id: "llm", model: client }).advance(
    { phase: "done", session_id: "", messages: remembered, rememberedCount: 3, lastingCount: 2 },
    { ...START, text: "what do I like?" },
  );
  const { system, fixedSystemChars, lastingSystemChars } = requests[0]!;
  const lasting = system.slice(fixedSystemChars, lastingSystemChars);
  expect(lasting).toStartWith("\n\n## What you remember about this user\n");
  expect(lasting).toEndWith("\n1. likes tea\n2. lives in Kyiv");
  expect(system.slice(lastingSystemChars)).toEndWith("\n3. bought a boat");
  expect(system.match(/⟦2⟧/g)).toHaveLength(1);
});

test("no remembered facts leaves the system prompt without a section", async () => {
  const { client, requests } = scriptedModel([[{ type: "text", delta: "Hi." }, DONE("end")]], false);
  const provider = createLlmAgentProvider({ id: "llm", model: client });
  await provider.advance(undefined, START);
  expect(requests[0]!.system).not.toContain("## What you remember about this user");
});

test("with an early channel the ack goes out before the model call and not again at the end", async () => {
  const order: string[] = [];
  const { client } = scriptedModel([[{ type: "text", delta: "Hi." }, DONE("end")]], false);
  const model: ModelClient = { ...client, stream: (req) => { order.push("model"); return client.stream(req); } };
  const provider = createLlmAgentProvider({ id: "llm", model });
  const r = await provider.advance(undefined, START, { emitEarly: (e) => order.push(e.type) });
  expect(order).toEqual(["session_ack", "model"]);
  expect(r.outbound.map((e) => e.type)).toEqual(["tool_call", "session_end"]);
});

test("with an early channel a failed turn still ends with session_end and no second ack", async () => {
  const { client } = scriptedModel([[{ type: "error", kind: "unavailable", detail: "down" }]], false);
  const provider = createLlmAgentProvider({ id: "llm", model: client });
  const early: string[] = [];
  const r = await provider.advance(undefined, START, { emitEarly: (e) => early.push(e.type) });
  expect(early).toEqual(["session_ack"]);
  expect(r.outbound.map((e) => e.type)).toEqual(["session_end"]);
});

test("without an early channel the ack stays first in the result (mock-compatible order)", async () => {
  const { client } = scriptedModel([[{ type: "text", delta: "Hi." }, DONE("end")]], false);
  const r = await createLlmAgentProvider({ id: "llm", model: client }).advance(undefined, START);
  expect(r.outbound.map((e) => e.type)).toEqual(["session_ack", "tool_call", "session_end"]);
});

test("onReplyText streams each round's text with round ends, then done (voice speaks early)", async () => {
  const { port: p } = port();
  const { client } = scriptedModel(
    [
      [{ type: "text", delta: "Let me " }, { type: "text", delta: "check." }, { type: "tool_call", call: { id: "t1", name: "memory_remember", input: { fact: "likes tea" } } }, DONE("tool_use")],
      [{ type: "text", delta: "Got " }, { type: "text", delta: "it." }, DONE("end")],
    ],
    true,
  );
  const events: unknown[] = [];
  const provider = createLlmAgentProvider({ id: "llm", model: client, memoryActionPort: p });
  const r = await provider.advance(
    { phase: "done", session_id: "", messages: [], memoryActionSlice: { threadId: "t", ordinalMap: new Map() } },
    START,
    { onReplyText: (ev) => events.push(ev) },
  );
  expect(r.ok).toBe(true);
  expect(events).toEqual([
    { type: "delta", text: "Let me " },
    { type: "delta", text: "check." },
    { type: "round_end", toolUse: true, tools: ["memory_remember"] },
    { type: "delta", text: "Got " },
    { type: "delta", text: "it." },
    { type: "round_end", toolUse: false },
    { type: "done" },
  ]);
});

test("onReplyText ends with done when the model fails", async () => {
  const { client } = scriptedModel([[{ type: "text", delta: "Hal" }, { type: "error", kind: "unavailable", detail: "x" }]], false);
  const events: unknown[] = [];
  const r = await createLlmAgentProvider({ id: "llm", model: client }).advance(undefined, START, { onReplyText: (ev) => events.push(ev) });
  expect(r.ok).toBe(false);
  expect(events).toEqual([{ type: "delta", text: "Hal" }, { type: "done" }]);
});

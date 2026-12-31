import { expect, spyOn, test } from "bun:test";
import { requestOfTurn } from "../../../../test-setup/turn-request.js";
import { type ModelClient, type ModelEvent, type ModelRequest, REMOTE_BUDGET_CHARS } from "../models/index.js";
import { leftOut, OLDER_HIDDEN } from "./history-cut.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import type { ProviderSessionState, SessionMessage } from "./provider.js";

const DONE: ModelEvent = { type: "done", stopReason: "end", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } };

const saidIn = (req: ModelRequest): string[] => req.messages.map((m) => (m.role === "tool" ? "" : m.content));

function modelWithRoomFor(chars: number, local = false, before: ModelEvent[] = []) {
  const requests: ModelRequest[] = [];
  const answered: ModelRequest[] = [];
  const client: ModelClient = {
    ref: { provider: "fake", model: "m", ...(local ? { local } : {}) },
    capabilities: { tools: false, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone(req));
      if (saidIn(req).join("").length > chars) {
        yield* before;
        yield { type: "error", kind: "too_long", detail: "too long" };
      } else {
        answered.push(structuredClone(req));
        yield { type: "text", delta: "Hello." };
        yield DONE;
      }
    },
  };
  return { requests, answered, provider: createLlmAgentProvider({ id: "llm", model: client }) };
}

const start = (text: string) => ({ type: "session_start" as const, trigger: "user" as const, text, client_session_id: "c" });
const state = (messages: SessionMessage[]): ProviderSessionState => ({ phase: "done", session_id: "", messages });
const chat = (turns: number, chars: number): SessionMessage[] =>
  Array.from({ length: turns * 2 }, (_, i) => ({ role: i % 2 === 0 ? "user" : "assistant", content: `${i}:`.padEnd(chars, "x") }) as const);

test("a message too long for the model ends its own turn with that reason, and the next messages are answered", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { provider, requests, answered } = modelWithRoomFor(70_000);
    const paste = "p".repeat(80_000);
    const failed = await provider.advance(state(chat(1, 10)), start(paste));
    expect(failed.ok).toBe(false);
    expect(failed.outbound.at(-1)).toMatchObject({ type: "session_end", reason: "too_long" });
    expect(failed.nextState.messages.at(-1)).toEqual({ role: "user", content: paste });

    const next = await provider.advance(failed.nextState, start("hi"));
    expect(next.ok).toBe(true);
    const joined = `${leftOut(80_000)}\n\nhi`;
    expect(saidIn(requestOfTurn(answered, joined))).toEqual([...chat(1, 10).map((m) => m.content), joined]);
    expect(next.nextState.messages).toHaveLength(5);
    expect(next.nextState.messages[2]!.content).toBe(paste);

    const before = requests.length;
    expect((await provider.advance(next.nextState, start("and now?"))).ok).toBe(true);
    expect(requests.length - before).toBe(1);
  } finally {
    quiet.mockRestore();
  }
});

test("a long conversation is retried with its newest part, and all of it stays stored", async () => {
  const { provider, requests, answered } = modelWithRoomFor(30_000);
  const old = chat(25, 1_000);
  const r = await provider.advance(state(old), start("hi"));
  expect(r.ok).toBe(true);
  expect(r.nextState.messages.slice(0, 50)).toEqual(old);
  const said = saidIn(requestOfTurn(answered, "hi"));
  expect(said[0]).toBe(OLDER_HIDDEN);
  expect(said.slice(1)).toEqual([...old.slice(-25).map((m) => m.content), "hi"]);
  expect(requests).toHaveLength(2);
});

test("a conversation larger than the budget is cut before it is sent, and sooner for a model on this computer", async () => {
  const remote = modelWithRoomFor(Infinity);
  await remote.provider.advance(state(chat(25, 10_000)), start("hi"));
  expect(remote.requests).toHaveLength(1);
  expect(saidIn(remote.requests[0]!).join("").length).toBeLessThan(REMOTE_BUDGET_CHARS + 200);
  const local = modelWithRoomFor(Infinity, true);
  await local.provider.advance(state(chat(25, 1_000)), start("hi"));
  const said = saidIn(local.requests[0]!);
  expect(said).toHaveLength(25);
  expect(said[0]).toStartWith(OLDER_HIDDEN);
});

test("what the model remembers and what it did are still told in full when the conversation is cut", async () => {
  const { provider, answered } = modelWithRoomFor(5_000);
  const conversation = chat(10, 1_000);
  conversation[1] = { role: "assistant", content: "Saved it.", actions: [{ tool: "memory_remember", outcome: "done" }], savedFactIds: ["f2"] };
  const r = await provider.advance(
    {
      ...state([{ role: "user", content: "[remembered] 1. likes tea" }, { role: "user", content: "[remembered] 2. lives in Oslo" }, ...conversation]),
      rememberedCount: 2,
      memoryActionSlice: { threadId: "t", ordinalMap: new Map([[1, "f1"], [2, "f2"]]) },
    },
    start("hi"),
  );
  expect(r.ok).toBe(true);
  const { system, messages } = requestOfTurn(answered, "hi");
  expect(messages.some((m) => m.role !== "tool" && m.content === "Saved it.")).toBe(false);
  expect(system).toContain('- Your reply "Saved it.": memory_remember (done), and what you saved then is fact 2');
  expect(system).toContain("1. likes tea\n2. lives in Oslo");
});

test("a turn that was too long because of its own text leaves the next short turns their whole conversation", async () => {
  const { provider, requests } = modelWithRoomFor(85_000);
  const old = chat(25, 1_000);
  await provider.advance(state(old), start("p".repeat(80_000)));
  await provider.advance(state(old), start("p".repeat(40_000)));
  requests.length = 0;
  await provider.advance(state(old), start("hi"));
  expect(requests.map(saidIn)).toEqual([[...old.map((m) => m.content), "hi"]]);
});

test("after a cut the talk gets its room back step by step, without a refused request each time", async () => {
  const { provider, requests, answered } = modelWithRoomFor(90_000);
  const old = chat(50, 1_000);
  for (let i = 0; i < 12; i++) await provider.advance(state(old), start("hi"));
  expect(saidIn(answered[0]!).length).toBeLessThan(55);
  expect(saidIn(answered.at(-1)!).length).toBeGreaterThan(70);
  expect(requests.length).toBeLessThan(15);
});

test("a talk that never fits asks the model a few times, not many", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { provider, requests } = modelWithRoomFor(1);
    const r = await provider.advance(state(chat(200, 1_000)), start("hi"));
    expect(r.outbound.at(-1)).toMatchObject({ reason: "too_long" });
    expect(requests.length).toBeLessThanOrEqual(5);
  } finally {
    quiet.mockRestore();
  }
});

test("a request that failed after the person began to hear the answer is not sent again", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { provider, requests } = modelWithRoomFor(1_000, false, [{ type: "text", delta: "Part one." }]);
    const heard: string[] = [];
    const r = await provider.advance(state(chat(5, 1_000)), start("hi"), { onReplyText: (ev) => { if (ev.type === "delta") heard.push(ev.text); } });
    expect(r.ok).toBe(false);
    expect(heard).toEqual(["Part one."]);
    expect(requests).toHaveLength(1);
  } finally {
    quiet.mockRestore();
  }
});

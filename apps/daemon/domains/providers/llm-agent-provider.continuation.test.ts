import { expect, test } from "bun:test";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import type { ModelClient, ModelEvent } from "../models/index.js";
import type { ProviderInput, SessionMessage } from "./provider.js";
import type { EngineToolPort } from "./engine-tools.js";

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

function remindPort() {
  const calls: unknown[] = [];
  const port: EngineToolPort = {
    tools: () => [{ name: "remind", description: "d", inputSchema: { type: "object" } }],
    handles: (n) => n === "remind",
    call: async (_name, input) => {
      calls.push(input);
      return { content: '{"ok":true}', summary: "Did it" };
    },
  };
  return { port, calls };
}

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
  expect(calls).toEqual([]);
  g.decide(false);
  const r = await done;
  expect(calls).toEqual([]);
  expect(r.ok).toBe(true);
  expect(r.nextState.messages).toEqual(PRIOR);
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
  expect(g.asked()).toBe(1);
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

test("the person goes on while the model is still answering: that call is stopped at once, so the whole phrase does not wait for it", async () => {
  for (const ending of ["error event", "throw"] as const) {
    let stopped = false;
    const model: ModelClient = {
      ref: { provider: "fake", model: "m" },
      capabilities: { tools: true, streaming: true, promptCaching: false },
      async *stream(_req, signal) {
        yield TEXT("Half an");
        await new Promise<void>((r) => signal?.addEventListener("abort", () => r(), { once: true }));
        stopped = true;
        if (ending === "throw") throw new Error("aborted");
        yield { type: "error", kind: "unavailable", detail: "request aborted" };
      },
    };
    const g = gate();
    const events: string[] = [];
    const done = createLlmAgentProvider({ id: "llm", model }).advance({ phase: "done", session_id: "old", messages: PRIOR }, START, {
      turnKept: g.turnKept,
      onReplyText: (ev) => events.push(ev.type),
    });
    await settle();
    expect(stopped).toBe(false);
    g.decide(false);
    const r = await done;
    expect(stopped).toBe(true);
    expect(r.ok).toBe(true);
    expect(r.nextState.messages).toEqual(PRIOR);
    expect(r.outbound.at(-1)).toMatchObject({ type: "session_end", reason: "cancelled" });
    expect(events.at(-1)).toBe("done");
  }
});

test("a tool that only reads starts before the window ends, and its answer is spoken; one that changes something still waits", async () => {
  const calls: string[] = [];
  const port: EngineToolPort = {
    tools: () => ["look", "remind"].map((name) => ({ name, description: "d", inputSchema: { type: "object" } })),
    handles: (n) => n === "look" || n === "remind",
    onlyReads: (n) => n === "look",
    call: async (name) => {
      calls.push(name);
      return { content: '{"ok":true}', summary: "Did it" };
    },
  };
  const model = scriptedModel([
    [CALL("a", "look", {}), DONE("tool_use")],
    [TEXT("Here it is."), CALL("b", "look", {}), CALL("c", "remind", {}), DONE("tool_use")],
    [TEXT("Done."), DONE("end")],
  ]);
  const g = gate();
  const said: string[] = [];
  const done = createLlmAgentProvider({ id: "llm", model, engineToolPort: port }).advance(undefined, START, {
    turnKept: g.turnKept,
    onReplyText: (ev) => ev.type === "delta" && said.push(ev.text),
  });
  await settle();
  expect(calls).toStrictEqual(["look"]);
  expect(said).toStrictEqual(["Here it is."]);
  g.decide(true);
  expect((await done).ok).toBe(true);
  expect(calls).toStrictEqual(["look", "look", "remind"]);
});

test("the person goes on while a tool that only reads is still at work: the turn ends at once and what it found is dropped", async () => {
  let find: (r: { content: string; summary: string; untrusted: boolean }) => void = () => undefined;
  const port: EngineToolPort = {
    tools: () => [{ name: "look", description: "d", inputSchema: { type: "object" } }],
    handles: (n) => n === "look",
    onlyReads: () => true,
    call: () => new Promise((r) => (find = r)),
  };
  let asked = 0;
  const model: ModelClient = {
    ...scriptedModel([]),
    async *stream() {
      asked++;
      yield CALL("a", "look", {});
      yield DONE("tool_use");
    },
  };
  const g = gate();
  const events: string[] = [];
  const done = createLlmAgentProvider({ id: "llm", model, engineToolPort: port }).advance({ phase: "done", session_id: "old", messages: PRIOR }, START, {
    turnKept: g.turnKept,
    onReplyText: (ev) => events.push(ev.type),
  });
  await settle();
  g.decide(false);
  const r = await done;
  find({ content: "late", summary: "Did it", untrusted: true });
  await settle();
  expect(asked).toBe(1);
  expect(r.nextState.messages).toStrictEqual(PRIOR);
  expect(r.outbound.at(-1)).toMatchObject({ type: "session_end", reason: "cancelled" });
  expect(events.at(-1)).toBe("done");
});

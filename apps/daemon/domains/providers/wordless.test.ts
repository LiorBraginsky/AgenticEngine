import { describe, expect, test } from "bun:test";
import type { ModelClient, ModelEvent, ModelMessage } from "../models/index.js";
import { PendingApprovals, Work, type ConnectorToolPort } from "../connectors/index.js";
import type { EngineToolPort } from "./engine-tools.js";
import { createLlmAgentProvider, EMPTY_REPLY_FALLBACK_TEXT } from "./llm-agent-provider.js";

const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const say = (...deltas: string[]): ModelEvent[] => [...deltas.map((delta): ModelEvent => ({ type: "text", delta })), { type: "done", stopReason: "end", usage }];
const down: ModelEvent[] = [{ type: "error", kind: "rate_limit", detail: "slow down" }];
const callTool: ModelEvent[] = [{ type: "tool_call", call: { id: "t1", name: "add_language", input: { language: "pl" } } }, { type: "done", stopReason: "tool_use", usage }];

async function turn(...script: ModelEvent[][]) {
  const asked: ModelMessage[][] = [];
  const spoken: string[] = [];
  const called: unknown[] = [];
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      asked.push(structuredClone(req.messages));
      yield* script.shift() ?? say("(asked too often)");
    },
  };
  const engineToolPort: EngineToolPort = {
    tools: () => [{ name: "add_language", description: "d", inputSchema: { type: "object" } }],
    handles: (name) => name === "add_language",
    call: async (_name, input) => (called.push(input), { content: '{"ok":true}', summary: "Did it" }),
  };
  const result = await createLlmAgentProvider({ id: "llm", model, engineToolPort }).advance(
    undefined,
    { type: "session_start", trigger: "user", text: "add Polish", client_session_id: "c" },
    { onReplyText: (ev) => { if (ev.type === "delta") spoken.push(ev.text); } },
  );
  if (!result.ok) throw new Error("the turn failed");
  return { text: result.finalText, kept: result.nextState.messages.map((m) => m.content), roles: asked.map((messages) => messages.map((m) => m.role)), asked, spoken: spoken.join(""), called };
}

for (const wordless of [say(), say("0"), say("⟦0⟧"), say("⟦", "0", "⟧"), say(" ", "0", "\n")]) {
  const shown = JSON.stringify(wordless.flatMap((ev) => (ev.type === "text" ? [ev.delta] : [])).join(""));
  test(`a reply with no words, ${shown}, is not spoken: the model is asked again and does the work`, async () => {
    const t = await turn(wordless, callTool, say("The window is open."));
    expect(t.called).toEqual([{ language: "pl" }]);
    expect(t.text).toBe("The window is open.");
    expect(t.spoken).toBe("The window is open.");
    expect(t.kept).toEqual(["add Polish", "The window is open."]);
  });
}

test("a zero that was the whole answer is given after one more ask", async () => {
  const t = await turn(say("0"), say("0"));
  expect(t.text).toBe("0");
  expect(t.spoken).toBe("0");
  expect(t.asked).toHaveLength(2);
});

test("a model that never finds words is asked again only once", async () => {
  const t = await turn(say(), say());
  expect(t.text).toBe(EMPTY_REPLY_FALLBACK_TEXT);
  expect(t.asked).toHaveLength(2);
});

for (const answer of [["4"], ["14", ":", "35"], ["0", ".5"], ["0", " degrees", " now."], ["👍"], ["Привіт."]]) {
  test(`the answer ${JSON.stringify(answer.join(""))} is spoken whole and costs no second ask`, async () => {
    const t = await turn(say(...answer));
    expect(t.spoken).toBe(answer.join(""));
    expect(t.asked).toHaveLength(1);
  });
}

test("when the second ask fails, the turn ends with the first reply instead of being lost", async () => {
  const number = await turn(say("0"), down);
  expect([number.text, number.spoken]).toEqual(["0", "0"]);

  const afterWork = await turn(callTool, say(), down);
  expect(afterWork.called).toHaveLength(1);
  expect(afterWork.text).toBe(EMPTY_REPLY_FALLBACK_TEXT);
});

test("the second ask keeps user and assistant in turns, and after a tool it asks for words only", async () => {
  const first = await turn(say(), say("Hello."));
  expect(first.roles[1]).toEqual(["user", "assistant", "user"]);
  expect(first.asked[1]!.at(-1)).toMatchObject({ content: expect.stringContaining("call the tool it needs") });

  const afterWork = await turn(callTool, say(), say("The window is open."));
  expect(afterWork.roles[2]).toEqual(["user", "assistant", "tool", "assistant", "user"]);
  expect(afterWork.asked[2]!.at(-1)).toMatchObject({ content: expect.stringContaining("do not repeat a call") });
});

test("a second ask that fails after the person heard a part does not add the zero to it", async () => {
  const t = await turn(say("0"), [{ type: "text", delta: "Opening the" }, ...down]);
  expect(t.spoken).toBe("Opening the");
  expect(t.text).toBe(EMPTY_REPLY_FALLBACK_TEXT);
});

test("an error later in the turn, after the second ask worked, is reported and not covered by the first reply", async () => {
  await expect(turn(say("0"), callTool, down)).rejects.toThrow("the turn failed");
});

test("after a spoken yes to an approval the second ask does not invite the same call again", async () => {
  const pending = new PendingApprovals();
  const card = pending.create({ threadId: "th", connectorId: "mail", connectorName: "Mail", toolName: "send", arguments: {} });
  pending.markShown(card.id);
  const connectorToolPort: ConnectorToolPort = {
    hasEnabledConnectors: () => false,
    listTools: async () => [],
    callTool: async () => ({ content: [] }),
    readResource: async () => ({ contents: [] }),
    approvals: { pending, work: new Work(), takeAnswered: () => undefined, run: async () => ({ ok: true, result: { content: [{ type: "text", text: "sent" }] } }) },
  };
  const script = [say("yes"), say(), say("Sent.")];
  let last: ModelMessage | undefined;
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      last = req.messages.at(-1);
      yield* script.shift()!;
    },
  };
  await createLlmAgentProvider({ id: "llm", model, connectorToolPort }).advance(undefined, { type: "session_start", trigger: "user", text: "yes", client_session_id: "c" }, { threadId: "th" });
  expect(script).toHaveLength(0);
  expect(last).toMatchObject({ content: expect.stringContaining("do not repeat a call") });
});

describe("a message that needs a tool the model did not call", () => {
  const CLAIM = "I opened the window.";
  async function claimed(...script: ModelEvent[][]) {
    const seen: { system: string; last: unknown }[] = [];
    const spoken: string[] = [];
    let open = false;
    const model: ModelClient = {
      ref: { provider: "fake", model: "m" },
      capabilities: { tools: true, streaming: true, promptCaching: false },
      async *stream(req) {
        seen.push({ system: req.system, last: req.messages.at(-1)?.role === "user" ? (req.messages.at(-1) as { content: string }).content : undefined });
        yield* script.shift() ?? say("(asked too often)");
      },
    };
    const engineToolPort: EngineToolPort = {
      tools: () => ["add_language", "look"].map((name) => ({ name, description: "d", inputSchema: { type: "object" } })),
      handles: () => true,
      call: async (name) => ((open ||= name === "add_language"), { content: '{"ok":true}', summary: "Did it" }),
      notDone: (said, called) => (said === "add Polish" && !called.includes("add_language") && !open ? "NO WINDOW IS OPEN." : undefined),
    };
    const r = await createLlmAgentProvider({ id: "llm", model, engineToolPort }).advance(
      undefined,
      { type: "session_start", trigger: "user", text: "add Polish", client_session_id: "c" },
      { onReplyText: (ev) => { if (ev.type === "delta") spoken.push(ev.text); } },
    );
    return { text: r.ok ? r.finalText : undefined, spoken: spoken.join(""), seen, open };
  }

  test("a claim made without the call is not spoken: the model is told so and makes the call", async () => {
    const t = await claimed(say("I opened ", "the window."), callTool, say("The window waits for you."));
    expect(t.open).toBe(true);
    expect([t.text, t.spoken]).toEqual(["The window waits for you.", "The window waits for you."]);
    expect(t.seen[0]!.system).toContain("NO WINDOW IS OPEN.");
    expect(t.seen[1]!.last).toContain("NO WINDOW IS OPEN.");
    expect(t.seen[1]!.last).toContain("Do not repeat a call that already ran.");
  });

  test("the call made at once costs no extra ask", async () => {
    const t = await claimed(callTool, say("The window waits for you."));
    expect(t.seen).toHaveLength(2);
    expect(t.spoken).toBe("The window waits for you.");
  });

  test("a reply that stands after the check is spoken once, also when the check fails", async () => {
    for (const second of [say(CLAIM), down]) {
      const t = await claimed(say(CLAIM), second);
      expect([t.text, t.spoken, t.seen.length]).toEqual([CLAIM, CLAIM, 2]);
    }
  });

  test("a good first reply is kept when the second is empty or breaks off", async () => {
    for (const second of [say(), say("0"), [{ type: "text", delta: "I op" } as ModelEvent, ...down]]) {
      expect((await claimed(say(CLAIM), second)).text).toBe(CLAIM);
    }
    expect((await claimed(say(CLAIM), say())).spoken).toBe(CLAIM);
  });

  test("another tool that ran first does not excuse the claim", async () => {
    const look: ModelEvent[] = [{ type: "tool_call", call: { id: "t0", name: "look", input: {} } }, { type: "done", stopReason: "tool_use", usage }];
    const t = await claimed(look, say(CLAIM), callTool, say("The window waits for you."));
    expect([t.open, t.spoken]).toEqual([true, "The window waits for you."]);
  });
});

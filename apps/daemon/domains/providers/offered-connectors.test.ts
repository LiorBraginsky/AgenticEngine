import { expect, spyOn, test } from "bun:test";
import { requestOfTurn } from "../../../../test-setup/turn-request.js";
import type { ConnectorToolPort, ConnectorToolSet } from "../connectors/index.js";
import type { ModelClient, ModelErrorKind, ModelEvent, ModelRequest } from "../models/index.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import type { ProviderResult } from "./provider.js";

const DONE: ModelEvent = { type: "done", stopReason: "end", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } };
const start = (text: string) => ({ type: "session_start" as const, trigger: "user" as const, text, client_session_id: "c" });

function connector(id: string, name: string, tools: string[], description = "Does it"): ConnectorToolSet {
  return { connectorId: id, connectorName: name, tools: tools.map((t) => ({ name: t, description, inputSchema: { type: "object" }, readOnly: true, modelVisible: true, policy: "auto" as const })) };
}

function engine(sets: ConnectorToolSet[], over: { refuses?: (req: ModelRequest) => ModelErrorKind | undefined; local?: boolean; calls?: (req: ModelRequest) => string | undefined } = {}) {
  const requests: ModelRequest[] = [];
  const port: ConnectorToolPort = {
    hasEnabledConnectors: () => true,
    listTools: () => Promise.resolve(sets),
    callTool: () => (over.calls ? Promise.resolve({ content: [{ type: "text", text: "ok" }] }) : Promise.reject(new Error("no call expected"))),
    readResource: () => Promise.reject(new Error("no read expected")),
  };
  const model: ModelClient = {
    ref: { provider: "fake", model: "m", ...(over.local ? { local: true } : {}) },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone(req));
      const kind = over.refuses?.(req);
      if (kind !== undefined) yield { type: "error", kind, detail: "refused" };
      else if (over.calls?.(req) !== undefined) {
        yield { type: "tool_call", call: { id: "1", name: over.calls(req)!, input: {} } };
        yield { ...DONE, stopReason: "tool_use" };
      } else {
        yield { type: "text", delta: "Hello." };
        yield DONE;
      }
    },
  };
  const provider = createLlmAgentProvider({ id: "llm", model, connectorToolPort: port });
  return { requests, ask: (text: string, before?: Pick<ProviderResult, "nextState">) => provider.advance(before?.nextState, start(text)) };
}

const answerOf = (r: ProviderResult): string | undefined => (r.ok ? r.finalText : undefined);
const names = (req: ModelRequest | undefined): string[] => (req?.tools ?? []).map((t) => t.name);

test("a service that refuses the connectors' tools still answers, and the person reads which were left out", async () => {
  const sets = [connector("notes", "Notes", ["list"]), connector("drive", "Drive", ["find"])];
  const { requests, ask } = engine(sets, { refuses: (req) => (names(req).includes("drive__find") ? "bad_request" : undefined) });
  const first = await ask("hi");
  expect(answerOf(first)).toBe("Hello.\n\nI answered without these connectors: Notes, Drive. The model didn't accept their tools. Turning one of them off in Settings → Connectors can help.");
  expect(requests.map(names)).toEqual([["notes__list", "drive__find"], []]);
  expect(requests[1]!.system).toContain("You have no tools of these connectors now: Notes, Drive.");

  const second = await ask("and now?", first);
  expect(answerOf(second)).toBe("Hello.");
  expect(requests).toHaveLength(3);
  expect(requests[2]!.system).toContain("You have no tools of these connectors now: Notes, Drive.");

  sets.pop();
  await ask("again", second);
  expect(names(requests[3])).toEqual(["notes__list"]);
  expect(requests[3]!.system).not.toContain("You have no tools of these connectors");
});

test("a request refused for another reason is repeated once and ends with that reason, blaming no connector", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { requests, ask } = engine([connector("notes", "Notes", ["list"])], { refuses: () => "bad_request" });
    const failed = await ask("hi");
    expect(failed.outbound.at(-1)).toMatchObject({ type: "session_end", reason: "refused" });
    expect(requests).toHaveLength(2);
    await ask("hi", failed);
    expect(names(requests[2])).toEqual(["notes__list"]);
  } finally {
    quiet.mockRestore();
  }
});

test("a connector with thousands of tools leaves room: the ones the person means come first, and the model is told of the rest", async () => {
  const many = connector("big", "Big", Array.from({ length: 3_000 }, (_, i) => `thing_${i}`));
  const { requests, ask } = engine([many, connector("mail", "Mail", ["send_letter"])]);
  await ask("Send a letter to Anna");
  const sent = names(requests[0]);
  expect(sent).toHaveLength(100);
  expect(sent).toContain("mail__send_letter");
  expect(requests[0]!.system).toContain("The connected services have more tools than you see here: big__thing_99,");
});

test("very large tool descriptions are bounded by size, sooner for a model on this computer", async () => {
  const wordy = [connector("wordy", "Wordy", Array.from({ length: 90 }, (_, i) => `tool_${i}`), "x".repeat(2_000))];
  const size = async (local: boolean): Promise<number> => {
    const { requests, ask } = engine(wordy, { local });
    await ask("hi");
    return JSON.stringify(requests[0]!.tools).length;
  };
  const remote = await size(false);
  expect(remote).toBeGreaterThan(50_000);
  expect(remote).toBeLessThan(101_000);
  expect(await size(true)).toBeLessThan(6_100);
});

test("one paste that is too long together with the tools leaves them out of that turn only, and keeps the conversation", async () => {
  const sizeOf = (req: ModelRequest): number => JSON.stringify([req.messages, req.tools ?? []]).length;
  const wordy = connector("wordy", "Wordy", Array.from({ length: 40 }, (_, i) => `tool_${i}`), "x".repeat(1_000));
  const { requests, ask } = engine([wordy], { refuses: (req) => (sizeOf(req) > 60_000 ? "too_long" : undefined) });
  const before = await ask("remember the blue door");
  const pasted = await ask("p".repeat(30_000), before);
  expect(answerOf(pasted)).toBe("Hello.\n\nI answered without these connectors: Wordy. Together with your message they were too long for the model. A shorter message can help.");
  expect(requests).toHaveLength(3);
  expect(JSON.stringify(requests[2]!.messages)).toContain("the blue door");
  expect(requests[2]!.system).toContain("in this turn: Wordy.");

  const next = await ask("hi", before);
  expect(answerOf(next)).toBe("Hello.");
  expect(names(requests[3])).toHaveLength(40);
});

test("after a refusal of more tools than fit, other words bring neither a second refused request nor a second notice", async () => {
  const many = connector("big", "Big", Array.from({ length: 150 }, (_, i) => `thing_${i}`));
  const { requests, ask } = engine([many], { refuses: (req) => (names(req).length > 0 ? "bad_request" : undefined) });
  let last = await ask("do thing_140");
  for (const words of ["do thing_149", "do thing_120"]) {
    last = await ask(words, last);
    expect(answerOf(last)).toBe("Hello.");
  }
  expect(requests).toHaveLength(4);
});

test("a small connector keeps its place next to a big one, whatever the person's words, and each service with hidden tools is named", async () => {
  const big = connector("big", "Big", Array.from({ length: 150 }, (_, i) => `thing_${i}`));
  const wide = connector("wide", "Wide", Array.from({ length: 150 }, (_, i) => `part_${i}`));
  const { requests, ask } = engine([big, wide, connector("mail", "Mail", ["send_letter"])]);
  await ask("Schick Anna bitte einen Brief");
  await ask("Show every thing and Mail it");
  for (const req of requests) {
    expect(names(req)).toHaveLength(100);
    expect(names(req)).toContain("mail__send_letter");
    expect(req.system).toContain("more, of these services: big, wide.");
  }
});

test("a tool used earlier in the talk stays offered when the words no longer name it", async () => {
  const many = connector("big", "Big", Array.from({ length: 150 }, (_, i) => `thing_${i}`));
  const { requests, ask } = engine([many], { calls: (req) => (JSON.stringify(req.messages.at(-1)).includes("start") ? "big__thing_149" : undefined) });
  let last = await ask("start thing_149");
  for (const words of ["thanks", "good", "and again"]) last = await ask(words, last);
  expect(names(requestOfTurn(requests, "and again"))).toContain("big__thing_149");
});

test("a request refused after a tool has run is not sent again without the tools", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { requests, ask } = engine([connector("notes", "Notes", ["list"])], {
      calls: (req) => (req.messages.at(-1)!.role === "user" ? "notes__list" : undefined),
      refuses: (req) => (req.messages.at(-1)!.role === "tool" ? "bad_request" : undefined),
    });
    expect((await ask("hi")).outbound.at(-1)).toMatchObject({ reason: "refused" });
    expect(requests).toHaveLength(2);
  } finally {
    quiet.mockRestore();
  }
});

test.each([
  { tools: 40, talk: 20_000, words: 10, room: 45_000 },
  { tools: 10, talk: 13_000, words: 30_000, room: 48_000 },
])("connector tools go before the conversation is given up: %o", async ({ tools, talk, words, room }) => {
  const sizeOf = (req: ModelRequest): number => JSON.stringify([req.messages, req.tools ?? []]).length;
  const wordy = connector("wordy", "Wordy", Array.from({ length: tools }, (_, i) => `tool_${i}`), "x".repeat(1_000));
  const { requests, ask } = engine([wordy], { refuses: (req) => (sizeOf(req) > room ? "too_long" : undefined) });
  const old = "o".repeat(talk);
  const before: Pick<ProviderResult, "nextState"> = { nextState: { phase: "done", session_id: "", messages: [{ role: "user", content: old }, { role: "assistant", content: "ok" }] } };
  expect((await ask("w".repeat(words), before)).ok).toBe(true);
  expect(requests).toHaveLength(2);
  expect(requests[1]!.messages[0]).toEqual({ role: "user", content: old });
});

test("the tools of a connector that works as a whole are offered all together or not at all", async () => {
  const mac = { ...connector("mac", "Control this Mac", ["read_window", "press", "type_text", "press_final"], "x".repeat(1_900)), wholeWork: { ask: "Let Engine control this Mac?", note: "" } };
  const { requests, ask } = engine([mac, connector("big", "Big", Array.from({ length: 20 }, (_, i) => `do_${i}`), "y".repeat(1_500))], { local: true });
  await ask("press the button");
  expect(requests[0]!.tools!.map((t) => t.name).filter((n) => n.startsWith("mac__"))).toStrictEqual(["mac__read_window", "mac__press", "mac__type_text", "mac__press_final"]);
});

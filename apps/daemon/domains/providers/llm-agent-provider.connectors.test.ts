import { WORK_INTERRUPTED_TEXT } from "./unsaid.js";
import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnvelope } from "@agentic/protocol";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/index.js";
import type { ProviderInput } from "./provider.js";
import type { ApprovalGatePort, ConnectorToolPort, ConnectorToolSet } from "../connectors/index.js";
import { CONNECTOR_CALLS_MAX_PER_TURN, CONNECTOR_TURN_BUDGET_MS } from "../connectors/index.js";
import { PendingApprovals, Work } from "../connectors/index.js";
import { MEMORY_ACTIONS_MAX_PER_TURN, MEMORY_SEARCH_MAX_PER_TURN, MemoryActionPort } from "../memory/index.js";
import { MemoryStore } from "../memory/index.js";
import { WriteGate } from "../memory/index.js";
import { RuleBasedScanner } from "../memory/index.js";

const START: Extract<ProviderInput, { type: "session_start" }> = { type: "session_start", trigger: "user", text: "weather?", client_session_id: "c" };
const DONE = (stop: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason: stop, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });
const CALL = (id: string, name: string, input: unknown): ModelEvent => ({ type: "tool_call", call: { id, name, input } });
const TEXT = (t: string): ModelEvent => ({ type: "text", delta: t });

function cardAnswer(req: ModelRequest): ModelEvent[] | undefined {
  if (!req.system?.startsWith("Engine showed the user a card")) return undefined;
  const said = (JSON.parse(String((req.messages[0] as { content: string }).content)) as { user_said: string }).user_said;
  return [TEXT(/^(так|yes)$/i.test(said) ? "yes" : /^no$/i.test(said) ? "No." : "unclear"), DONE("end")];
}

function scriptedModel(rounds: ModelEvent[][], tools = true) {
  const requests: ModelRequest[] = [];
  let i = 0;
  const client: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools, streaming: true, promptCaching: false },
    async *stream(req) {
      const words = cardAnswer(req);
      if (words !== undefined) return yield* words;
      requests.push(structuredClone(req));
      for (const e of rounds[Math.min(i++, rounds.length - 1)]!) yield e;
    },
  };
  return { client, requests };
}

const SETS: ConnectorToolSet[] = [
  {
    connectorId: "wx",
    connectorName: "Weather",
    tools: [
      { name: "get", inputSchema: { type: "object" }, readOnly: true, modelVisible: true, policy: "auto", description: "Get weather" },
      { name: "delete", inputSchema: { type: "object" }, readOnly: false, modelVisible: true, policy: "ask" },
      { name: "dash", title: "Dash", inputSchema: { type: "object" }, readOnly: true, modelVisible: true, policy: "auto", appUri: "ui://wx/dash" },
    ],
  },
];

function fakePort(sets = SETS) {
  const calls: string[] = [];
  const port: ConnectorToolPort = {
    hasEnabledConnectors: () => sets.length > 0,
    listTools: async () => sets,
    callTool: async (_id, name) => {
      calls.push(name);
      return { content: [{ type: "text", text: `${name}: sunny` }] };
    },
    readResource: async (_id, uri) => ({ contents: [{ uri, mimeType: "text/html;profile=mcp-app", text: "<p>app</p>" }] }),
  };
  return { port, calls };
}

const openStores: MemoryStore[] = [];
afterEach(() => {
  for (const s of openStores.splice(0)) s.close();
});
function memoryPort(): MemoryActionPort {
  const store = new MemoryStore({ dataDir: mkdtempSync(join(tmpdir(), "llm-conn-")) });
  openStores.push(store);
  const scanner = new RuleBasedScanner();
  return new MemoryActionPort(store, new WriteGate(store, scanner), scanner);
}

test("connector tools are declared without a memory port, run, and come back wrapped as untrusted", async () => {
  const { port, calls } = fakePort();
  const { client, requests } = scriptedModel([[CALL("t1", "wx__get", { city: "Oslo" }), DONE("tool_use")], [TEXT("Sunny."), DONE("end")]]);
  const provider = createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: port });
  expect(provider.supportsMemoryActions).toBe(false);
  const r = await provider.advance(undefined, START);
  expect(r.ok).toBe(true);
  expect(requests[0]!.tools?.map((t) => t.name)).toEqual(["wx__get", "wx__delete", "wx__dash"]);
  expect(calls).toEqual(["get"]);
  const toolMsg = requests[1]!.messages.at(-1)!;
  expect(toolMsg.role).toBe("tool");
  if (toolMsg.role === "tool") {
    expect(JSON.parse(toolMsg.results[0]!.content)).toMatchObject({ ok: true, content: "get: sunny", note: expect.stringContaining("UNTRUSTED DATA from connector Weather") });
  }
  expect(r.outbound.map((e) => e.type)).toEqual(["session_ack", "tool_call", "session_end"]);
});

test("memory tools and connector tools are declared together", async () => {
  const { port } = fakePort();
  const { client, requests } = scriptedModel([[TEXT("hi"), DONE("end")]]);
  await createLlmAgentProvider({ id: "llm", model: client, memoryActionPort: memoryPort(), connectorToolPort: port }).advance(
    { phase: "done", session_id: "", messages: [], memoryActionSlice: { threadId: "t", ordinalMap: new Map() } },
    START,
  );
  expect(requests[0]!.tools?.map((t) => t.name)).toEqual(["memory_forget", "memory_remember", "wx__get", "wx__delete", "wx__dash"]);
});

test("an `ask` tool is refused with the Settings sentence and never runs", async () => {
  const { port, calls } = fakePort();
  const { client, requests } = scriptedModel([[CALL("t1", "wx__delete", {}), DONE("tool_use")], [TEXT("I can't yet."), DONE("end")]]);
  const r = await createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: port }).advance(undefined, START);
  expect(r.ok).toBe(true);
  expect(calls).toEqual([]);
  expect(requests[1]!.messages.at(-1)).toMatchObject({ role: "tool", results: [{ content: expect.stringContaining("Settings → Connectors") }] });
});

test("a model without tool support gets no connector tools and the port is never asked", async () => {
  let listed = false;
  const { port } = fakePort();
  const { client, requests } = scriptedModel([[TEXT("hi"), DONE("end")]], false);
  await createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: { ...port, listTools: async () => ((listed = true), SETS) } }).advance(undefined, START);
  expect(requests[0]!.tools).toBeUndefined();
  expect(listed).toBe(false);
});

test("no enabled connector and no memory port ⇒ no tools declared", async () => {
  const { port } = fakePort([]);
  const { client, requests } = scriptedModel([[TEXT("hi"), DONE("end")]]);
  await createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: port }).advance(undefined, START);
  expect(requests[0]!.tools).toBeUndefined();
  expect(requests[0]!.maxTokens).toBe(512);
});

test("an app-bearing call ⇒ outbound is session_ack, show_app, show_text, session_end — all valid envelopes", async () => {
  const { port } = fakePort();
  const { client } = scriptedModel([[CALL("t1", "wx__dash", { range: "week" }), DONE("tool_use")], [TEXT("Here it is."), DONE("end")]]);
  const r = await createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: port }).advance(undefined, START);
  expect(r.ok).toBe(true);
  const kinds = r.outbound.map((e) => (e.type === "tool_call" ? e.payload.tool : e.type));
  expect(kinds).toEqual(["session_ack", "show_app", "show_text", "session_end"]);
  for (const e of r.outbound) expect(parseEnvelope(e).kind).toBe("ok");
  const app = { connector_id: "wx", tool_name: "dash", title: "Dash", html: "<p>app</p>", tool_input: { range: "week" } };
  expect(r.outbound[1]).toMatchObject({ type: "tool_call", payload: { tool: "show_app", args: { app } } });
});

test("the round backstop grows by the connector call cap only when connector tools are declared", async () => {
  const { port, calls } = fakePort();
  const { client, requests } = scriptedModel([[CALL("t", "wx__get", {}), DONE("tool_use")]]);
  const r = await createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: port }).advance(undefined, START);
  expect(r.ok).toBe(true);
  const backstop = MEMORY_ACTIONS_MAX_PER_TURN + MEMORY_SEARCH_MAX_PER_TURN + CONNECTOR_CALLS_MAX_PER_TURN;
  expect(requests).toHaveLength(backstop + 1);
  expect(requests.findIndex((r) => r.toolChoice === "none")).toBe(backstop);
  expect(calls).toHaveLength(CONNECTOR_CALLS_MAX_PER_TURN);
});

test("(B) connector calls of one round run concurrently; memory calls stay sequential; results keep call order", async () => {
  const started: string[] = [];
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const port: ConnectorToolPort = {
    hasEnabledConnectors: () => true,
    listTools: async () => SETS,
    callTool: async (_id, name, args) => {
      started.push(name);
      if (started.length === 2) open();
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([gate, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("not concurrent")), 2000); })]);
      clearTimeout(timer);
      return { content: [{ type: "text", text: `${name}:${String(args["city"] ?? "")}` }] };
    },
    readResource: async () => ({ contents: [] }),
  };
  const { client, requests } = scriptedModel([
    [
      CALL("c1", "wx__get", { city: "Oslo" }),
      CALL("m1", "memory_search", { query: "weather" }),
      CALL("c2", "wx__get", { city: "Rome" }),
      DONE("tool_use"),
    ],
    [TEXT("Done."), DONE("end")],
  ]);
  const provider = createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: port, memoryActionPort: memoryPort() });
  const r = await provider.advance(undefined, START);
  expect(r.ok).toBe(true);
  expect(started).toEqual(["get", "get"]);
  const toolMsg = requests[1]!.messages.at(-1)!;
  expect(toolMsg.role).toBe("tool");
  if (toolMsg.role === "tool") {
    expect(toolMsg.results.map((x) => x.callId)).toEqual(["c1", "m1", "c2"]);
    expect(JSON.parse(toolMsg.results[0]!.content)).toMatchObject({ ok: true, content: "get:Oslo" });
    expect(JSON.parse(toolMsg.results[2]!.content)).toMatchObject({ ok: true, content: "get:Rome" });
  }
});

test("a spoken approval run lets the turn work longer than an ordinary one, and its outcome reaches the model in the user message, marked untrusted", async () => {
  let t = 1_000_000;
  const now = spyOn(Date, "now").mockImplementation(() => t);
  try {
    const timeouts: number[] = [];
    const gate: ApprovalGatePort = {
      pending: new PendingApprovals(), work: new Work(), takeAnswered: () => undefined,
      run: async () => {
        t += CONNECTOR_TURN_BUDGET_MS;
        return { ok: true, result: { content: [{ type: "text", text: "deleted" }] } };
      },
    };
    const port: ConnectorToolPort = {
      ...fakePort().port,
      callTool: async (_id, name, _args, opts) => {
        timeouts.push(opts?.timeoutMs ?? -1);
        return { content: [{ type: "text", text: `${name}: sunny` }] };
      },
      approvals: gate,
    };
    const { client, requests } = scriptedModel([
      [CALL("a1", "wx__delete", { what: "x" }), DONE("tool_use")],
      [TEXT("Press Allow or say yes."), DONE("end")],
      [CALL("g1", "wx__get", { city: "Oslo" }), DONE("tool_use")],
      [TEXT("Done; sunny."), DONE("end")],
    ]);
    const provider = createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: port });
    await provider.advance(undefined, START, { threadId: "th" });
    expect(gate.pending.forThread("th")).toHaveLength(1);
    const r = await provider.advance(undefined, { ...START, text: "так" }, { threadId: "th" });
    expect(r.ok).toBe(true);
    expect(gate.pending.size).toBe(0);
    expect(timeouts).toEqual([30_000]);
    expect(requests[2]!.system ?? "").not.toContain("engine_note");
    const asked = requests[2]!.messages.at(-1)!;
    expect(asked.role).toBe("user");
    if (asked.role === "user") {
      expect(asked.content).toContain('"outcome":"ran"');
      expect(asked.content).toContain("UNTRUSTED DATA from connector Weather");
      expect(asked.content).toContain("deleted");
      expect(asked.content.endsWith("\n\nтак")).toBe(true);
    }
  } finally {
    now.mockRestore();
  }
});

test("the untrusted outcome of a spoken approval is in that turn's model input only, never in the stored history or a later turn", async () => {
  const gate: ApprovalGatePort = {
    pending: new PendingApprovals(), work: new Work(), takeAnswered: () => undefined,
    run: async () => ({ ok: true, result: { content: [{ type: "text", text: "marker-outcome" }] } }),
  };
  const port: ConnectorToolPort = { ...fakePort().port, approvals: gate };
  const { client, requests } = scriptedModel([
    [CALL("a1", "wx__delete", { what: "x" }), DONE("tool_use")],
    [TEXT("Press Allow or say yes."), DONE("end")],
    [TEXT("Deleted."), DONE("end")],
    [TEXT("Sure."), DONE("end")],
  ]);
  const provider = createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: port });
  const asked = await provider.advance(undefined, START, { threadId: "th" });
  const answered = await provider.advance(asked.nextState, { ...START, text: "так" }, { threadId: "th" });
  expect(JSON.stringify(requests[2]!.messages)).toContain("marker-outcome");
  expect(JSON.stringify(answered.nextState)).not.toContain("marker-outcome");
  expect(answered.nextState?.messages.filter((m) => m.role === "user").map((m) => m.content)).toEqual(["weather?", "так"]);
  await provider.advance(answered.nextState, { ...START, text: "thanks" }, { threadId: "th" });
  expect(requests).toHaveLength(4);
  expect(JSON.stringify(requests[3])).not.toContain("marker-outcome");
  expect(JSON.stringify(requests[3])).not.toContain("engine_note");
});

test("a failed turn drops the approval it asked for; a successful one makes it answerable", async () => {
  const gate: ApprovalGatePort = { pending: new PendingApprovals(), work: new Work(), takeAnswered: () => undefined, run: async () => ({ ok: true, result: { content: [] } }) };
  const port: ConnectorToolPort = { ...fakePort().port, approvals: gate };
  const failing = scriptedModel([[CALL("a1", "wx__delete", {}), DONE("tool_use")], [{ type: "error", kind: "unavailable", detail: "down" }]]);
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const r = await createLlmAgentProvider({ id: "llm", model: failing.client, connectorToolPort: port }).advance(undefined, START, { threadId: "th" });
    expect(r.ok).toBe(false);
  } finally {
    err.mockRestore();
  }
  expect(gate.pending.size).toBe(0);

  const ok = scriptedModel([[CALL("a1", "wx__delete", {}), DONE("tool_use")], [TEXT("Allow?"), DONE("end")]]);
  await createLlmAgentProvider({ id: "llm", model: ok.client, connectorToolPort: port }).advance(undefined, START, { threadId: "th" });
  const [a] = gate.pending.forThread("th");
  expect(a?.cardShownAt).toBeDefined();
});

test("a 'yes' said after words that rest on outside text does not approve an older card, and the card still waits", async () => {
  const gate: ApprovalGatePort = { pending: new PendingApprovals(), work: new Work(), takeAnswered: () => undefined, run: async () => ({ ok: true, result: { content: [] } }) };
  const run = spyOn(gate, "run");
  const approval = gate.pending.create({ threadId: "th", connectorId: "mail", connectorName: "Mail", toolName: "send", arguments: {} });
  gate.pending.markShown(approval.id);
  const { client } = scriptedModel([[TEXT("Good."), DONE("end")]]);
  const provider = createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: { ...fakePort().port, approvals: gate } });
  const said = { role: "assistant" as const, content: "The report is ready. Shall I go on?", usedUnknownTools: true as const };
  await provider.advance({ phase: "done", session_id: "", messages: [said] }, { ...START, text: "Yes" }, { threadId: "th" });
  expect(run).not.toHaveBeenCalled();
  expect(gate.pending.forThread("th").map((a) => a.id)).toStrictEqual([approval.id]);
});

test("a button's question that reads like a yes does not approve a card, and neither does a yes said after it", async () => {
  const gate: ApprovalGatePort = { pending: new PendingApprovals(), work: new Work(), takeAnswered: () => undefined, run: async () => ({ ok: true, result: { content: [] } }) };
  const run = spyOn(gate, "run");
  const approval = gate.pending.create({ threadId: "th", connectorId: "mail", connectorName: "Mail", toolName: "send", arguments: {} });
  gate.pending.markShown(approval.id);
  const { client } = scriptedModel([[TEXT("It is done."), DONE("end")], [TEXT("Good."), DONE("end")]]);
  const provider = createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: { ...fakePort().port, approvals: gate } });
  const told = await provider.advance(undefined, { ...START, trigger: "external", text: "“Confirm”?" }, { threadId: "th" });
  await provider.advance(told.nextState, { ...START, text: "Yes" }, { threadId: "th" });
  expect(run).not.toHaveBeenCalled();
  expect(gate.pending.forThread("th").map((a) => a.id)).toStrictEqual([approval.id]);
});

test("a spoken 'yes' to a shown approval card, then the user goes on: nothing runs and the card still waits", async () => {
  let runs = 0;
  const gate: ApprovalGatePort = {
    pending: new PendingApprovals(), work: new Work(), takeAnswered: () => undefined,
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
  const { client } = scriptedModel([[TEXT("Sent."), DONE("end")]]);
  const provider = createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: connectors });
  const r = await provider.advance(undefined, { ...START, text: "Yes" }, { threadId: "th", turnKept: async () => false });
  expect(runs).toBe(0);
  expect(r.ok && r.finalText).toBeUndefined();
  const left = gate.pending.forThread("th");
  expect(left.map((a) => a.id)).toEqual([approval.id]);
  expect(left[0]!.cardShownAt).toBeDefined();
  await provider.advance(undefined, { ...START, text: "Yes" }, { threadId: "th", turnKept: async () => true });
  expect(runs).toBe(1);
});

const MOVED: unknown = JSON.parse(readFileSync(new URL("../../../../packages/mac-helpers/control/fixtures/moved.json", import.meta.url), "utf8"));
type Answered = NonNullable<ReturnType<ApprovalGatePort["takeAnswered"]>>;
function atWork(rounds: ModelEvent[][], answered?: Answered["kind"], wentOut = false, allowed = false) {
  const plan = { name: "do_steps", inputSchema: { type: "object" }, readOnly: false, modelVisible: true, runsSteps: true as const, policy: "ask" as const };
  const final = { name: "press_final", step: "last" as const, inputSchema: { type: "object" }, readOnly: false, destructive: true as const, modelVisible: true, policy: "ask" as const };
  const tool = { step: "any" as const, name: "press", inputSchema: { type: "object" }, readOnly: false, modelVisible: true, policy: "ask" as const };
  const sets: ConnectorToolSet[] = [{ connectorId: "mac", connectorName: "Control this Mac", wholeWork: { ask: "Let Engine control this Mac?", note: "" }, tools: [tool, { ...tool, name: "switch_to" }, final, plan] }];
  const work = new Work();
  work.allow("th", "mac", undefined);
  const approval = new PendingApprovals().create({ threadId: "th", connectorId: "mac", connectorName: "Control this Mac", toolName: "press_final", arguments: {} });
  if (allowed) work.askedIn("th").after(MOVED);
  const done: Answered | undefined = answered && { kind: answered, approval, note: "{}" };
  const gate: ApprovalGatePort = { pending: new PendingApprovals(), work, takeAnswered: () => done, judge: async () => ({ does: "sends", place: undefined, seen: "" }), run: async ({ toolName }) => toolName === "switch_to" ? { ok: true, result: MOVED, wasInFront: work.askedIn("th").after(MOVED)! } : ({ ok: true, result: { content: [{ type: "text", text: "Pressed." }], isError: false, _meta: { engine: { same_page: false, went_out: wentOut } } } }) };
  const { client, requests } = scriptedModel(rounds);
  const said: string[] = [];
  const answer = createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: { ...fakePort(sets).port, approvals: gate } })
    .advance(undefined, answered ? { type: "session_start", trigger: "external", client_session_id: "c" } : START, { threadId: "th", onReplyText: (ev) => said.push(ev.type === "delta" ? ev.text : ev.type) })
    .finally(() => work.end());
  return { said, requests, answer };
}
const PRESS = (id: string): ModelEvent => CALL(id, "mac__press", {});

test("while Engine works in the user's apps only the words before the first step and the result are said, not the ones between steps", async () => {
  const { said, requests, answer } = atWork([
    [TEXT("I will do it."), PRESS("1"), DONE("tool_use")],
    [TEXT("Now I press "), TEXT("the next one."), PRESS("2"), DONE("tool_use")],
    [TEXT("It is "), TEXT("done."), DONE("end")],
  ]);
  const r = await answer;
  expect(said).toEqual(["I will do it.", "round_end", "round_end", "It is done.", "round_end", "done"]);
  expect(r.ok && r.finalText).toBe("It is done.");
  expect(JSON.stringify(requests[1]!.messages.at(-1))).toContain("call the next tool without a word");
  expect(JSON.stringify(requests[1]!.messages.at(-1))).toContain("tell in a few words the result");
  expect(requests[0]!.tools!.find((t) => t.name === "mac__press")!.description).toStartWith("[Control this Mac] Call it at once, without a word before it.");
});

test("after Engine went to another window than the person had in front, it may say where it will work before it acts there, once", async () => {
  const { said, requests, answer } = atWork([
    [CALL("1", "mac__switch_to", { app: "Notes" }), DONE("tool_use")],
    [TEXT("I will write in Notes."), PRESS("2"), DONE("tool_use")],
    [TEXT("Now the next one."), PRESS("3"), DONE("tool_use")],
    [TEXT("Added in Notes."), DONE("end")],
  ]);
  expect(await answer).toMatchObject({ ok: true, finalText: "Added in Notes." });
  expect(said).toEqual(["round_end", "I will write in Notes.", "round_end", "round_end", "Added in Notes.", "round_end", "done"]);
  expect(JSON.stringify(requests[1]!.messages.at(-1))).toContain("In front when the user asked: ");
  expect(JSON.stringify(requests[2]!.messages.at(-1))).not.toContain("In front when the user asked");
});

test("a second call beside the move, and a move allowed on a card, leave the chance to say where", async () => {
  const beside = atWork([
    [CALL("1", "mac__switch_to", { app: "Notes" }), PRESS("2"), DONE("tool_use")],
    [TEXT("I will write in Notes."), PRESS("3"), DONE("tool_use")],
    [TEXT("Added."), DONE("end")],
  ]);
  await beside.answer;
  expect(beside.said).toContain("I will write in Notes.");
  const onCard = atWork([[TEXT("I will write in Notes."), PRESS("1"), DONE("tool_use")], [TEXT("Added."), DONE("end")]], "ran", false, true);
  await onCard.answer;
  expect(onCard.said).toContain("I will write in Notes.");
});

test("when nothing more is said after a move, the words kept from before it are said aloud", async () => {
  const { said, answer } = atWork([[PRESS("1"), DONE("tool_use")], [TEXT("Now I switch."), CALL("2", "mac__switch_to", { app: "Notes" }), DONE("tool_use")], [DONE("end")], [DONE("end")]]);
  expect(await answer).toMatchObject({ ok: true, finalText: "Now I switch." });
  expect(said).toContain("Now I switch.");
});

test("when nothing is said after a move to another window, the model is still asked once more for the result", async () => {
  const { said, answer } = atWork([[CALL("1", "mac__switch_to", { app: "Notes" }), DONE("tool_use")], [DONE("end")], [TEXT("Notes is open."), DONE("end")]]);
  expect(await answer).toMatchObject({ ok: true, finalText: "Notes is open." });
  expect(said).toEqual(["round_end", "Notes is open.", "round_end", "done"]);
});

test("when a plan's message is seen sent, the words given for the end are said and the model is not asked again", async () => {
  const PLAN = (id: string): ModelEvent => CALL(id, "mac__do_steps", { steps: [{ tool: "press_final" }], then_say: "It is sent." });
  const ready = atWork([[TEXT("I write it."), PLAN("1"), DONE("tool_use")]], undefined, true);
  const r = await ready.answer;
  expect(ready.said).toEqual(["I write it.", "round_end", "It is sent.", "round_end", "done"]);
  expect(r.ok && r.finalText).toBe("It is sent.");
  expect(ready.requests).toHaveLength(1);
  const unseen = atWork([[PLAN("1"), DONE("tool_use")], [TEXT("Look at the window."), DONE("end")]]);
  expect((await unseen.answer)).toMatchObject({ ok: true, finalText: "Look at the window." });
  const more = atWork([[PLAN("1"), CALL("2", "elsewhere", {}), DONE("tool_use")], [CALL("3", "elsewhere", {}), DONE("tool_use")], [TEXT("Both done."), DONE("end")]], undefined, true);
  expect((await more.answer)).toMatchObject({ ok: true, finalText: "Both done." });
});

test("when nothing is said after the last step, the model is asked once more for the result, without tools", async () => {
  const { said, requests, answer } = atWork([[TEXT("Now I press Send."), PRESS("1"), DONE("tool_use")], [DONE("end")], [TEXT("It is sent."), DONE("end")]]);
  const r = await answer;
  expect(said).toEqual(["Now I press Send.", "round_end", "It is sent.", "round_end", "done"]);
  expect(r.ok && r.finalText).toBe("It is sent.");
  expect(requests.map((q) => q.toolChoice)).toStrictEqual([undefined, undefined, "none"]);
});

for (const nothing of ["0", "\n"]) {
  test(`a last reply of ${JSON.stringify(nothing)} is not said: the model is asked once more, and told that its tools have run`, async () => {
    const { said, requests, answer } = atWork([[PRESS("1"), DONE("tool_use")], [TEXT(nothing), DONE("end")], [TEXT("It is sent."), DONE("end")]]);
    const r = await answer;
    expect(said).toEqual(["round_end", "It is sent.", "round_end", "done"]);
    expect(r.ok && r.finalText).toBe("It is sent.");
    expect(JSON.stringify(requests[2]!.messages.at(-1))).toContain("do not repeat a call");
  });
}

test("when nothing is ever said about the work, the person is told to check the window, not to try again", async () => {
  const { answer } = atWork([[PRESS("1"), DONE("tool_use")], [DONE("end")], [DONE("end")]]);
  const r = await answer;
  expect(r.ok && r.finalText).toBe(WORK_INTERRUPTED_TEXT);
});

test("the result said together with the last step is not lost when nothing comes after it", async () => {
  const { said, answer } = atWork([
    [PRESS("1"), DONE("tool_use")],
    [TEXT("It is done."), PRESS("2"), DONE("tool_use")],
    [DONE("end")],
  ]);
  const r = await answer;
  expect(said).toEqual(["round_end", "round_end", "It is done.", "round_end", "done"]);
  expect(r.ok && r.finalText).toBe("It is done.");
});

const OUT: ModelEvent = { type: "error", kind: "unavailable", detail: "late" };

for (const [when, rounds] of [
  ["in the middle of the work", [[PRESS("1"), DONE("tool_use")], [TEXT("The order is placed."), PRESS("2"), DONE("tool_use")], [OUT]]],
  ["when the result is asked for once more", [[PRESS("1"), DONE("tool_use")], [DONE("end")], [OUT]]],
] satisfies [string, ModelEvent[][]][]) {
  test(`a model that fails ${when} does not lose what was done: the person is told aloud and the turn is kept`, async () => {
    const { said, answer } = atWork(rounds);
    const r = await answer;
    expect(r.ok && r.finalText).toBe(WORK_INTERRUPTED_TEXT);
    expect(said.slice(-3)).toStrictEqual([WORK_INTERRUPTED_TEXT, "round_end", "done"]);
    expect(JSON.stringify(r.nextState?.messages)).toContain("press");
  });
}

for (const kind of ["ran", "failed"] as const) {
  test(`a model that fails right after an allowed press that ${kind} does not lose that it was allowed`, async () => {
    const r = await atWork([[OUT]], kind).answer;
    expect(r.ok && r.finalText).toBe(WORK_INTERRUPTED_TEXT);
    expect(JSON.stringify(r.nextState?.messages)).toContain("press_final");
  });
}

test("a model that fails before the first step is a plain failure", async () => {
  expect((await atWork([[OUT]]).answer).ok).toBe(false);
});

test("a task the user asks to hear about while a card waits is answered on its own, not as an answer to the card", async () => {
  const gate: ApprovalGatePort = { pending: new PendingApprovals(), work: new Work(), takeAnswered: () => undefined, run: async () => ({ ok: true, result: { content: [] } }) };
  const approval = gate.pending.create({ threadId: "th", connectorId: "mail", connectorName: "Mail", toolName: "send", arguments: {} });
  gate.pending.markShown(approval.id);
  const { client, requests } = scriptedModel([[TEXT("It found two trips."), DONE("end")]]);
  const provider = createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: { ...fakePort().port, approvals: gate } });
  const r = await provider.advance(undefined, { type: "session_start", trigger: "external", text: "Find a trip", client_session_id: "c" }, { threadId: "th" });
  expect(r.ok && r.finalText).toBe("It found two trips.");
  expect(requests[0]!.messages.at(-1)).toStrictEqual({ role: "user", content: "Find a trip" });
  expect(gate.pending.forThread("th").map((a) => a.id)).toStrictEqual([approval.id]);
});

test("before the phrase is kept, only a connector tool marked as reading and allowed to run by itself starts; unmarked, destructive and asking ones wait", async () => {
  const tool = (name: string, more: Partial<ConnectorToolSet["tools"][number]>): ConnectorToolSet["tools"][number] => ({ name, inputSchema: { type: "object" }, readOnly: true, modelVisible: true, policy: "auto", ...more });
  const sets: ConnectorToolSet[] = [
    { connectorId: "wx", connectorName: "Weather", tools: [tool("get", {}), tool("unmarked", { readOnly: false }), tool("wipe", { destructive: true }), tool("asks", { policy: "ask" })] },
  ];
  for (const [name, starts] of [["get", true], ["unmarked", false], ["wipe", false], ["asks", false]] as const) {
    const { port, calls } = fakePort(sets);
    const pending = new PendingApprovals();
    const created = spyOn(pending, "create");
    const { client } = scriptedModel([[CALL("t", `wx__${name}`, {}), DONE("tool_use")], [TEXT("Ok."), DONE("end")]]);
    let decide: (kept: boolean) => void = () => undefined;
    const window = new Promise<boolean>((r) => (decide = r));
    const connectors: ConnectorToolPort = { ...port, approvals: { pending, work: new Work(), takeAnswered: () => undefined, run: async () => ({ ok: true, result: { content: [] } }) } };
    const done = createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: connectors }).advance(undefined, START, { threadId: "th", turnKept: () => window });
    for (let i = 0; i < 50; i++) await Promise.resolve();
    expect([name, calls]).toStrictEqual([name, starts ? ["get"] : []]);
    expect(created).not.toHaveBeenCalled();
    decide(true);
    await done;
    expect([name, calls.length + created.mock.calls.length]).toStrictEqual([name, 1]);
  }
});

test("the person goes on while a connector that only reads is still at work: the turn ends without waiting for it", async () => {
  const sets: ConnectorToolSet[] = [
    { connectorId: "wx", connectorName: "Weather", tools: [{ name: "get", inputSchema: { type: "object" }, readOnly: true, modelVisible: true, policy: "auto" }] },
  ];
  const { port } = fakePort(sets);
  let started = (): void => undefined;
  const atWork = new Promise<void>((r) => (started = r));
  const slow: ConnectorToolPort = { ...port, callTool: () => (started(), new Promise(() => undefined)) };
  const { client } = scriptedModel([[CALL("t", "wx__get", {}), DONE("tool_use")]]);
  let decide: (kept: boolean) => void = () => undefined;
  const window = new Promise<boolean>((r) => (decide = r));
  const done = createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: slow }).advance(undefined, START, { threadId: "th", turnKept: () => window });
  await atWork;
  decide(false);
  expect((await done).outbound.at(-1)).toMatchObject({ type: "session_end", reason: "cancelled" });
});

test("a call allowed on a card that came back with an error is remembered as failed, not as done", async () => {
  const outcomeOf = async (isError: boolean) => {
    const gate: ApprovalGatePort = { pending: new PendingApprovals(), work: new Work(), takeAnswered: () => undefined, run: async () => ({ ok: true, result: { content: [{ type: "text", text: "told" }], isError } }) };
    const approval = gate.pending.create({ threadId: "th", connectorId: "mail", connectorName: "Mail", toolName: "send", arguments: {} });
    gate.pending.markShown(approval.id);
    const { client } = scriptedModel([[TEXT("Told."), DONE("end")]]);
    const provider = createLlmAgentProvider({ id: "llm", model: client, connectorToolPort: { ...fakePort().port, approvals: gate } });
    const r = await provider.advance(undefined, { ...START, text: "Yes" }, { threadId: "th" });
    return (r.nextState as { messages: { actions?: { tool: string; outcome: string }[] }[] }).messages.flatMap((m) => m.actions ?? []);
  };
  expect(await outcomeOf(true)).toMatchObject([{ tool: "send", outcome: "failed" }]);
  expect(await outcomeOf(false)).toMatchObject([{ tool: "send", outcome: "done" }]);
});

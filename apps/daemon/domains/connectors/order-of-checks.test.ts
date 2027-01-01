import { afterEach, beforeEach, expect, test } from "bun:test";
import { PendingApprovals } from "./approvals.js";
import type { Judged } from "./asked.js";
import { ConnectorTurn, CONNECTOR_TURN_BUDGET_MS, type ApprovalGatePort, type ConnectorTurnOpts } from "./connector-plane.js";
import { Work, WORK_CALLS_MAX } from "./work.js";

const SAID = { now: "write Ann", before: [], engine: "" };
const INPUT = { app: "Chats", name: "Send" };
const tool = (name: string, over: Record<string, unknown> = {}) => ({ name, title: undefined, description: name, inputSchema: { type: "object" as const }, readOnly: false, destructive: undefined, modelVisible: true, appVisible: false, appUri: undefined, policy: "ask" as const, ...over });
const TOOLS = [tool("read_window", { readOnly: true, policy: "auto" }), tool("press", { step: "any" }), tool("press_final", { destructive: true }), tool("do_steps", { runsSteps: true })];

let at: number;
let work: Work;
let pending: PendingApprovals;
let order: string[];
let judged: Judged;
let gate: ApprovalGatePort;

beforeEach(() => {
  [at, order, judged] = [1_000, [], { does: "sends", place: undefined, seen: "seen" }];
  work = new Work(() => at);
  pending = new PendingApprovals(() => at);
  gate = {
    work,
    pending,
    takeAnswered: () => undefined,
    newRequest: () => void order.push("new request"),
    judge: async () => (order.push("judge"), judged),
    run: async ({ toolName, seen }) => (order.push(seen === undefined ? toolName : `${toolName} as ${seen}`), { ok: true, result: { content: [{ type: "text", text: "Done." }] } }),
    askedFor: { work: async () => (order.push("asked for the work"), true), sending: async () => true },
  };
});
afterEach(() => work.end());

const open = async (opts: ConnectorTurnOpts = {}) => {
  const turn = await ConnectorTurn.open({
    hasEnabledConnectors: () => true,
    listTools: async () => [{ connectorId: "mac", connectorName: "Mac", connectorInstance: "1", wholeWork: { ask: "Control?", note: "" }, tools: TOOLS }],
    callTool: async () => ({}),
    readResource: async () => ({}),
    approvals: gate,
  }, { threadId: "t", now: () => at, said: SAID, ...opts });
  return { turn, call: (name: string, input: unknown = INPUT) => turn.dispatch(`mac__${name}`, input) };
};
const allowed = () => work.allow("t", "mac", "1");

test("first the request begins, then the work is asked about, then the press is judged, then it runs as it was seen", async () => {
  const { call } = await open();
  expect(await call("press_final")).toContain("Done.");
  await call("press");
  expect(order).toStrictEqual(["new request", "asked for the work", "judge", "press_final as seen", "press"]);
});

test("new words come before everything else", async () => {
  allowed();
  const { call } = await open();
  work.userSpoke();
  for (const [name, input] of [["press_final", INPUT], ["press", "not an object"]] as const) expect(await call(name, input)).toContain("said something new");
  expect(order).toStrictEqual([]);
});

test("a press that waits for a button stops other presses before their arguments, number or time are looked at, and reading goes on", async () => {
  allowed();
  judged = { card: "final" };
  const { call } = await open();
  expect(await call("press_final")).toContain("needs_approval");
  expect(await call("press")).toContain("waits for the user's button");
  expect(pending.size).toBe(1);
  at += 1_000_000;
  allowed();
  expect(await call("press", "not an object")).toContain("waits for the user's button");
  expect(await call("read_window", "not an object")).toContain("must be a JSON object");
});

test("speech that begins during the look lets a card be shown, and stops what needs no card", async () => {
  allowed();
  gate.judge = async () => (work.speechBegan(), judged);
  expect(await (await open()).call("press_final")).toContain("begun to say");
  judged = { card: "final" };
  expect(await (await open()).call("press_final")).toContain("needs_approval");
});

test("what was not asked for is told before bad arguments, bad arguments before the limit of calls, the limit before the time", async () => {
  const outside = await open({ said: undefined });
  outside.turn.sawOutsideText();
  expect(await outside.call("read_window", "not an object")).toContain("not after outside text");
  allowed();
  const { call, turn } = await open();
  for (let n = 0; n < WORK_CALLS_MAX; n++) await call("read_window");
  at += 1_000_000;
  expect(await call("read_window", "not an object")).toContain("must be a JSON object");
  expect(await call("read_window")).toContain("call limit");
  expect(turn.callsUsed).toBe(WORK_CALLS_MAX);
  const late = await open();
  at += 1_000_000 + CONNECTOR_TURN_BUDGET_MS;
  expect(await late.call("read_window")).toContain("time for connectors is used up");
  expect(late.turn.callsUsed).toBe(0);
});

test("a press closes the card of an older send even when it is itself refused, and reading leaves the card open", async () => {
  allowed();
  const card = () => pending.create({ threadId: "t", connectorId: "mac", connectorName: "Mac", toolName: "press_final", arguments: {}, kind: "final" });
  card();
  const { call } = await open();
  await call("read_window");
  expect(pending.size).toBe(1);
  await call("press", "not an object");
  expect(pending.size).toBe(0);
});

test("nothing runs after a Stop, at whatever moment it comes between the last check and the call", async () => {
  const run = gate.run;
  gate.run = (call, ms) => (order.push("run"), run(call, ms));
  for (const name of ["press", "press_final"]) {
    for (let ticks = 0; ticks < 30; ticks++) {
      order = [];
      allowed();
      const { call } = await open();
      const done = call(name);
      for (let n = 0; n < ticks; n++) await Promise.resolve();
      work.end();
      order.push("stop");
      await done;
      expect([name, ticks, order.slice(order.indexOf("stop")).includes("run")]).toStrictEqual([name, ticks, false]);
    }
  }
});

test("a press or a plan asked for before the model's own Stop neither runs nor brings the permission back", async () => {
  const plan = { steps: [{ tool: "press" }, { tool: "press" }] };
  for (const [name, input] of [["press", INPUT], ["do_steps", plan]] as const) {
    for (const waitsFor of ["the question", "the press before it"]) {
      order = [];
      work.allow("t", "mac", "1", waitsFor === "the question");
      const { turn, call } = await open();
      const before = waitsFor === "the question" ? [] : [call("press")];
      const done = call(name, input);
      await turn.dispatch("stop_control", {});
      const answer = await done;
      await Promise.all(before);
      expect([name, waitsFor, answer.includes("The work was stopped"), work.active, order.includes("press")]).toStrictEqual([name, waitsFor, true, false, false]);
      expect(pending.size).toBe(0);
    }
  }
});

test("a plan on its way ends with the model's own Stop", async () => {
  allowed();
  const { turn, call } = await open();
  const run = gate.run;
  gate.run = async (asked, ms) => {
    await turn.dispatch("stop_control", {});
    const done = await run(asked, ms);
    return done.ok ? { ok: true, result: { content: [{ type: "text", text: "Done." }], isError: false, _meta: { engine: { same_page: true } } } } : done;
  };
  expect(await call("do_steps", { steps: [{ tool: "press" }, { tool: "press" }] })).toContain("The work was stopped");
  expect(order.filter((what) => what === "press")).toHaveLength(1);
  expect(work.active).toBe(false);
});

test("a Stop during the question whether the work was asked for leaves neither a press nor a card, whatever the answer", async () => {
  for (const name of ["press", "press_final"]) {
    for (const yes of [true, false]) {
      for (const own of [true, false]) {
        order = [];
        work.allow("t", "mac", "1", true);
        const question = Promise.withResolvers<boolean>();
        const begun = Promise.withResolvers<void>();
        gate = { ...gate, askedFor: { work: () => (begun.resolve(), question.promise), sending: async () => true } };
        const { turn, call } = await open();
        const done = call(name);
        await begun.promise;
        if (own) await turn.dispatch("stop_control", {});
        else work.end();
        question.resolve(yes);
        expect([name, yes, own, await done]).toStrictEqual([name, yes, own, expect.stringContaining(own ? "The work was stopped" : "said something new")]);
        expect([order.includes(name), pending.size, work.active]).toStrictEqual([false, 0, false]);
      }
    }
  }
});

test("new words during that question leave no card for the older request, whatever the answer", async () => {
  for (const yes of [true, false]) {
    gate = { ...gate, askedFor: { work: async () => (work.userSpoke(), yes), sending: async () => true } };
    expect(await (await open()).call("press")).toContain("said something new");
    expect([order.includes("press"), pending.size]).toStrictEqual([false, 0]);
  }
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { PendingApprovals } from "./approvals.js";
import type { Judged } from "./asked.js";
import { ConnectorTurn, CONNECTOR_TURN_BUDGET_MS, type ApprovalGatePort, type ConnectorTurnOpts } from "./connector-plane.js";
import { Work, WORK_CALLS_MAX } from "./work.js";

const SAID = { now: "write Ann", before: [], engine: "" };
const INPUT = { app: "Chats", name: "Send" };
const tool = (name: string, over: Record<string, unknown> = {}) => ({ name, title: undefined, description: name, inputSchema: { type: "object" as const }, readOnly: false, destructive: undefined, modelVisible: true, appVisible: false, appUri: undefined, policy: "ask" as const, ...over });
const TOOLS = [tool("read_window", { readOnly: true, policy: "auto" }), tool("press"), tool("press_final", { destructive: true })];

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

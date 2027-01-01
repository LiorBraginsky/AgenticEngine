import { expect, test } from "bun:test";
import { PendingApprovals } from "./approvals.js";
import { ConnectorTurn, type ApprovalGatePort } from "./connector-plane.js";
import { stepsTold } from "./plan.js";
import { Work } from "./work.js";

const inputSchema = { type: "object" as const, properties: { name: {} } };
const tool = (name: string, over: Record<string, unknown> = {}) => ({ name, title: undefined, description: name, inputSchema, readOnly: false, destructive: undefined, modelVisible: true, appVisible: false, appUri: undefined, policy: "ask" as const, ...over });
const said = (engine: Record<string, unknown> = {}) => ({ content: [{ type: "text", text: "Done." }], isError: false, _meta: { engine } });

async function planBeside(press: () => ReturnType<ApprovalGatePort["run"]>, read: () => Promise<unknown>) {
  const work = new Work();
  work.allow("t", "mac", "1");
  let presses = 0;
  const turn = await ConnectorTurn.open({
    hasEnabledConnectors: () => true,
    listTools: async () => [
      { connectorId: "mac", connectorName: "Mac", connectorInstance: "1", wholeWork: { ask: "Control?", note: "" }, tools: [tool("press", { step: "any" }), tool("do_steps", { runsSteps: true })] },
      { connectorId: "notes", connectorName: "Notes", tools: [tool("read", { readOnly: true, policy: "auto" })] },
    ],
    callTool: read,
    readResource: async () => ({}),
    approvals: { work, pending: new PendingApprovals(), takeAnswered: () => undefined, run: () => (presses++, press()) },
  }, { threadId: "t" });
  try {
    const one = { tool: "press", name: "Next" };
    const [answer] = await Promise.all([turn.dispatch("mac__do_steps", { steps: [one, one] }), turn.dispatch("notes__read", {})]);
    return { outcomes: stepsTold(answer).map(({ outcome }) => outcome), presses };
  } finally {
    work.end();
  }
}

test("a press without an answer stays unknown when another connector answers meanwhile", async () => {
  const read = Promise.withResolvers<unknown>();
  const went = await planBeside(async () => {
    read.resolve(said());
    await new Promise((resolve) => setImmediate(resolve));
    return { ok: false, error: "call_failed", message: "no answer" };
  }, () => read.promise);
  expect(went).toStrictEqual({ outcomes: ["unknown"], presses: 1 });
});

test("a plan goes on only by what its own press says about the page, not another connector", async () => {
  for (let ticks = 0; ticks < 30; ticks++) {
    const went = await planBeside(async () => ({ ok: true, result: said({ same_page: false }) }), async () => {
      for (let n = 0; n < ticks; n++) await Promise.resolve();
      return said({ same_page: true });
    });
    expect([ticks, went]).toStrictEqual([ticks, { outcomes: ["done"], presses: 1 }]);
  }
});

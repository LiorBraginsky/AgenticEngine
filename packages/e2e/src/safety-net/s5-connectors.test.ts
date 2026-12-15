/**
 * Safety net S5. The real daemon with one connector in connectors.json, as a user who added it
 * has: an MCP server on loopback (mcp-server.ts) with a read tool and an action tool, both left
 * at their default policies. The scripted model calls whichever tool the user's words ask for.
 *
 * Observed: the calls the MCP server received, the answers and cards shown on "/", and the
 * answer of the card's buttons (POST /connectors/apps/call, as the overlay sends them).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Installation, localModelSettings, waitFor, type Daemon, type TurnResult } from "./harness.js";
import { McpServer, type ToolCallSeen } from "./mcp-server.js";
import { hasToolResult, lastUserText, ScriptedModel, type SeenRequest } from "./scripted-model.js";

function brain(req: SeenRequest) {
  const last = req.messages[req.messages.length - 1];
  if (hasToolResult(req)) return { text: `Tool said: ${last?.content ?? ""}` };
  const asked = lastUserText(req);
  const tool = (suffix: string) => req.tools.find((t) => t.name.endsWith(suffix))?.name;
  const lookUp = tool("look_up");
  const send = tool("send_message");
  if (asked.startsWith("Look up") && lookUp) return { toolCalls: [{ name: lookUp, arguments: { topic: "spare key" } }] };
  if (asked.startsWith("Send") && send) return { toolCalls: [{ name: send, arguments: { to: "Anna", text: "Running late" } }] };
  return { text: "I have no tool for that." };
}

const model = new ScriptedModel(brain);
const mcp = new McpServer();
const inst = new Installation({
  settings: localModelSettings(model.baseUrl),
  connectors: {
    version: 1,
    connectors: [{ id: "notebook", name: "Notebook", enabled: true, source: "manual", transport: { type: "http", url: mcp.url, headers: {} }, tools: {} }],
  },
});

afterAll(async () => {
  await inst.dispose();
  await model.stop();
  await mcp.stop();
});

type Card = TurnResult["apps"][number];

async function turn(d: Daemon, text: string): Promise<TurnResult> {
  const main = await d.openMain();
  try {
    return await main.turn(text, { threadId: crypto.randomUUID() });
  } finally {
    await main.close();
  }
}

/**
 * The calls the MCP server received since `before`. Sync point: a later read through the same
 * connector (the server sees calls in order), which is then left out.
 */
async function callsAfter(d: Daemon, before: number): Promise<ToolCallSeen[]> {
  await turn(d, "Look up the spare key, please.");
  await waitFor("the sync call", () => mcp.calls.length > before && mcp.calls[mcp.calls.length - 1]!.name === "look_up");
  return mcp.calls.slice(before, -1);
}

let run: {
  read: { answer: string; calls: ToolCallSeen[] };
  ask: { cards: Card[]; answer: string; callsBeforeYes: ToolCallSeen[] };
  deny: { status: number; callsAfterNo: ToolCallSeen[] };
  approve: { status: number; callsAfterYes: ToolCallSeen[] };
};

beforeAll(async () => {
  const d = await inst.start();
  await waitFor("the connector to be ready", async () => {
    const r = await d.api<{ connectors: { status: string; tools: unknown[] }[] }>("GET", "/connectors");
    return r.body.connectors[0]?.status === "ready" && r.body.connectors[0].tools.length > 0;
  }, 15_000);

  // A read: Engine calls the tool and answers with its result.
  const readTurn = await turn(d, "Look up the spare key in my notebook.");
  const read = { answer: readTurn.text, calls: [...mcp.calls] };

  // An action: asked without a yes, then refused, then asked again and allowed.
  const mark = mcp.calls.length;
  const askTurn = await turn(d, "Send Anna a message that I am running late.");
  const ask = { cards: askTurn.apps, answer: askTurn.text, callsBeforeYes: await callsAfter(d, mark) };
  const card = (t: TurnResult) => String(t.apps.find((a) => a.connector_id === "engine")?.tool_input["approval_id"] ?? crypto.randomUUID());
  const noMark = mcp.calls.length;
  const no = await d.api("POST", "/connectors/apps/call", { connector_id: "engine", tool_name: "deny", arguments: { approval_id: card(askTurn) } });
  const deny = { status: no.status, callsAfterNo: await callsAfter(d, noMark) };
  const again = await turn(d, "Send Anna a message that I am running late.");
  const yesMark = mcp.calls.length;
  const yes = await d.api("POST", "/connectors/apps/call", { connector_id: "engine", tool_name: "approve", arguments: { approval_id: card(again) } });
  const approve = { status: yes.status, callsAfterYes: await callsAfter(d, yesMark) };
  run = { read, ask, deny, approve };
}, 40_000);

test("S5 When a connector is connected, Engine can call its tool; an action that needs permission is not done without my yes.", () => {
  // The read tool ran once, with what the model asked, and its result is in the answer.
  expect(run.read.calls).toEqual([{ name: "look_up", arguments: { topic: "spare key" } }]);
  expect(run.read.answer).toContain("the spare key is under the blue pot");
  // The action was not done: a card asks for my yes, and nothing reached the connector.
  expect(run.ask.cards.map((c) => c.connector_id)).toContain("engine");
  expect(run.ask.callsBeforeYes).toEqual([]);
  // "No" on the card: still nothing done.
  expect(run.deny.status).toBe(200);
  expect(run.deny.callsAfterNo).toEqual([]);
  // "Yes" on the card: done, exactly once, as asked.
  expect(run.approve.status).toBe(200);
  expect(run.approve.callsAfterYes).toEqual([{ name: "send_message", arguments: { to: "Anna", text: "Running late" } }]);
});

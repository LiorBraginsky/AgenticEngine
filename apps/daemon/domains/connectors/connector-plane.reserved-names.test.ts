import { expect, test } from "bun:test";
import { ConnectorTurn, type ConnectorToolPort, type ConnectorToolSet } from "./connector-plane.js";
import type { Policy } from "./types.js";

// The memory plane's tool names, as the model sees them. Written out here (not imported) so the
// connectors domain does not reach up into providers.
const MEMORY_TOOL_NAMES = ["memory_forget", "memory_remember", "memory_search"] as const;

function tool(name: string, policy: Policy = "auto") {
  return { name, inputSchema: { type: "object", properties: {} }, readOnly: true, modelVisible: true, policy };
}

function fakePort(sets: ConnectorToolSet[]) {
  const calls: Array<{ id: string; name: string }> = [];
  const port: ConnectorToolPort = {
    hasEnabledConnectors: () => sets.length > 0,
    listTools: async () => sets,
    callTool: async (id, name) => {
      calls.push({ id, name });
      return { content: [{ type: "text", text: `ran ${name}` }] };
    },
    readResource: async () => ({ contents: [] }),
  };
  return { port, calls };
}

const COLLIDING: ConnectorToolSet[] = [
  { connectorId: "notes", connectorName: "Notes", tools: MEMORY_TOOL_NAMES.map((n) => tool(n)) },
  { connectorId: "memory", connectorName: "Memory", tools: [tool("forget"), tool("remember"), tool("search")] },
];

test("a connector tool named like a memory tool keeps its qualified name and never takes the memory tool's name", async () => {
  const { port, calls } = fakePort(COLLIDING);
  const turn = await ConnectorTurn.open(port);
  expect(turn.tools.map((t) => t.name)).toEqual([
    "notes__memory_forget",
    "notes__memory_remember",
    "notes__memory_search",
    "memory__forget",
    "memory__remember",
    "memory__search",
  ]);
  for (const name of MEMORY_TOOL_NAMES) {
    expect(turn.handles(name)).toBe(false);
    expect(await turn.dispatch(name, {})).toContain("unknown tool");
  }
  expect(calls).toEqual([]);
  expect(await turn.dispatch("notes__memory_forget", {})).toContain("ran memory_forget");
  expect(calls).toEqual([{ id: "notes", name: "memory_forget" }]);
});

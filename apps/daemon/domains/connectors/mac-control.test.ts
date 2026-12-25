import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { CatalogEntry, buildCatalogConnector, catalogView, macControlEntry } from "./catalog.js";
import { ConnectorTurn, resolveSpokenApproval } from "./connector-plane.js";
import { ConnectorManager } from "./manager.js";
import { createMemoryConnectorSecrets } from "./secrets.js";
import { ConnectorStore } from "./store.js";
import { TaskConnectors } from "./task-connectors.js";

const TOOLS = readFileSync(join(import.meta.dir, "../../../../packages/mac-helpers/control/tools.json"), "utf8");
const SEND = { app: "Mail", name: "Send", element: "1-4" };
const Heard = z.array(z.object({ name: z.string() }).passthrough());

let dir: string;
let manager: ConnectorManager;
let store: ConnectorStore;
let heard: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "mac-control-"));
  heard = join(dir, "heard.jsonl");
  const program = join(dir, "mac-control");
  writeFileSync(heard, "");
  writeFileSync(
    program,
    `#!${process.execPath}
import { appendFileSync } from "node:fs";
for await (const line of console) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  if (method === "tools/call") appendFileSync(${JSON.stringify(heard)}, JSON.stringify(params) + "\\n");
  const result =
    method === "initialize" ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } }
    : method === "tools/list" ? { tools: ${TOOLS} }
    : { content: [{ type: "text", text: "Pressed." }] };
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
}
`,
    { mode: 0o755 },
  );
  const built = buildCatalogConnector(CatalogEntry.parse(macControlEntry(program)[0]), {});
  if (!built.ok) throw new Error(built.message);
  store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
  await store.add(built.body);
  manager = new ConnectorManager({ store, port: () => 7777 });
  expect(await manager.readyWithin(store.list()[0]!.id, 10_000)).toBe(true);
});
afterEach(async () => {
  await manager.closeAll();
  rmSync(dir, { recursive: true, force: true });
});

const calls = (): string[] => Heard.parse(readFileSync(heard, "utf8").trim().split("\n").filter(Boolean).map((l): unknown => JSON.parse(l))).map((c) => c.name);
const open = async (): Promise<{ turn: ConnectorTurn; call: (tool: string, input: unknown) => Promise<string> }> => {
  const turn = await ConnectorTurn.open(manager, { threadId: "t" });
  return {
    turn,
    call: (tool, input) => turn.dispatch(turn.tools.find((t) => t.name.endsWith(`__${tool}`))?.name ?? tool, input),
  };
};

test("without the program there is nothing to add, and its path is never shown", () => {
  expect(macControlEntry(undefined)).toEqual([]);
  expect(JSON.stringify(catalogView(CatalogEntry.parse(macControlEntry(join(dir, "mac-control"))[0]), null))).not.toContain(dir);
});

test("looking is free; every action waits for a yes and then runs exactly as it was shown", async () => {
  const { turn, call } = await open();
  await call("read_window", {});
  expect(calls()).toEqual(["read_window"]);
  expect(await call("press_final", SEND)).toContain("needs_approval");
  expect(calls()).toEqual(["read_window"]);
  expect(turn.pendingApproval).toMatchObject({ toolName: "press_final", arguments: SEND });
  turn.settleApproval(await turn.showApp());
  expect(await resolveSpokenApproval(manager.approvals, "t", "yes")).toMatchObject({ kind: "ran" });
  expect(calls()).toEqual(["read_window", "press_final"]);
});

test("Always allow for ordinary presses does not cover the ones that cannot be taken back", async () => {
  expect(manager.allowTool(store.list()[0]!, "press")).toBe(true);
  const { call } = await open();
  await call("press", { ...SEND, name: "Next" });
  expect(await call("press_final", SEND)).toContain("needs_approval");
  expect(calls()).toEqual(["press"]);
});

test("a background task can neither see nor use it", async () => {
  const tasks = new TaskConnectors(store, manager);
  expect(await tasks.list(new AbortController().signal)).toEqual([]);
});

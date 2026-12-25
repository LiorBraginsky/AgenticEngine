import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { CatalogEntry, buildCatalogConnector, catalogView, macControlEntry } from "./catalog.js";
import { ConnectorTurn } from "./connector-plane.js";
import { resolveSpokenApproval } from "./answers.js";
import { ConnectorManager } from "./manager.js";
import { createMemoryConnectorSecrets } from "./secrets.js";
import { ConnectorStore } from "./store.js";
import { WORK_CALLS_MAX, WORK_IDLE_MS } from "./work.js";
import { TaskConnectors } from "./task-connectors.js";

const TOOLS = readFileSync(join(import.meta.dir, "../../../../packages/mac-helpers/control/tools.json"), "utf8");
const SEND = { app: "Mail", name: "Send", element: "1-4" };
const Heard = z.array(z.object({ name: z.string() }).passthrough());

let dir: string;
let manager: ConnectorManager;
let store: ConnectorStore;
let heard: string;
let clock: number;

beforeEach(async () => {
  clock = 1_000_000;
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
  const entry = CatalogEntry.parse(macControlEntry(program)[0]);
  const built = buildCatalogConnector(entry, {});
  if (!built.ok) throw new Error(built.message);
  store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
  await store.add(built.body);
  manager = new ConnectorManager({ store, port: () => 7777, catalog: [entry], now: () => clock });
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

const NEXT = { ...SEND, name: "Next" };
const yes = () => Promise.resolve("yes" as const);
const allow = async (turn: ConnectorTurn) => {
  const approval = manager.approvals.pending.take(turn.pendingApproval!.id)!;
  return { approval, outcome: await manager.approvals.run(approval, 5_000) };
};

test("looking is free; one yes covers the whole work, but not what cannot be taken back", async () => {
  const first = await open();
  await first.call("read_window", {});
  expect(calls()).toEqual(["read_window"]);
  expect(await first.call("press", NEXT)).toContain("needs_approval");
  expect(calls()).toEqual(["read_window"]);
  expect((await first.turn.showApp())?.app.tool_input).toMatchObject({ kind: "work", ask: "Let Engine control this Mac?" });
  await allow(first.turn);
  expect(calls()).toEqual(["read_window", "press"]);

  const next = await open();
  await next.call("press", NEXT);
  await next.call("type_text", { ...NEXT, text: "hi" });
  expect(calls()).toEqual(["read_window", "press", "press", "type_text"]);
  expect(await next.call("press_final", SEND)).toContain("needs_approval");
  expect(calls()).toHaveLength(4);
  expect(next.turn.pendingApproval).toMatchObject({ toolName: "press_final", arguments: SEND, kind: "final" });
});

test("what cannot be taken back is never allowed by words, only by the button", async () => {
  const { turn, call } = await open();
  await call("press_final", SEND);
  turn.settleApproval(await turn.showApp());
  expect(await resolveSpokenApproval(manager.approvals, "t", "yes", yes)).toMatchObject({ kind: "open" });
  expect(calls()).toEqual([]);
  await allow(turn);
  expect(calls()).toEqual(["press_final"]);
});

test("the permission is for this conversation only and ends after five minutes without actions, or at once when it is ended", async () => {
  const instance = store.instanceOf(store.list()[0]!.id);
  const id = store.list()[0]!.id;
  const { work } = manager.approvals;
  work.allow("t", id, instance);
  expect(await (await open()).call("press", NEXT)).toContain("Pressed");
  expect(work.covers("other", id, instance)).toBe(false);
  clock += WORK_IDLE_MS - 1;
  expect(work.covers("t", id, instance)).toBe(true);
  clock += 1;
  expect(await (await open()).call("press", NEXT)).toContain("needs_approval");
  work.allow("t", id, instance);
  work.end();
  expect(await (await open()).call("press", NEXT)).toContain("needs_approval");
  expect(calls()).toEqual(["press"]);
});

test("'that is enough' ends the permission: the tool for it exists only while there is something to end", async () => {
  const id = store.list()[0]!.id;
  const before = await open();
  expect(before.turn.tools.map((t) => t.name)).not.toContain("stop_control");
  expect(await before.call("stop_control", {})).toContain("unknown tool");
  manager.approvals.work.allow("t", id, store.instanceOf(id));
  const { turn, call } = await open();
  expect(turn.tools.map((t) => t.name)).toContain("stop_control");
  expect(await call("stop_control", {})).toContain('"ok":true');
  expect(manager.approvals.work.active).toBe(false);
  expect(await call("press", NEXT)).toContain("needs_approval");
  expect(calls()).toEqual([]);
});

test("a long work stops when the user says something new, and never takes more than its number of steps", async () => {
  const id = store.list()[0]!.id;
  manager.approvals.work.allow("t", id, store.instanceOf(id));
  const { call } = await open();
  for (let i = 0; i < WORK_CALLS_MAX; i++) await call("press", NEXT);
  expect(await call("press", NEXT)).toContain("limit reached");
  expect(calls()).toHaveLength(WORK_CALLS_MAX);
  const later = await open();
  manager.approvals.work.userSpoke();
  expect(await later.call("press", NEXT)).toContain("said something new");
  expect(later.turn.overtaken).toBe(true);
  expect(calls()).toHaveLength(WORK_CALLS_MAX);
});

test("control that is off is offered on a card; only the button turns it on, and the work can start at once", async () => {
  const rec = store.list()[0]!;
  store.update(rec.id, { enabled: false });
  const { turn, call } = await open();
  expect(turn.tools.map((t) => t.name)).toEqual(["turn_on_connector"]);
  expect(await call("turn_on_connector", { connector: "github" })).toContain("nothing with this id");
  expect(await call("turn_on_connector", { connector: "mac-control" })).toContain("needs_approval");
  turn.settleApproval(await turn.showApp());
  expect(await resolveSpokenApproval(manager.approvals, "t", "yes", yes)).toMatchObject({ kind: "open" });
  expect(store.get(rec.id)?.enabled).toBe(false);
  expect((await allow(turn)).outcome).toMatchObject({ ok: true });
  expect(store.get(rec.id)?.enabled).toBe(true);
  const after = await open();
  expect(after.turn.tools.map((t) => t.name)).not.toContain("turn_on_connector");
  expect(await after.call("open_app", { app: "Notes" })).toContain("Pressed");
});

test("control that was never added is added by the same card", async () => {
  await store.remove(store.list()[0]!.id);
  const { turn, call } = await open();
  await call("turn_on_connector", { connector: "mac-control" });
  await allow(turn);
  expect(store.list().map((r) => [r.name, r.enabled])).toEqual([["Control this Mac", true]]);
});

test("Always allow for ordinary presses does not cover the ones that cannot be taken back", async () => {
  expect(manager.allowTool(store.list()[0]!, "press")).toBe(true);
  const { call } = await open();
  await call("press", NEXT);
  expect(await call("press_final", SEND)).toContain("needs_approval");
  expect(calls()).toEqual(["press"]);
});

test("a background task can neither see nor use it", async () => {
  const tasks = new TaskConnectors(store, manager);
  expect(await tasks.list(new AbortController().signal)).toEqual([]);
});

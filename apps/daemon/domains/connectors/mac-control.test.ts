import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { CatalogEntry, buildCatalogConnector, catalogView, macControlEntry } from "./catalog.js";
import type { AboutToSend } from "./texts.js";
import { ConnectorTurn, type ConnectorTurnOpts } from "./connector-plane.js";
import { answerOf, resolveSpokenApproval } from "./answers.js";
import { connectorsRoutes } from "./http-routes.js";
import { ConnectorManager } from "./manager.js";
import { createMemoryConnectorSecrets } from "./secrets.js";
import { ConnectorStore } from "./store.js";
import { WORK_CALLS_MAX, WORK_IDLE_MS } from "./work.js";
import { TaskConnectors } from "./task-connectors.js";

const TOOLS = readFileSync(join(import.meta.dir, "../../../../packages/mac-helpers/control/tools.json"), "utf8");
const SECOND_LOOK = readFileSync(join(import.meta.dir, "../../../../packages/mac-helpers/control/fixtures/second-look.json"), "utf8");
const LOOK_FINAL = readFileSync(join(import.meta.dir, "../../../../packages/mac-helpers/control/fixtures/look-final.json"), "utf8");
const MOVED = readFileSync(join(import.meta.dir, "../../../../packages/mac-helpers/control/fixtures/moved.json"), "utf8");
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
    : params.arguments?.name === "Gone" ? { content: [{ type: "text", text: "The window has changed: private words" }], isError: true, _meta: { engine: { code: "window_changed" } } }
    : params.arguments?.name === "Odd" ? { content: [{ type: "text", text: "Pressed." }], _meta: { engine: { on: "private words" } } }
    : params.name === "switch_to" && params.arguments.app === "Notes" ? ${MOVED}
    : params.name === "switch_to" ? { content: [], isError: false, _meta: { engine: { moved: { from: { app: "Notes", window: 52 }, to: { app: "TextEdit", window: 41 } } } } }
    : params.name === "look_final" ? JSON.parse(JSON.stringify(${LOOK_FINAL}).replace("00a1", params.arguments.app === "Other" ? "00b2" : "00a1"))
    : params.name === "press" && params.arguments?.name === "Buy now" ? ${SECOND_LOOK}
    : { content: [{ type: "text", text: "Pressed." }], _meta: { engine: { code: null, on: "AXButton in page" } } };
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
const open = async (opts: ConnectorTurnOpts = {}): Promise<{ turn: ConnectorTurn; call: (tool: string, input: unknown) => Promise<string> }> => {
  const turn = await ConnectorTurn.open(manager, { threadId: "t", ...opts });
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
  return { approval, outcome: await manager.approvals.run(approval, 20_000) };
};

test("a move allowed on a card tells the next turn which window was in front, the way back says nothing, and a new request begins anew", async () => {
  const log = spyOn(console, "log");
  const first = await open();
  await first.call("switch_to", { app: "Notes" });
  const { approval, outcome } = await allow(first.turn);
  expect(answerOf(approval, outcome).note).toContain("In front when the user asked");
  expect(log.mock.calls.flat().join("\n")).toContain("switch_to allowed on a card: ok in com.apple.Notes");
  const later = await open({ goesOn: true });
  expect(later.turn.takeMaySayWhere()).toBe(true);
  expect(await later.call("switch_to", { app: "TextEdit" })).not.toContain("In front when the user asked");
  const away = await later.call("switch_to", { app: "Notes" });
  expect(away).toContain("In front when the user asked");
  expect(away).toContain("TextEdit");
  const anew = await open();
  expect(anew.turn.takeMaySayWhere()).toBe(false);
  expect(await anew.call("switch_to", { app: "TextEdit" })).toContain("In front when the user asked");
  log.mockRestore();
});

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

test("Enter that may send something asks each time; Enter that only looks something up does not", async () => {
  const first = await open();
  await first.call("press", NEXT);
  await allow(first.turn);
  const next = await open();
  await next.call("press_enter", { ...NEXT, name: "Address" });
  const message = { ...SEND, name: "Message", text: "See you at 5" };
  expect(await next.call("press_enter_final", message)).toContain("needs_approval");
  expect(next.turn.pendingApproval).toMatchObject({ toolName: "press_enter_final", kind: "final", arguments: message });
  expect(calls()).toEqual(["press", "press_enter"]);
});

test("while a button is waited for, nothing changes what the user was shown", async () => {
  const first = await open();
  await first.call("press", NEXT);
  await allow(first.turn);
  const { call } = await open();
  await call("press_final", SEND);
  expect(await call("type_text", { ...NEXT, text: "other words", replace: true })).toContain("waits for the user");
  await call("read_window", {});
  expect(calls()).toEqual(["press", "read_window"]);
});

test("a button shown before something else was done allows nothing any more", async () => {
  const first = await open();
  await first.call("press", NEXT);
  await allow(first.turn);
  const asked = await open();
  await asked.call("press_final", SEND);
  const next = await open();
  await next.call("read_window", {});
  expect(manager.approvals.pending.forThread("t")).toHaveLength(1);
  await next.call("type_text", { ...NEXT, text: "other words" });
  expect(manager.approvals.pending.take(asked.turn.pendingApproval!.id)).toBeUndefined();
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
  const { id, instance } = only();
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
  const before = await open();
  expect(before.turn.tools.map((t) => t.name)).not.toContain("stop_control");
  expect(await before.call("stop_control", {})).toContain("unknown tool");
  const { turn, call } = await atWork();
  expect(turn.tools.map((t) => t.name)).toContain("stop_control");
  expect(await call("stop_control", {})).toContain('"ok":true');
  expect(manager.approvals.work.active).toBe(false);
  expect(await call("press", NEXT)).toContain("needs_approval");
  expect(calls()).toEqual([]);
});

test("a long work stops when the user says something new, and never takes more than its number of steps", async () => {
  const { call } = await atWork();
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

const only = (): { id: string; instance: string | undefined } => ({ id: store.list()[0]!.id, instance: store.instanceOf(store.list()[0]!.id) });

test("steps the model asked for at once run one after another, and Stop ends the ones that wait", async () => {
  const { id, instance } = only();
  const { work } = manager.approvals;
  work.allow("t", id, instance);
  const { call } = await open();
  const first = call("press", NEXT);
  const stopped = first.then(() => work.end());
  const second = call("type_text", { ...NEXT, text: "hi" });
  expect(await first).toContain("Pressed");
  await stopped;
  expect(await second).toContain("The work was stopped");
  expect(calls()).toEqual(["press"]);
  expect(manager.status(id).status).not.toBe("ready");
  expect(await (await open()).call("press", NEXT)).toContain("needs_approval");
});

test("without a permission windows are read only for what the user asked, not after outside text", async () => {
  const unasked = await ConnectorTurn.open(manager, { threadId: "t", asked: false });
  const read = unasked.tools.find((t) => t.name.endsWith("__read_window"))!.name;
  expect(await unasked.dispatch(read, {})).toContain("Nothing was read");
  const { turn, call } = await open();
  expect(await call("list_windows", {})).toContain("Pressed");
  expect(await call("read_window", {})).toContain("Pressed");
  turn.sawOutsideText();
  expect(await call("read_window", {})).toContain("Nothing was read");
  manager.approvals.work.allow("t", only().id, only().instance);
  expect(await call("read_window", {})).toContain("Pressed");
  expect(calls()).toEqual(["list_windows", "read_window", "read_window"]);
});

test("the screen shows that Engine acts also while it only reads", async () => {
  const states: string[] = [];
  manager.approvals.work.onChange = (state) => states.push(state);
  await (await open()).call("read_window", {});
  expect(states).toEqual(["acting", "off"]);
});

test("what cannot be taken back asks whatever the user chose for the tool in Settings", async () => {
  store.update(only().id, { tools: { press_final: "auto" } });
  const { call } = await open();
  expect(await call("press_final", SEND)).toContain("needs_approval");
  expect(calls()).toEqual([]);
});

test("a yes that is still being understood when the user presses Stop allows nothing", async () => {
  const { turn, call } = await open();
  await call("press", NEXT);
  turn.settleApproval(await turn.showApp());
  const answered = await resolveSpokenApproval(manager.approvals, "t", "yes", () => {
    manager.approvals.work.end();
    return yes();
  });
  expect(answered).toMatchObject({ kind: "declined" });
  expect(calls()).toEqual([]);
  expect(manager.approvals.work.active).toBe(false);
});

test("a press that got no answer is not called undone, before a card and after it", async () => {
  const { turn, call } = await open();
  await call("press", NEXT);
  turn.settleApproval(await turn.showApp());
  const silent = spyOn(manager, "callChecked").mockResolvedValue({ ok: false, error: "call_failed", message: "call timed out" });
  try {
    const answered = await resolveSpokenApproval(manager.approvals, "t", "yes", yes);
    expect(answered).toMatchObject({ kind: "failed", note: expect.stringContaining("may have been done") });
    expect(await (await open()).call("press", NEXT)).toContain("may have been done");
    silent.mockRejectedValue(new Error("connector call timed out after 30s"));
    expect(await (await open()).call("press", NEXT)).toContain("may have been done");
  } finally {
    silent.mockRestore();
  }
});

test("a card that turns seeing on does nothing when it is on already", async () => {
  let isOn = false;
  let turned = 0;
  const turnOn = (): boolean => {
    turned += 1;
    isOn = true;
    return true;
  };
  manager.approvals.switches = () => [{ id: "see_screen", name: "See the screen", ask: "Turn on?", note: "", when: "", isOn, turnOn }];
  const card = { threadId: "t", connectorId: "engine", connectorInstance: undefined, toolName: "see_screen", arguments: {}, kind: "turn_on" } as const;
  expect(await manager.approvals.run(card, 5_000)).toMatchObject({ ok: true });
  expect(await manager.approvals.run(card, 5_000)).toMatchObject({ ok: true });
  expect(turned).toBe(1);
});

const startAnew = (command: string): ConnectorManager => {
  const entry = CatalogEntry.parse(macControlEntry(command)[0]);
  return new ConnectorManager({ store, port: () => 7777, catalog: [entry], now: () => clock });
};

test("when the app was moved, control starts from its new place; another program of that name is not touched", async () => {
  const commandNow = (): unknown => store.list().map((r) => (r.transport.type === "stdio" ? r.transport.command : undefined))[0];
  await startAnew("/Applications/Engine.app/other").closeAll();
  expect(commandNow()).toBe(join(dir, "mac-control"));
  await startAnew("/Applications/Engine.app/mac-control").closeAll();
  expect(commandNow()).toBe("/Applications/Engine.app/mac-control");
});

test.each([["mac-control", "Engine Control"], ["agentic-daemon", "Engine Core"]])("a connector added when its program was called %s starts from %s, and stays on", async (before, after) => {
  const { id } = only();
  store.moveProgram(id, `/Applications/Engine.app/${before}`);
  const command = `/Applications/Engine.app/${after}`;
  await startAnew(command).closeAll();
  expect(store.list()).toMatchObject([{ id, enabled: true, transport: { command } }]);
});

test("control that does not start stays off, so it is offered again", async () => {
  store.update(only().id, { enabled: false });
  const broken = startAnew(join(dir, "gone", "mac-control"));
  const run = await broken.approvals.run({ threadId: "t", connectorId: "engine", connectorInstance: undefined, toolName: "mac-control", arguments: {}, kind: "turn_on" }, 5_000);
  expect(run).toMatchObject({ ok: false });
  expect(store.list()[0]!.enabled).toBe(false);
  expect(broken.approvals.offers()).toHaveLength(1);
  await broken.closeAll();
});

test("over HTTP: the overlay can ask whether Engine controls the Mac, and Always allow is refused for a whole piece of work", async () => {
  const appsCall = connectorsRoutes({ store, manager, openLink: () => Promise.resolve(false) }).routes["connectors.apps-call"];
  if (typeof appsCall !== "function") throw new Error("the route takes a request");
  const post = async (tool_name: string, args: object): Promise<{ status: number; body: string }> => {
    const url = new URL("http://127.0.0.1:7777/connectors/apps/call");
    const req = new Request(url.href, { method: "POST", body: JSON.stringify({ connector_id: "engine", tool_name, arguments: args }) });
    const res = await appsCall(req, { url, params: {} });
    return { status: res.status, body: await res.text() };
  };
  expect((await post("work_state", {})).body).toContain('"off"');
  const { turn, call } = await open();
  await call("press", NEXT);
  expect((await post("approve_always", { approval_id: turn.pendingApproval!.id })).status).toBe(403);
  expect(calls()).toEqual([]);
  manager.approvals.work.allow("t", only().id, only().instance);
  expect((await post("work_state", {})).body).toContain('"on"');
  await post("stop_control", {});
  expect((await post("work_state", {})).body).toContain('"off"');
});

test.each(["turned off", "removed"])("control that is %s in Settings loses its permission, its waiting card and its light at once, and has no permission when it comes back", async (how) => {
  const { routes } = connectorsRoutes({ store, manager, openLink: () => Promise.resolve(false) });
  const settings = async (route: "connectors.update" | "connectors.remove", body?: object): Promise<number> => {
    const serve = routes[route];
    if (typeof serve !== "function") throw new Error("the route takes a request");
    const url = new URL(`http://127.0.0.1:7777/connectors/${id}`);
    return (await serve(new Request(url.href, { method: body ? "PATCH" : "DELETE", ...(body ? { body: JSON.stringify(body) } : {}) }), { url, params: { id } })).status;
  };
  const { id, instance } = only();
  const { work, pending } = manager.approvals;
  const asked = await open();
  await asked.call("press", NEXT);
  const lights: string[] = [];
  work.onChange = (state) => lights.push(state);
  work.allow("other", id, instance);
  const midway = await open({ threadId: "other" });

  expect(how === "removed" ? await settings("connectors.remove") : await settings("connectors.update", { enabled: false })).toBeLessThan(300);
  expect(work.active).toBe(false);
  expect(lights).toEqual(["on", "off"]);
  expect(pending.take(asked.turn.pendingApproval!.id)).toBeUndefined();
  expect(await midway.call("press", NEXT)).toContain("The work was stopped");

  if (how === "turned off") {
    expect(await settings("connectors.update", { enabled: true })).toBe(200);
    expect(work.covers("other", id, instance)).toBe(false);
    expect(await manager.readyWithin(id, 10_000)).toBe(true);
    expect(await (await open({ threadId: "other" })).call("press", NEXT)).toContain("needs_approval");
  }
  expect(calls()).toEqual([]);
});

test("turning another connector off does not end the work on the Mac", async () => {
  const added = await store.add({ name: "Notes", transport: { type: "stdio", command: "/bin/false" } });
  if (!added.ok) throw new Error(added.message);
  const serve = connectorsRoutes({ store, manager, openLink: () => Promise.resolve(false) }).routes["connectors.update"];
  if (typeof serve !== "function") throw new Error("the route takes a request");
  const { id, instance } = only();
  manager.approvals.work.allow("t", id, instance);
  const url = new URL(`http://127.0.0.1:7777/connectors/${added.record.id}`);
  expect((await serve(new Request(url.href, { method: "PATCH", body: JSON.stringify({ enabled: false }) }), { url, params: { id: added.record.id } })).status).toBe(200);
  expect(manager.approvals.work.covers("t", id, instance)).toBe(true);
});

test("the log tells which tool ran, how it ended and how long it took, and nothing of what was in it", async () => {
  const first = await open();
  await first.call("press", NEXT);
  await allow(first.turn);
  const { call } = await open();
  const log = spyOn(console, "log").mockImplementation(() => undefined);
  try {
    await call("press", NEXT);
    await call("press", { ...NEXT, name: "Gone" });
    await call("press", { ...NEXT, name: "Odd" });
    await call("press", "not an object");
    const lines = log.mock.calls.map((c) => c.join(" ").replace(/^(\[connectors\] )[^/]+/, "$1id"));
    expect(lines.map((l) => l.replace(/\d+ ms$/, "N ms"))).toEqual([
      "[connectors] id/press ok on AXButton in page N ms",
      "[connectors] id/press failed window_changed N ms",
      "[connectors] id/press ok N ms",
      "[connectors] id/press not run: bad_arguments",
    ]);
  } finally {
    log.mockRestore();
  }
});

test("the log also tells how a press that was allowed on a card went", async () => {
  const { turn, call } = await open();
  await call("press_final", { ...SEND, name: "Gone" });
  const log = spyOn(console, "log").mockImplementation(() => undefined);
  try {
    await allow(turn);
    expect(log.mock.calls.map((c) => c.join(" ").replace(/^(\[connectors\] )[^/]+/, "$1id"))).toEqual(["[connectors] id/press_final allowed on a card: failed window_changed"]);
  } finally {
    log.mockRestore();
  }
});

const BUY = { app: "Safari", name: "Buy now", element: "1-2" };
const atWork = async () => {
  manager.approvals.work.allow("t", only().id, only().instance);
  return open();
};

test("a press that needs a second look is done only when the look says that it can be taken back", async () => {
  const looks: unknown[] = [];
  const { turn, call } = await atWork();
  expect(turn.tools.some((t) => t.name.includes("press_checked"))).toBe(false);
  expect(JSON.parse(await call("press", BUY))).toMatchObject({ ok: false, content: "Nothing was pressed." });
  for (const safe of [false, true]) {
    manager.approvals.canBeTakenBack = async (look) => (looks.push(look), safe);
    expect(JSON.parse(await call("press", BUY))).toMatchObject({ ok: safe });
  }
  expect(calls()).toEqual(["press", "press", "press", "press_checked"]);
  expect(looks[0]).toMatchObject({ name: "Buy now", around: ["Total: 40 EUR"] });
});

test("nothing is pressed when the person says something new, or ends the work, during the second look", async () => {
  for (const interrupt of [() => manager.approvals.work.userSpoke(), () => manager.approvals.work.end()]) {
    writeFileSync(heard, "");
    const { call } = await atWork();
    manager.approvals.canBeTakenBack = async () => (interrupt(), true);
    expect(JSON.parse(await call("press", BUY))).toMatchObject({ ok: false });
    expect(calls()).toEqual(["press"]);
    expect(await manager.readyWithin(store.list()[0]!.id, 10_000)).toBe(true);
  }
});

test("the first press, allowed with the whole work on a card, gets its second look too", async () => {
  manager.approvals.canBeTakenBack = async () => true;
  const { turn, call } = await open();
  await call("press", BUY);
  expect((await allow(turn)).outcome.ok).toBe(true);
  expect(calls()).toEqual(["press", "press_checked"]);
});

test("without time left for a press after the second look, nothing more is pressed", async () => {
  manager.approvals.canBeTakenBack = async () => true;
  await atWork();
  const { id: connectorId } = store.list()[0]!;
  const run = (deadlineMs: number) => manager.approvals.run({ connectorId, toolName: "press", arguments: BUY, connectorInstance: store.instanceOf(connectorId), threadId: "t" }, deadlineMs);
  expect(await run(8_900)).toMatchObject({ ok: true, result: { isError: true } });
  expect(calls()).toEqual(["press"]);
  await run(60_000);
  expect(calls()).toEqual(["press", "press", "press_checked"]);
});

test("the press after a second look is not shown in Settings and only Engine itself can call it", async () => {
  await atWork();
  const record = store.list()[0]!;
  expect(manager.view(record).tools.map((t) => t.name)).not.toContain("press_checked");
  expect(await manager.callChecked(record.id, "press_checked", BUY, { allowAsk: false, deadlineMs: 10_000 })).toMatchObject({ ok: false, error: "not_allowed" });
  expect(calls()).toEqual([]);
});

const IN_CHAT = { ...SEND, app: "Chats" };
const TEXT = { app: "Chats", name: "Message", element: "1-5", text: "See you at 5" };
const judged = (answer: () => { does: "safe" | "final" } | { does: "sends"; line?: string }): void => {
  manager.approvals.whatItDoes = async () => answer();
};
const say = async (turn: ConnectorTurn): Promise<unknown> => {
  turn.settleApproval(await turn.showApp());
  return resolveSpokenApproval(manager.approvals, "t", "yes", yes);
};

const asks = (work: boolean, sending: boolean) => {
  const about: AboutToSend[] = [];
  const askedFor = (manager.approvals.askedFor = { work: async () => work, sending: async (_: unknown, what: AboutToSend) => (about.push(what), sending) });
  return { about, work: spyOn(askedFor, "work") };
};
const asking = (now: string) => open({ said: { now, before: [], engine: "" } });

test("what the user asked for is done and sent without a card, also after outside text, and to the chat that was looked at", async () => {
  judged(() => ({ does: "sends", line: "Ann" }));
  const { about, work } = asks(true, true);
  const { turn, call } = await asking("write Ann that I come at 5");
  turn.sawOutsideText();
  await call("read_window", {});
  await call("type_text", { ...TEXT, replace: true });
  expect(await call("press_final", IN_CHAT)).toContain("Pressed");
  await call("press_enter_final", { ...TEXT, text: "Bring tea" });
  for (let i = 0; i < WORK_CALLS_MAX; i++) await call("press", NEXT);
  expect(turn.pendingApproval).toBeUndefined();
  expect(calls().slice(0, 5)).toEqual(["read_window", "type_text", "look_final", "look_final", "press_same_place"]);
  expect(calls().filter((c) => c !== "look_final")).toHaveLength(WORK_CALLS_MAX);
  expect(work).toHaveBeenCalledTimes(1);
  const wrote = [{ app: "Chats", field: "Message", text: "See you at 5", in_place_of_all_before: true as const }];
  const chat = { app: "Chats", window: "Chats", page: "https://chat.example/", press: "Send", does: "sends", to: "Ann", field_holds: "I come at 5", opened: [] as string[] } as const;
  expect(about).toStrictEqual([
    { ...chat, wrote, sent_already: [] },
    { ...chat, wrote: [{ app: "Chats", field: "Message", text: "Bring tea" }], sent_already: [{ to: "Ann", wrote }] },
  ]);
  const again = await asking("again");
  expect(await again.call("press_enter_final", TEXT)).toContain("Pressed");
  expect(await again.call("press_enter_final", TEXT)).toContain("say yes");
});

test("the check before a send is told which part of a draft was corrected", async () => {
  judged(() => ({ does: "sends", line: "Ann" }));
  const { about } = asks(true, true);
  const { call } = await asking("write Ann that I come at 5, not at 4");
  await call("type_text", { ...TEXT, text: "5", old_text: "4" });
  await call("press_final", IN_CHAT);
  expect(about.at(-1)?.wrote).toEqual([{ app: "Chats", field: "Message", text: "5", in_place_of: "4" }]);
});

test("what the user did not ask for takes a yes each time, and a yes to one send allows no other", async () => {
  judged(() => ({ does: "sends", line: "Ann" }));
  asks(false, false);
  const first = await asking("what is on this page?");
  expect(await first.call("press", NEXT)).toContain("needs_approval");
  expect(first.turn.pendingApproval).toMatchObject({ kind: "work" });
  for (let i = 1; i <= 2; i++) {
    await atWork();
    const { turn, call } = await asking("write a draft");
    const waits = await call("press_enter_final", TEXT);
    expect(waits).toContain("say yes");
    expect(waits).toContain("could not confirm from the user's own words");
    expect((await turn.showApp())?.app.tool_input).toMatchObject({ kind: "send", ask: "Send to “Ann”?", arguments_summary: expect.stringContaining("See you at 5") });
    expect(await say(turn)).toMatchObject({ kind: "ran" });
    expect(calls().filter((c) => c === "press_same_place")).toHaveLength(i);
  }
});

test("without words of the user nothing counts as asked for, and neither does it after they spoke or stopped the work", async () => {
  judged(() => ({ does: "sends", line: "Ann" }));
  const { work } = asks(true, true);
  expect(await (await open()).call("press", NEXT)).toContain("needs_approval");
  expect(await (await atWork()).call("press_final", SEND)).toContain("needs_approval");
  expect(work).not.toHaveBeenCalled();
  manager.approvals.work.end();
  const spoke = await asking("open Notes");
  work.mockImplementation(async () => (manager.approvals.work.userSpoke(), true));
  expect(await spoke.call("press", NEXT)).toContain("said something new");
  work.mockImplementation(async () => true);
  await atWork();
  const stopped = await asking("that is enough");
  await stopped.call("stop_control", {});
  expect(await stopped.call("press", NEXT)).toContain("needs_approval");
  expect(manager.approvals.work.active).toBe(false);
  expect(calls()).toEqual(["look_final"]);
});

test("a send that is not to a named chat tak a spoken yes each time", async () => {
  judged(() => ({ does: "sends" }));
  for (let i = 1; i <= 2; i++) {
    const { turn, call } = await atWork();
    expect(await call("press_final", SEND)).toContain("needs_approval");
    expect(await say(turn)).toMatchObject({ kind: "ran" });
    expect(calls().filter((c) => c === "press_final")).toHaveLength(i);
  }
});

test("what deletes or pays takes the button each time, also when the user asked for it", async () => {
  judged(() => ({ does: "final" }));
  asks(true, true);
  for (let i = 1; i <= 2; i++) {
    const { turn, call } = await asking("delete it");
    await call("press_final", { ...SEND, name: "Delete" });
    expect(turn.pendingApproval).toMatchObject({ kind: "final" });
    expect(await say(turn)).toMatchObject({ kind: "open" });
    await allow(turn);
    expect(calls().filter((c) => c === "press_final")).toHaveLength(i);
  }
});

test("what the model calls final and the look calls safe goes without a card, unless a text that Engine wrote still waits", async () => {
  judged(() => ({ does: "safe" }));
  await atWork();
  asks(true, false);
  const { turn, call } = await asking("write a note");
  expect(await call("press_final", { ...IN_CHAT, name: "Next" })).toContain("Pressed");
  await call("type_text", TEXT);
  expect(await call("press_final", { ...IN_CHAT, name: "Next" })).toContain("say yes");
  expect((await turn.showApp())?.app.tool_input).toMatchObject({ kind: "send", ask: "Press “Next”?" });
  expect(await say(turn)).toMatchObject({ kind: "ran" });
  expect(calls()).toEqual(["look_final", "press_final", "type_text", "look_final", "press_final"]);
});

test("when the window cannot be looked at, or the person speaks meanwhile, nothing is sent without the button", async () => {
  judged(() => ({ does: "sends", line: "Ann" }));
  const gone = await atWork();
  await gone.call("press_final", { ...SEND, name: "Gone" });
  expect(gone.turn.pendingApproval).toMatchObject({ kind: "final" });
  judged(() => (manager.approvals.work.userSpoke(), { does: "sends", line: "Ann" }));
  const { turn, call } = await atWork();
  expect(await call("press_final", SEND)).toContain("said something new");
  expect(turn.pendingApproval).toBeUndefined();
  expect(calls()).toEqual(["look_final", "look_final"]);
});

test("after outside text and without a permission the window is not looked at for a card", async () => {
  judged(() => ({ does: "sends", line: "Ann" }));
  const { turn, call } = await open();
  turn.sawOutsideText();
  await call("press_final", SEND);
  expect(turn.pendingApproval).toMatchObject({ kind: "final" });
  expect(calls()).toEqual([]);
});

test("Stop closes a card that asks to send, so a later yes sends nothing", async () => {
  judged(() => ({ does: "sends", line: "Ann" }));
  const { turn, call } = await atWork();
  await call("press_enter_final", TEXT);
  turn.settleApproval(await turn.showApp());
  manager.approvals.work.end();
  expect(await resolveSpokenApproval(manager.approvals, "t", "yes", yes)).toBeUndefined();
  expect(calls()).toEqual(["look_final"]);
});

test("every action on the Mac that the model can call has its own words for History", async () => {
  const turn = await ConnectorTurn.open(manager, { threadId: "words" });
  const names = turn.tools.map((t) => t.name).filter((n) => turn.describe(n) !== undefined);
  expect(names.length).toBeGreaterThan(8);
  expect(names.filter((n) => turn.describe(n)?.did === undefined)).toEqual([]);
  turn.abandon();
});

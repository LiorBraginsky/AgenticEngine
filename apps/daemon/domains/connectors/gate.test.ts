import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UserWords } from "./asked.js";
import { buildCatalogConnector, CatalogEntry, macControlEntry } from "./catalog.js";
import type { ApprovedCall } from "./connector-plane.js";
import { ConnectorGate } from "./gate.js";
import { createMemoryConnectorSecrets } from "./secrets.js";
import { ConnectorStore } from "./store.js";

const SAID: UserWords = { now: "write Ann that I come at 5", before: [], engine: "" };
const ANN = { id: "00000000000000a1", text: "Ann" };
const TEXT = { app: "Chats", name: "Message", element: "1-5", text: "I come at 5" };
const SEND = { app: "Chats", name: "Send", element: "1-4" };
const LOOK = { app: "Chats", window: "Chats", page: "", role: "AXButton", name: "Send", around: [] };
const said = (text: string, isError = false) => ({ ok: true as const, result: { content: [{ type: "text", text }], isError } });

let dir: string;
let store: ConnectorStore;
let gate: ConnectorGate;
let order: string[];
let looked: () => { ok: true; result: unknown } | { ok: false; error: "call_failed"; message: string };
let pressed: typeof looked;
let starts: () => boolean;
let asked: boolean;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gate-"));
  [order, asked, starts] = [[], true, () => true];
  looked = () => ({ ok: true, result: { content: [], isError: false, _meta: { engine: { look: LOOK, lines: [ANN], holds: TEXT.text } } } });
  pressed = () => said("Done.");
  store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
  const callChecked = async (_: string, tool: string) => (order.push(tool), tool === "look_final" ? looked() : pressed());
  gate = new ConnectorGate({ store, catalog: [entry()], now: Date.now, connectors: { callChecked, readyWithin: async () => (order.push("start"), starts()) } });
  gate.whatItDoes = async () => (order.push("what it does"), { does: "sends", line: "Ann" });
  gate.askedFor = { work: async () => true, sending: async (_, { does, to }) => (order.push(`asked: ${does} ${to}`), asked) };
});
afterEach(() => {
  gate.work.end();
  rmSync(dir, { recursive: true, force: true });
});

const entry = (): CatalogEntry => CatalogEntry.parse(macControlEntry(join(dir, "mac-control"))[0]);
const added = async (): Promise<string> => {
  const built = buildCatalogConnector(entry(), {});
  if (!built.ok) throw new Error(built.message);
  await store.add(built.body);
  return store.list()[0]!.id;
};
const send = (connectorId: string, over: Partial<ApprovedCall> = {}): ApprovedCall => ({ threadId: "t", connectorId, toolName: "press_final", arguments: SEND, ...over });
const turnOn = (toolName: string): ApprovedCall => ({ threadId: "t", connectorId: "engine", toolName, arguments: {}, kind: "turn_on" });

test("without a model to ask, or for an ordinary connector, a press takes the button and nothing is looked at", async () => {
  const id = await added();
  expect(await gate.judge(send("another"), 20_000, SAID)).toStrictEqual({ card: "final" });
  gate.whatItDoes = undefined;
  expect(await gate.judge(send(id), 20_000, SAID)).toStrictEqual({ card: "final" });
  expect(order).toStrictEqual([]);
});

test("a window that cannot be looked at takes the button, and stops a plan with what the program said", async () => {
  const id = await added();
  const moved = said("It has changed.", true);
  for (const [answer, told] of [[moved, moved.result], [{ ok: false, error: "call_failed", message: "gone" }, undefined]] as const) {
    looked = () => answer;
    expect(await gate.judge(send(id), 20_000, SAID)).toStrictEqual({ card: "final" });
    expect(await gate.judge(send(id, { inPlan: true }), 20_000, SAID)).toStrictEqual({ does: "stops", told });
  }
  expect(order).toStrictEqual(["look_final", "look_final", "look_final", "look_final"]);
});

test("the window is looked at first, then both questions are asked, and a second question only for another answer than foreseen", async () => {
  const id = await added();
  expect(await gate.judge(send(id), 20_000, SAID)).toMatchObject({ does: "sends", place: { id: ANN.id, line: "Ann" } });
  expect(order).toStrictEqual(["look_final", "asked: sends Ann", "what it does"]);
  order = [];
  gate.whatItDoes = async () => ({ does: "safe" });
  await gate.run({ ...send(id), toolName: "type_text", arguments: TEXT }, 20_000);
  expect(await gate.judge(send(id), 20_000, SAID)).toStrictEqual({ does: "safe" });
  expect(order).toStrictEqual(["type_text", "look_final", "asked: sends Ann", "asked: safe "]);
  asked = false;
  expect(await gate.judge(send(id), 20_000, SAID)).toStrictEqual({ card: "send", does: "safe", place: undefined, why: "not_asked" });
});

test("what the look calls final takes the button although it was asked for, and nobody's words clear nothing", async () => {
  const id = await added();
  expect(await gate.judge(send(id), 20_000)).toStrictEqual({ card: "send", does: "sends", place: { id: ANN.id, line: "Ann" }, why: "not_asked" });
  gate.whatItDoes = async () => ({ does: "safe" });
  expect(await gate.judge(send(id), 20_000)).toStrictEqual({ card: "send", does: "safe", place: undefined, why: "not_asked" });
  gate.whatItDoes = async () => ({ does: "final" });
  expect(await gate.judge(send(id), 20_000, SAID)).toStrictEqual({ card: "final", looked: true });
});

test("the same text goes to the same place a second time only with a yes", async () => {
  const id = await added();
  const type = { ...send(id), toolName: "type_text", arguments: TEXT };
  await gate.run(type, 20_000);
  const first = await gate.judge(send(id), 20_000, SAID);
  if (first.card !== undefined || first.does !== "sends") throw new Error("not cleared");
  await gate.run(send(id, { sends: true, seen: first.seen, ...(first.place ? { place: first.place } : {}) }), 20_000);
  expect(order.slice(-2)).toStrictEqual(["look_final", "press_same_place"]);
  await gate.run(type, 20_000);
  expect(await gate.judge(send(id), 20_000, SAID)).toMatchObject({ card: "send", does: "sends" });
});

test("a send that is not as it was seen is refused before it and noted nowhere as sent", async () => {
  const id = await added();
  await gate.run({ ...send(id), toolName: "type_text", arguments: TEXT }, 20_000);
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    const answer = await gate.run(send(id, { sends: true, seen: "another", kind: "send" }), 20_000);
    expect(answer).toMatchObject({ ok: true, result: { isError: true, _meta: { engine: { code: "window_changed" } } } });
    expect(log.mock.calls.flat()).toStrictEqual([`[connectors] ${id}/press_final allowed on a card: failed window_changed`]);
  } finally {
    log.mockRestore();
  }
  expect(order).toStrictEqual(["type_text", "look_final"]);
  expect(await gate.judge(send(id), 20_000, SAID)).toMatchObject({ does: "sends", place: { line: "Ann" } });
});

test("Engine's own switches are offered before connectors, and what is on is not offered", async () => {
  let isOn = false;
  const own = { id: "see", name: "See", ask: "Turn on?", note: "", when: "looking" };
  gate.switches = () => [{ ...own, isOn, turnOn: () => (isOn = false) }];
  const control = entry();
  expect(gate.offers()).toStrictEqual([own, { id: control.id, name: control.name, ...control.offer! }]);
  expect(await gate.run(turnOn("see"), 20_000)).toStrictEqual({ ok: false, error: "call_failed", message: "See could not be turned on" });
  isOn = true;
  await added();
  expect(gate.offers()).toStrictEqual([]);
});

test("turning on gives the permission for the work, but not when the person pressed Stop while it started", async () => {
  const { id, name } = entry();
  starts = () => (gate.work.end(), true);
  expect(await gate.run(turnOn(id), 20_000)).toMatchObject({ ok: true });
  const record = store.list()[0]!;
  expect([record.enabled, gate.work.covers("t", record.id, store.instanceOf(record.id))]).toStrictEqual([true, false]);
  store.update(record.id, { enabled: false });
  starts = () => false;
  expect(await gate.run(turnOn(id), 20_000)).toStrictEqual({ ok: false, error: "call_failed", message: `${name} did not start, so it stays off` });
  expect(store.get(record.id)?.enabled).toBe(false);
  starts = () => true;
  expect(await gate.run(turnOn(id), 20_000)).toMatchObject({ ok: true });
  expect(gate.work.covers("t", record.id, store.instanceOf(record.id))).toBe(true);
  expect(await gate.run(turnOn("unknown"), 20_000)).toMatchObject({ ok: false, error: "not_found" });
});

test("a permission given on a card begins at once, so a Stop right after it ends it", async () => {
  const id = await added();
  const running = gate.run({ ...send(id), toolName: "press", kind: "work" }, 20_000);
  gate.work.end();
  await running;
  expect(gate.work.covers("t", id, undefined)).toBe(false);
});

const cleared = async (id: string): Promise<ApprovedCall> => {
  const judged = await gate.judge(send(id), 20_000, SAID);
  if (judged.card !== undefined || judged.does !== "sends") throw new Error("not cleared");
  return send(id, { sends: true, seen: judged.seen, ...(judged.place ? { place: judged.place } : {}) });
};

test("Stop or speech during the last look before a send stops the send", async () => {
  const id = await added();
  const look = looked;
  for (const stop of [() => gate.work.end(), () => gate.work.userSpoke(), () => gate.work.speechBegan()]) {
    looked = look;
    const ready = await cleared(id);
    looked = () => (stop(), look());
    expect(await gate.run(ready, 20_000)).toMatchObject({ result: { _meta: { engine: { code: "window_changed" } } } });
  }
  expect(order).not.toContain("press_same_place");
});

test("a refused send is not noted as sent, one that got no answer is", async () => {
  const id = await added();
  const type = () => gate.run({ ...send(id), toolName: "type_text", arguments: TEXT }, 20_000);
  await type();
  pressed = () => said("Another window.", true);
  await gate.run(await cleared(id), 20_000);
  pressed = () => said("Done.");
  await type();
  const again = await cleared(id);
  pressed = () => ({ ok: false, error: "call_failed", message: "no answer" });
  await gate.run(again, 20_000);
  pressed = () => said("Done.");
  await type();
  expect(await gate.judge(send(id), 20_000, SAID)).toMatchObject({ card: "send", does: "sends", why: "sent_before" });
});

test("after a send without a place that failed the check, a no keeps the card and a new request does not", async () => {
  const id = await added();
  gate.whatItDoes = async () => ({ does: "sends" });
  await gate.run(send(id, { sends: true, seen: "another" }), 20_000);
  gate.newRequest("t", true);
  expect(await gate.judge(send(id), 20_000, SAID)).toMatchObject({ card: "send", why: "window_moved" });
  gate.newRequest("t");
  expect(await gate.judge(send(id), 20_000, SAID)).toMatchObject({ does: "sends", place: undefined });
});

test("speech that begins during a second look stops a press in a plan, and lets a single one go on", async () => {
  const id = await added();
  const press = { ...send(id), toolName: "press" };
  gate.canBeTakenBack = async () => (gate.work.speechBegan(), true);
  pressed = () => (order.at(-1) === "press" ? { ok: true, result: { content: [], isError: true, _meta: { engine: { code: "second_look", then: "press_checked", look: LOOK } } } } : said("Done."));
  await gate.run({ ...press, inPlan: true }, 20_000);
  expect(order).toStrictEqual(["press"]);
  await gate.run(press, 20_000);
  expect(order).toStrictEqual(["press", "press", "press_checked"]);
});

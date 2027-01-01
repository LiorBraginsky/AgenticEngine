import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveSpokenApproval } from "./answers.js";
import { likelyPlace } from "./asked.js";
import { CatalogEntry, buildCatalogConnector, macControlEntry } from "./catalog.js";
import { ConnectorTurn, type ConnectorToolPort } from "./connector-plane.js";
import { ConnectorGate } from "./gate.js";
import { createMemoryConnectorSecrets } from "./secrets.js";
import { ConnectorStore } from "./store.js";
import type { AboutToSend } from "./texts.js";

const LINES = [{ id: "00000000000000a1", text: "Ann" }];
const TEXT = { app: "Chats", name: "Message", element: "1-5", text: "I come at 5" };
const SEND = { app: "Chats", name: "Send", element: "1-4" };

let dir: string;
let gate: ConnectorGate;
let port: ConnectorToolPort;
let done: string[];
let about: AboutToSend[];
let window: { holds: string | null; around: string[]; lines: typeof LINES };
let wanted: boolean;
let onSending: () => void;
let looks: number;
let onLook: (n: number) => unknown;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "asked-"));
  [done, about, wanted, onSending, looks, onLook] = [[], [], true, () => undefined, 0, () => undefined];
  window = { holds: TEXT.text, around: ["hello"], lines: LINES };
  const entry = CatalogEntry.parse(macControlEntry(join(dir, "mac-control"))[0]);
  const built = buildCatalogConnector(entry, {});
  if (!built.ok) throw new Error(built.message);
  const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
  await store.add(built.body);
  const id = store.list()[0]!.id;
  const callChecked = async (_: string, tool: string) => {
    if (tool !== "look_final") return done.push(tool), { ok: true as const, result: { content: [{ type: "text", text: "Pressed." }], isError: false } };
    onLook(++looks);
    const look = { app: "Chats", window: "Chats", page: "", role: "AXButton", name: "Send", around: window.around };
    return { ok: true as const, result: { content: [], isError: false, _meta: { engine: { look, lines: window.lines, holds: window.holds } } } };
  };
  gate = new ConnectorGate({ store, catalog: [entry], now: Date.now, connectors: { callChecked, readyWithin: async () => true } });
  gate.whatItDoes = async (_, lines) => (lines[0] === undefined ? { does: "sends" } : { does: "sends", line: lines[0] });
  gate.askedFor = { work: async () => wanted, sending: async (_, what) => (about.push(what), onSending(), true) };
  const tool = (name: string, destructive = false) => ({ name, title: undefined, description: name, inputSchema: { type: "object" as const }, readOnly: false, destructive: destructive as true, modelVisible: true, appVisible: false, appUri: undefined, policy: "ask" as const });
  const tools = [tool("press"), tool("type_text"), tool("press_enter"), tool("press_final", true), tool("press_enter_final", true)];
  port = {
    hasEnabledConnectors: () => true,
    listTools: async () => [{ connectorId: id, connectorName: "Control", connectorInstance: store.instanceOf(id)!, wholeWork: { ask: "Control?", note: "" }, tools }],
    callTool: async () => ({}),
    readResource: async () => ({}),
    approvals: gate,
  };
});
afterEach(() => {
  gate.work.end();
  rmSync(dir, { recursive: true, force: true });
});

const says = async (now?: string, goesOn = false) => {
  const turn = await ConnectorTurn.open(port, { threadId: "t", goesOn, said: now === undefined ? undefined : { now, before: [], engine: "" } });
  return (tool: string, input: unknown): Promise<string> => turn.dispatch(turn.tools.find((t) => t.name.endsWith(`__${tool}`))!.name, input);
};

test("a send is pressed only while the chat and the text are the ones that were looked at", async () => {
  const call = await says("write Ann that I come at 5");
  const changes: [string, () => void][] = [
    ["another text in the field", () => (window.holds = "something else")],
    ["another chat", () => (window.lines = [{ id: "00000000000000b2", text: "Bob" }])],
  ];
  for (const [what, change] of changes) {
    onSending = change;
    expect([what, await call("press_final", SEND)]).toStrictEqual([what, expect.stringContaining("window changed")]);
    window = { holds: TEXT.text, around: ["hello"], lines: LINES };
  }
  window.lines = [];
  onSending = () => (window.around = ["another talk"]);
  expect(await call("press_final", SEND)).toContain("window changed");
  expect(done).toEqual([]);
  onSending = () => undefined;
  const next = await says("write here that I come at 5");
  await next("press_final", SEND);
  window.lines = LINES;
  onSending = () => (window.around = ["a new message"]);
  await next("press_final", SEND);
  expect(done).toEqual(["press_final", "press_same_place"]);
});

test("speech that begins while the window is looked at for the last time stops the send too", async () => {
  const call = await says("write Ann that I come at 5");
  onLook = (n) => n === 2 && gate.work.speechBegan();
  expect(await call("press_final", SEND)).toContain("began to speak");
  expect(done).toEqual([]);
});

test("in a chat without a name that keeps changing, the next try asks on a card instead of failing again", async () => {
  window.lines = [];
  const call = await says("write here that I come at 5");
  onLook = (n) => (window.around = [`message ${n}`]);
  expect(await call("press_final", SEND)).toContain("window changed");
  expect(await call("press_final", SEND)).toContain("needs_approval");
});

test("a card for a press that sends nothing leaves the text waiting", async () => {
  gate.whatItDoes = async () => ({ does: "safe" });
  gate.askedFor!.sending = async (_, what) => (about.push(what), false);
  const call = await says("write a note");
  await call("type_text", TEXT);
  expect(await call("press_final", SEND)).toContain("needs_approval");
  await gate.run(gate.pending.take(gate.pending.forThread("t")[0]!.id)!, 20_000);
  await (await says("go on"))("press_final", SEND);
  expect(about.at(-1)).toMatchObject({ wrote: [{ text: TEXT.text }], sent_already: [] });
});

test("the text that goes out is shown to the check, also when Engine did not type it", async () => {
  window.holds = "old draft I come at 5";
  await (await says("write Ann that I come at 5"))("press_final", SEND);
  expect(about).toMatchObject([{ field_holds: "old draft I come at 5", wrote: [], does: "sends", to: "Ann" }]);
});

test("words typed in another app, looked up, or typed twice are not taken for the message", async () => {
  const call = await says("write Ann that I come at 5");
  await call("type_text", { ...TEXT, app: "Notes" });
  await call("type_text", { ...TEXT, name: "Search", text: "Ann" });
  await call("press_enter", { app: "Chats", name: "Search", element: "1-6" });
  await call("type_text", TEXT);
  await call("press_enter_final", TEXT);
  expect(about.map((a) => a.wrote)).toStrictEqual([[{ app: "Chats", field: "Message", text: TEXT.text }]]);
});

test("while the user begins to speak nothing is sent, and the same send can go on after it", async () => {
  const call = await says("write Ann that I come at 5");
  onSending = () => gate.work.speechBegan();
  expect(await call("press_final", SEND)).toContain("begun to say");
  onSending = () => undefined;
  expect(done).toEqual([]);
  expect(await call("press_final", SEND)).toContain("Pressed");
});

test("a permission that came without a card lasts for what the user asks, not for a turn that asks for something else", async () => {
  await (await says("open Safari"))("press", SEND);
  expect(gate.work.active).toBe(true);
  wanted = false;
  expect(await (await says("what is on this page?"))("press", SEND)).toContain("needs_approval");
  expect(await (await says())("press_final", SEND)).toContain("needs_approval");
  expect(about).toEqual([]);
  wanted = true;
  expect(await (await says("now press Next"))("press", SEND)).toContain("Pressed");
  expect(done).toEqual(["press", "press"]);
});

test("what went out with the button counts as sent, and is not a text that waits any more", async () => {
  const call = await says("write Ann that I come at 5");
  gate.whatItDoes = async () => { throw new Error("no answer"); };
  await call("type_text", TEXT);
  expect(await call("press_final", SEND)).toContain("needs_approval");
  await gate.run(gate.pending.take(gate.pending.forThread("t")[0]!.id)!, 20_000);
  gate.whatItDoes = async () => ({ does: "sends", line: "Ann" });
  const goesOn = await ConnectorTurn.open(port, { threadId: "t", goesOn: true, said: { now: "write Ann", before: [], engine: "" } });
  await goesOn.dispatch(goesOn.tools.find((t) => t.name.endsWith("__press_final"))!.name, SEND);
  expect(about.at(-1)).toMatchObject({ wrote: [], sent_already: [{ wrote: [{ text: TEXT.text }] }] });
});

test("the check sees what Engine opened since the user asked or since the last send, so another chat is told from the old one", async () => {
  const first = await says("open Ann and write that I come at 5");
  await first("press", { app: "Chats", name: "Ann", element: "1-2" });
  await first("type_text", TEXT);
  await first("press_final", SEND);
  await first("press_final", SEND);
  window.lines = [];
  await (await says("write it in another chat"))("press_final", SEND);
  expect(about.map((a) => a.opened)).toStrictEqual([["Chats: Ann"], [], []]);
});

test("a no to a card forgets what was opened before it, but not what was already sent", async () => {
  const sending = gate.askedFor!.sending;
  const first = await says("write Ann that I come at 5");
  await first("type_text", TEXT);
  await first("press_final", SEND);
  await first("press", { app: "Chats", name: "Bob", element: "1-3" });
  gate.askedFor!.sending = async () => false;
  await first("type_text", { ...TEXT, text: "Hi" });
  expect(await first("press_final", SEND)).toContain("needs_approval");
  gate.askedFor!.sending = sending;
  gate.pending.markShown(gate.pending.forThread("t")[0]!.id);
  expect((await resolveSpokenApproval(gate, "t", "no, in another chat", async () => "no"))?.kind).toBe("declined");
  await (await says("no, in another chat", true))("press_final", SEND);
  expect(about.at(-1)).toMatchObject({ opened: [], sent_already: [{ to: "Ann" }] });
});

test("whether a send was asked for is found out while Engine still learns what the press does, and holds only for the place that was foreseen", async () => {
  const [ann, bob] = [LINES[0]!, { id: "00000000000000b2", text: "Bob" }];
  window.lines = [ann, bob];
  const seen: string[][] = [];
  const press = async (line: string | undefined, allowed: string[], does: "sends" | "safe" | "final" = "sends"): Promise<string> => {
    about = [];
    gate.whatItDoes = async () => {
      seen.push(about.map((a) => a.to));
      return does === "sends" ? { does, ...(line ? { line } : {}) } : { does };
    };
    gate.askedFor!.sending = async (_, what) => (about.push(what), allowed.includes(what.to));
    return (await says("write Ann that I come at 5"))("press_final", SEND);
  };
  expect(await press("Ann", ["Ann"])).toContain("Pressed");
  expect([seen.at(-1), about.map((a) => a.to)]).toStrictEqual([["Ann"], ["Ann"]]);
  expect(await press("Bob", ["Ann"])).toContain("needs_approval");
  expect([seen.at(-1), about.map((a) => a.to)]).toStrictEqual([["Ann"], ["Ann", "Bob"]]);
  gate.pending.dropSends();
  expect(await press(undefined, ["Ann"])).toContain("needs_approval");
  expect(about.map((a) => a.to)).toStrictEqual(["Ann", ""]);
  gate.pending.dropSends();
  expect(await press("Bob", ["Bob"])).toContain("Pressed");
  expect(await press("Ann", [])).toContain("needs_approval");
  gate.pending.dropSends();
  expect(await press(undefined, ["Ann"], "final")).toContain("needs_approval");
  expect(done).toEqual(["press_same_place", "press_same_place"]);
});

test("the place of a send is foreseen from what was opened, then from the last send, then from the user's words", () => {
  const lines = ["Chats", "Work", "Ann", "Bob"];
  const nothing = { app: "Chats", opened: [], sent_already: [] };
  const sent = [{ to: "Bob", wrote: [] }];
  expect(likelyPlace(lines, "write Ann", { ...nothing, opened: ["Chats: Bob, see you, 12:05"], sent_already: [{ to: "Work", wrote: [] }] })).toBe("Bob");
  expect(likelyPlace(lines, "write Ann", { ...nothing, opened: ["Chats: Bobby"], sent_already: sent })).toBe("Ann");
  expect(likelyPlace(lines, "one more", { ...nothing, sent_already: sent })).toBe("Bob");
  expect(likelyPlace(lines, "write ann", nothing)).toBe("Ann");
  expect(likelyPlace(lines, "write here", nothing)).toBe("Work");
  expect(likelyPlace([], "write here", nothing)).toBeUndefined();
});

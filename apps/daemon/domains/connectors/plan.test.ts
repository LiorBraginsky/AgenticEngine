import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { CatalogEntry, buildCatalogConnector, macControlEntry } from "./catalog.js";
import { ConnectorTurn } from "./connector-plane.js";
import { ConnectorManager } from "./manager.js";
import { stepsTold } from "./plan.js";
import { createMemoryConnectorSecrets } from "./secrets.js";
import { ConnectorStore } from "./store.js";
import { WORK_CALLS_MAX } from "./work.js";

const helper = (name: string): string => readFileSync(join(import.meta.dir, "../../../../packages/mac-helpers/control", name), "utf8");
const Heard = z.array(z.object({ name: z.string(), arguments: z.record(z.unknown()), _meta: z.object({ engine: z.object({ in_plan: z.unknown() }) }).partial().optional() }));

let dir: string;
let manager: ConnectorManager;
let store: ConnectorStore;
let heard: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "plan-"));
  heard = join(dir, "heard.jsonl");
  writeFileSync(heard, "");
  const program = join(dir, "mac-control");
  writeFileSync(
    program,
    `#!${process.execPath}
import { appendFileSync } from "node:fs";
for await (const line of console) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  if (method === "tools/call") appendFileSync(${JSON.stringify(heard)}, JSON.stringify(params) + "\\n");
  const mark = params?._meta?.engine?.in_plan;
  const name = params?.arguments?.name;
  const says = (text, engine, isError = false) => ({ content: [{ type: "text", text }], isError, _meta: { engine } });
  const result =
    method === "initialize" ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } }
    : method === "tools/list" ? { tools: ${helper("tools.json")} }
    : name === "Dies" ? process.exit(1)
    : name === "Moved" && params.name === "look_final" ? says("It has changed. The window now.", { code: "window_changed" }, true)
    : name === "Gone" ? says("It has changed. The window now.", { code: "window_changed" }, true)
    : params.name === "look_final" ? ${helper("fixtures/look-final.json")}
    : params.name === "press" && name === "Continue" ? ${helper("fixtures/second-look.json")}
    : mark === "last" && name === "Out" ? ${helper("fixtures/went-out.json")}
    : mark === true && name !== "Menu" ? ${helper("fixtures/step-of-a-plan.json")}
    : says("Done. The window now.", { code: null, ...(mark ? { same_page: false } : {}) });
  if (name === "Ahead" && params._meta?.engine?.next) console.log(JSON.stringify(${helper("fixtures/foreseen.json")}));
  if (name === "Framed") console.log(JSON.stringify(${helper("fixtures/working-at.json")}));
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
  manager = new ConnectorManager({ store, port: () => 7777, catalog: [entry] });
  expect(await manager.readyWithin(id(), 10_000)).toBe(true);
});
afterEach(async () => {
  await manager.closeAll();
  rmSync(dir, { recursive: true, force: true });
});

const id = (): string => store.list()[0]!.id;
const sentTo = () => Heard.parse(readFileSync(heard, "utf8").trim().split("\n").filter(Boolean).map((l): unknown => JSON.parse(l)));
const calls = (): string[] => sentTo().map((c) => c.name);
const marks = (): unknown[] => sentTo().map((c) => c._meta?.engine?.in_plan);
const allow = (): void => manager.approvals.work.allow("t", id(), store.instanceOf(id()));
const open = async (now = "") => {
  const turn = await ConnectorTurn.open(manager, { threadId: "t", ...(now ? { said: { now, before: [], engine: "" } } : {}) });
  const nameOf = (tool: string) => turn.tools.find((t) => t.name.endsWith(`__${tool}`))?.name ?? tool;
  const plan = async (...steps: unknown[]) => z.object({ ok: z.boolean(), steps: z.array(z.object({ tool: z.string(), outcome: z.string() })).default([]).transform((all) => all.map((one) => one.outcome)), next: z.string().optional(), content: z.string().default(""), error: z.string().default(""), status: z.string().optional() }).parse(JSON.parse(await turn.dispatch(nameOf("do_steps"), { steps })));
  const send = (tool: string, name: string, then_say: unknown = "Sent.") => turn.dispatch(nameOf("do_steps"), { steps: [type("Hi"), { tool, ...at(name) }], then_say });
  return { turn, plan, send, call: (tool: string, input: unknown) => turn.dispatch(nameOf(tool), input) };
};

const at = (name: string, element = "1-4") => ({ app: "Chats", name, element });
const press = (name: string) => ({ tool: "press", ...at(name) });
const type = (text: string, name = "Message") => ({ tool: "type_text", ...at(name, "1-5"), text });
const enter = (text: string) => ({ tool: "press_enter_final", ...at("Message", "1-5"), text });
const press_final = (name: string) => ({ tool: "press_final", ...at(name) });

const sends = (does: "sends" | "final" = "sends"): void => {
  manager.approvals.whatItDoes = async () => (does === "sends" ? { does, line: "Ann" } : { does });
  manager.approvals.askedFor = { work: async () => true, sending: async () => true };
};

test("the model gets one tool for several steps, made of the tools that can be steps", async () => {
  const { turn } = await open();
  const tool = turn.tools.find((t) => t.name.endsWith("__do_steps"));
  const Item = z.object({ properties: z.object({ steps: z.object({ maxItems: z.number(), items: z.object({ required: z.array(z.string()), properties: z.object({ tool: z.object({ enum: z.array(z.string()) }) }).passthrough() }) }) }) });
  const { maxItems, items } = Item.parse(tool?.inputSchema).properties.steps;
  expect(maxItems).toBe(8);
  expect(items.required).toEqual(["tool", "app", "name", "element"]);
  expect(items.properties.tool.enum).toEqual(["press", "press_final", "press_enter", "press_enter_final", "type_text", "scroll"]);
  expect(Object.keys(items.properties).sort()).toEqual(["app", "at_end", "direction", "element", "name", "old_text", "pages", "replace", "take", "text", "tool"]);
  expect(tool?.description).toContain("Only the last step may be press_final, press_enter, press_enter_final, scroll.");
  expect(manager.view(store.list()[0]!).tools.map((t) => t.name)).not.toContain("do_steps");
  store.update(id(), { tools: { press: "off", type_text: "off" } });
  expect((await open()).turn.tools.some((t) => t.name.endsWith("__do_steps"))).toBe(false);
});

test("steps on one page run without the model, each is told to the program as a step, and the last one shows the window", async () => {
  allow();
  const { plan } = await open();
  const done = await plan(type("Ann", "Name"), type("Kyiv", "City"), press("Next"));
  expect(done).toMatchObject({ ok: true, content: "Done. The window now." });
  expect(done.steps).toEqual(["done", "done", "done"]);
  expect(done.next).toBeUndefined();
  expect(calls()).toEqual(["type_text", "type_text", "press"]);
  expect(marks()).toEqual([true, true, "last"]);
  expect(sentTo()[0]!.arguments).toEqual({ ...at("Name", "1-5"), text: "Ann" });
});

test("a changed page stops the plan, and the model gets the window with what was done", async () => {
  allow();
  const { plan } = await open();
  const menu = await plan(type("Ann", "Name"), press("Menu"), press("Photo"));
  expect(menu).toMatchObject({ ok: true, content: "Done. The window now.", steps: ["done", "done", "not_run"], next: expect.stringContaining("stopped after step 2") });
  expect(calls()).toEqual(["type_text", "press"]);
  const gone = await plan(type("Ann", "Name"), press("Gone"), press("Photo"));
  expect(gone).toMatchObject({ ok: false, content: "It has changed. The window now.", steps: ["done", "failed", "not_run"] });
  expect(await plan(press("Gone"), press("Photo"))).toMatchObject({ ok: false, steps: ["failed", "not_run"] });
  expect(calls()).toHaveLength(5);
});

test("a message is typed and sent in one plan with the same checks as a single send", async () => {
  sends();
  const { turn, plan } = await open("write Ann that I come at 5");
  expect(await plan(type("I come at 5"), enter("I come at 5"))).toMatchObject({ ok: true, content: "Done. The window now." });
  expect(calls()).toEqual(["type_text", "look_final", "look_final", "press_same_place"]);
  expect(marks()).toEqual([true, true, true, "last"]);
  expect(turn.pendingApproval).toBeUndefined();
});

test("the program is told which press comes after the text, and both questions are asked before the text is in the field", async () => {
  const asked: string[] = [];
  manager.approvals.whatItDoes = async () => (asked.push(`what it does after ${calls().length} calls`), { does: "sends", line: "Ann" });
  manager.approvals.askedFor = { work: async () => true, sending: async () => (asked.push(`asked for after ${calls().length} calls`), true) };
  const { turn, plan } = await open("write Ann that I come at 5");
  expect(await plan(type("I come at 5", "Ahead"), press_final("Send"))).toMatchObject({ ok: true, steps: ["done", "done"] });
  expect(asked).toEqual(["asked for after 1 calls", "what it does after 1 calls"]);
  expect(calls()).toEqual(["type_text", "look_final", "look_final", "press_same_place"]);
  const marked = readFileSync(heard, "utf8").trim().split("\n").map((line) => z.object({ _meta: z.object({ engine: z.record(z.unknown()) }) }).parse(JSON.parse(line))._meta.engine["next"]);
  expect(marked).toStrictEqual([{ element: "1-4", by_enter: false }, undefined, undefined, undefined]);
  expect(turn.pendingApproval).toBeUndefined();
});

test("a send, a search and a scroll can only be last, and a bad plan does nothing at all", async () => {
  allow();
  sends();
  const { plan } = await open("write Ann");
  for (const steps of [
    [enter("one"), type("two")],
    [enter("one"), enter("two")],
    [{ tool: "press_enter", ...at("Search") }, press("Next")],
    [{ tool: "scroll", ...at("List"), direction: "down" }, press("Next")],
    [press("Next"), { tool: "press_same_place", ...at("Send"), place: "00000000000000a1" }],
    [press("Next"), { tool: "do_steps", steps: [press("Next")] }],
    [press("Next"), { tool: "open_app", app: "Notes" }],
    [],
    Array.from({ length: 9 }, () => press("Next")),
  ]) expect(await plan(...steps)).toMatchObject({ ok: false, error: expect.stringContaining("Nothing was done") });
  expect(calls()).toEqual([]);
});

test("what deletes or pays waits for the button also at the end of a plan", async () => {
  allow();
  sends("final");
  const { turn, plan } = await open("delete the note");
  expect(await plan(press("Note"), press_final("Delete"))).toMatchObject({ ok: false, status: "needs_approval", steps: ["done", "needs_approval"] });
  expect(turn.pendingApproval).toMatchObject({ kind: "final", toolName: "press_final" });
  expect(calls()).toEqual(["press", "look_final"]);
});

test("without a permission the first step asks for it and nothing runs", async () => {
  const { turn, plan } = await open();
  expect(await plan(press("Next"), press("Next"))).toMatchObject({ ok: false, status: "needs_approval" });
  expect(turn.pendingApproval).toMatchObject({ kind: "work", toolName: "press" });
  expect(calls()).toEqual([]);
});

test("a press in the middle that needs a second look gets it, and the plan goes on after it", async () => {
  allow();
  manager.approvals.canBeTakenBack = async () => true;
  const { plan } = await open();
  expect(await plan(type("Ann", "Name"), press("Continue"), press("Next"))).toMatchObject({ ok: true });
  expect(calls()).toEqual(["type_text", "press", "press_checked", "press"]);
  expect(marks()).toEqual([true, true, true, "last"]);
  manager.approvals.canBeTakenBack = async () => false;
  expect(await plan(press("Continue"), press("Next"))).toMatchObject({ ok: false });
  expect(calls()).toHaveLength(5);
});

test("Stop, new words and the beginning of speech stop a plan between two steps", async () => {
  const { work } = manager.approvals;
  for (const [interrupt, told] of [
    [() => work.end(), "The work was stopped"],
    [() => work.userSpoke(), "said something new"],
    [() => work.speechBegan(), "begun to say something"],
  ] as const) {
    writeFileSync(heard, "");
    expect(await manager.readyWithin(id(), 10_000)).toBe(true);
    allow();
    const { plan } = await open();
    let acted = 0;
    work.onChange = (state) => {
      if (state === "on" && acted++ === 0) interrupt();
    };
    expect(await plan(press("Next"), press("Next"), press("Next"))).toMatchObject({ ok: false, error: expect.stringContaining(told), steps: ["done", expect.any(String), "not_run"] });
    work.onChange = undefined;
    expect(calls()).toEqual(["press"]);
  }
});

test("steps count as calls, so a long work keeps its limit", async () => {
  allow();
  const { plan } = await open();
  const eight = Array.from({ length: 8 }, () => press("Next"));
  for (let i = 0; i < 3; i++) await plan(...eight);
  expect(await plan(...eight)).toMatchObject({ error: expect.stringContaining("limit reached") });
  expect(calls()).toHaveLength(WORK_CALLS_MAX);
});

test("a page that changed before the last step stops the plan without a card", async () => {
  allow();
  sends();
  const { turn, plan, call } = await open("write Ann");
  expect(await plan(type("I come at 5"), press_final("Moved"))).toMatchObject({ ok: false, content: "It has changed. The window now.", steps: ["done", "failed"] });
  expect(turn.pendingApproval).toBeUndefined();
  expect(calls()).toEqual(["type_text", "look_final"]);
  expect(await call("press_final", at("Moved"))).toContain("needs_approval");
});

test("when the program dies during a step, the model learns that nobody knows if it was done", async () => {
  allow();
  const { plan } = await open();
  const died = await plan(press("Next"), press("Dies"), press("Next"));
  expect(died).toMatchObject({ ok: false, steps: ["done", "unknown", "not_run"], next: expect.stringContaining("not known whether step 2 was done"), error: expect.stringContaining("may have been done") });
});

test("a step gets only what its own tool takes", async () => {
  allow();
  const { plan } = await open();
  await plan({ ...press("Next"), text: "", replace: false }, { ...type("Ann", "Name"), direction: "down" });
  expect(sentTo().map((c) => c.arguments)).toEqual([at("Next"), { ...at("Name", "1-5"), text: "Ann" }]);
});

test("speech that begins during a second look stops the press in a plan", async () => {
  allow();
  manager.approvals.canBeTakenBack = async () => (manager.approvals.work.speechBegan(), true);
  const { plan } = await open();
  expect(await plan(press("Continue"), press("Next"))).toMatchObject({ ok: false, steps: ["failed", "not_run"], next: expect.stringContaining("begun to say something") });
  expect(calls()).toEqual(["press"]);
  manager.approvals.whatItDoes = async () => (manager.approvals.work.speechBegan(), { does: "final" });
  const last = await open("delete it");
  expect(await last.plan(press_final("Delete"))).toMatchObject({ ok: false, steps: ["failed"] });
  expect(last.turn.pendingApproval).toBeUndefined();
  expect(calls()).toEqual(["press", "look_final"]);
});

test("the record of the turn names each step with its own result", async () => {
  allow();
  sends("final");
  const { turn } = await open("delete the note");
  const name = turn.tools.find((t) => t.name.endsWith("__do_steps"))!.name;
  const content = await turn.dispatch(name, { steps: [press("Note"), press_final("Delete")] });
  expect(turn.describe(name)).toMatchObject({ runsSteps: true });
  expect(stepsTold(content)).toEqual([{ tool: expect.stringMatching(/__press$/), outcome: "done" }, { tool: expect.stringMatching(/__press_final$/), outcome: "needs_approval" }]);
  expect(stepsTold(await turn.dispatch(name, { steps: [] }))).toEqual([]);
});

test("the words given for the end are ready only when every step is done and the window shows the message sent", async () => {
  sends();
  const first = await open("write Ann");
  await first.send("press_final", "Out");
  expect(first.turn.lastWords).toBe("Sent.");
  await first.call("list_windows", {});
  expect(first.turn.lastWords).toBeUndefined();
  for (const [name, words] of [["Send", "Sent."], ["Moved", "Sent."], ["Out", 7], ["Out", "x".repeat(201)], ["Out", " "]] as const) {
    const { turn, send } = await open("write Ann");
    expect(await send("press_final", name, words)).toContain(`"ok":${name !== "Moved"}`);
    expect(turn.lastWords).toBeUndefined();
  }
  for (const does of ["safe", "final"] as const) {
    sends();
    manager.approvals.whatItDoes = async () => ({ does });
    const { turn, send } = await open("write Ann");
    await send("press_final", "Out");
    expect(turn.lastWords).toBeUndefined();
  }
});

test("the words for the end are not said when the person has begun to speak or stopped the work", async () => {
  for (const interrupt of [() => manager.approvals.work.speechBegan(), () => manager.approvals.work.userSpoke()]) {
    sends();
    const { turn, send } = await open("write Ann");
    const { gate, run } = { gate: manager.approvals, run: manager.approvals.run.bind(manager.approvals) };
    gate.run = async (call, ms) => {
      const done = await run(call, ms);
      if (call.toolName === "press_final") interrupt();
      return done;
    };
    await send("press_final", "Out");
    gate.run = run;
    expect(calls()).toContain("press_same_place");
    expect(turn.lastWords).toBeUndefined();
  }
});

test("the program tells which element it works with, before it answers", async () => {
  allow();
  const { call } = await open();
  const places: unknown[] = [];
  manager.approvals.work.onPlace = (rect) => places.push(rect);
  expect(await call("press", at("Framed"))).toContain("Done.");
  expect(places).toEqual([{ x: 10.5, y: 20, w: 300, h: 24 }]);
});

test("on Stop the place of work is taken back at once, also while a question to the model still runs", async () => {
  allow();
  const { work } = manager.approvals;
  const places: unknown[] = [];
  work.onPlace = (rect) => places.push(rect === null ? null : "somewhere");
  sends();
  manager.approvals.whatItDoes = async () => {
    work.worksAt({ x: 1, y: 1, w: 1, h: 1 });
    work.end();
    work.worksAt({ x: 2, y: 2, w: 1, h: 1 });
    return { does: "sends" };
  };
  const { call } = await open("write Ann");
  await call("press_final", at("Send"));
  expect(places).toEqual(["somewhere", null]);
});

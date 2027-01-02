import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TasksReply, type TaskMode, type ThinkingLevel } from "@agentic/contracts";
import { openDb } from "@agentic/kernel";
import type { TaskConnectorTool } from "../connectors/index.js";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/index.js";
import { createTasks, type TasksDeps } from "./feature.js";
import { TaskStore } from "./store.js";
import { noTalk } from "./tool-fixtures.js";

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const usage = { inputTokens: 5_000, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const NAMES = Array.from({ length: 12 }, (_, i) => `mail__${["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima"][i]}`);
const mail = (callName: string): TaskConnectorTool => ({
  connectorKey: "mail@1",
  connector: "Mail",
  tool: callName.slice(6),
  callName,
  description: "x".repeat(900),
  inputSchema: { type: "object" },
  choice: null,
  readOnly: false,
  destructive: false,
  local: false,
});

const say = (text: string): ModelEvent[] => [{ type: "text", delta: text }, { type: "done", stopReason: "end", usage }];
const use = (name: string, input: unknown = {}): ModelEvent[] => [{ type: "tool_call", call: { id: "c", name, input } }, { type: "done", stopReason: "tool_use", usage }];

function setup(replies: ModelEvent[][], brief: string, over: Partial<TasksDeps["connectors"]> = {}, mode: TaskMode = "auto", models?: Pick<TasksDeps, "model"> & Partial<Pick<TasksDeps, "myModels">>, thinking?: TasksDeps["thinking"]) {
  const home = mkdtempSync(join(tmpdir(), "tasks-feature-"));
  mkdirSync(join(home, ".engine"));
  const db = openDb(join(home, "tasks.sqlite"));
  const requests: ModelRequest[] = [];
  const lists: (string | undefined)[] = [];
  const calls: string[] = [];
  const client: ModelClient = {
    ref: { provider: "fake", model: "m", local: true },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone(req));
      yield* replies.shift()!;
    },
  };
  const tasks = createTasks({
    db,
    home,
    dataDir: join(home, ".engine"),
    rules: () => "",
    mode: () => mode,
    saveMode: () => true,
    model: models?.model ?? (() => client),
    knowsModel: () => models !== undefined,
    serverLabel: () => undefined,
    toolSupport: () => Promise.resolve("no"),
    spent: () => ({ usd: null, unknown: 0 }),
    planConsent: () => undefined,
    savePlanConsent: () => false,
    aiName: ({ model }) => `The ${model}`,
    aiNames: (ref) => ({ name: ref, service: "Fake", local: false }),
    keyMissing: () => false,
    myModels: models?.myModels ?? (() => []),
    ...(thinking === undefined ? {} : { thinking }),
    openSandbox: () => Promise.resolve({ ok: false, problem: "not_macos" }),
    connectors: {
      list: (_signal, forCall) => {
        lists.push(forCall);
        return Promise.resolve(NAMES.map(mail));
      },
      find: (_key, tool) => mail(`mail__${tool}`),
      call: (_key, tool) => {
        calls.push(tool);
        return Promise.resolve({ sent: true, text: "sent", isError: false });
      },
      allow: () => true,
      away: () => undefined,
      ...over,
    },
    says: noTalk,
    proactivity: () => ({ offer: () => Promise.resolve({ delivered: "card", reason: "" }) }),
  })!;
  const store = TaskStore.open(db)!;
  closers.push(() => { db.close(); rmSync(home, { recursive: true, force: true }); }, () => tasks.stop());
  const { id } = store.create({ threadId: "th", title: "T" }, { text: brief }, 1);
  tasks.start();
  const until = async (what: string, met: () => boolean): Promise<void> => {
    const end = Date.now() + 4_000;
    while (!met()) {
      if (Date.now() > end) throw new Error(`timed out: ${what}; the task is ${store.task(id)!.status}`);
      await new Promise((r) => setTimeout(r, 2));
    }
  };
  const post = async (route: "tasks.answer" | "tasks.message" | "tasks.continue" | "tasks.stop", body: unknown): Promise<number> => {
    const handle = tasks.routes.routes[route] as (req: Request, ctx: { params: { id: string }; url: URL }) => Promise<Response>;
    return (await handle(new Request("http://127.0.0.1/", { method: "POST", body: JSON.stringify(body) }), { params: { id }, url: new URL("http://127.0.0.1/") })).status;
  };
  const offered = (i: number): string[] => requests.map((r) => r.tools!.map((t) => t.name).filter((n) => n.startsWith("mail__")))[i]!;
  return { id, db, store, tasks, requests, lists, calls, until, post, offered, ended: () => until("the end", () => store.task(id)!.status !== "working") };
}

test("a local model is told which connector tools did not fit; it may call one, and the person's words or a use bring one in", async () => {
  const t = setup([use("mail__lima"), say("one"), say("two")], "write");
  await t.ended();
  expect(t.offered(0)).toStrictEqual(NAMES.slice(0, 6));
  expect(t.requests[0]!.system).toContain("mail__lima");
  expect(t.requests[0]!.system).not.toContain("mail__alpha");
  expect(t.calls).toStrictEqual(["lima"]);
  expect(t.offered(1)).toContain("mail__lima");
  expect(await t.post("tasks.message", { text: "now mail__kilo" })).toBe(200);
  await t.until("the second answer", () => t.requests.length === 3);
  expect(t.offered(2)).toStrictEqual(["mail__alpha", "mail__bravo", "mail__charlie", "mail__delta", "mail__kilo", "mail__lima"]);
});

test("a model that turned out to have less room gets fewer connector tools", async () => {
  const t = setup([say("one"), say("two")], "write");
  await t.ended();
  t.db.query("UPDATE tasks SET context_chars = 12000").run();
  expect(await t.post("tasks.message", { text: "more" })).toBe(200);
  await t.until("the second answer", () => t.requests.length === 2);
  expect([t.offered(0).length, t.offered(1).length]).toStrictEqual([6, 3]);
});

test("a step with a tool of Engine does not ask the connectors", async () => {
  const t = setup([use("list_files", { path: "~" }), use("mail__alpha"), say("done")], "look");
  await t.until("a card or the end", () => t.store.task(t.id)!.status !== "working");
  expect(t.lists.filter((name) => name === "list_files")).toStrictEqual([]);
  const other = setup([use("mail__alpha"), say("done")], "send");
  await other.ended();
  expect(other.lists).toStrictEqual([undefined, "mail__alpha", undefined]);
});

test("Always allow that is not saved leaves the card; a call to a connector that is away waits", async () => {
  const t = setup([use("mail__alpha"), say("done")], "send", { allow: () => false }, "manual");
  await t.ended();
  const hash = t.store.step(t.id, 3)!.askHash!;
  expect(await t.post("tasks.answer", { n: 3, hash, answer: "always" })).toBe(409);
  await t.ended();
  expect([t.store.task(t.id)!.status, t.calls]).toStrictEqual(["waiting", []]);

  const away = setup([use("mail__alpha")], "send", { list: () => Promise.resolve([]), away: (name) => (name === "mail__alpha" ? "Mail" : undefined) });
  await away.until("a pause", () => away.store.task(away.id)!.retryAt !== null);
  expect(away.store.step(away.id, 3)!.status).toBe("queued");
  const list = away.tasks.routes.routes["tasks.list"] as (req: Request) => Response | Promise<Response>;
  expect(TasksReply.parse(await (await list(new Request("http://127.0.0.1/"))).json()).tasks[0]).toMatchObject({ pausedBy: "away", awayFrom: "Mail" });
});

test("a removed connector closes the card about it", async () => {
  let there = true;
  const t = setup([use("mail__alpha"), say("done")], "send", { list: () => Promise.resolve(there ? [mail("mail__alpha")] : []) }, "manual");
  await t.ended();
  const hash = t.store.step(t.id, 3)!.askHash!;
  there = false;
  t.tasks.connectorRemoved("mail");
  await t.until("the end", () => t.store.task(t.id)!.status === "done");
  expect(await t.post("tasks.answer", { n: 3, hash, answer: "once" })).toBe(409);
  expect(t.calls).toStrictEqual([]);
});

function twoModels(replies: ModelEvent[][], first = "home") {
  const sent: string[] = [];
  let main = first;
  const client = (model: string): ModelClient => ({
    ref: { provider: "fake", model, ...(model === "home" ? { local: true } : {}), ...(model === "home" ? {} : { endpoint: model }) },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream() {
      sent.push(model);
      yield* replies.shift()!;
    },
  });
  const t = setup([], "look", {}, "auto", { model: (ref) => client(ref?.replace("fake:", "").replace(/@.*/, "") ?? main) });
  const settled = (status: string): Promise<void> => t.until(status, () => t.store.task(t.id)!.status === status);
  const card = async (): Promise<{ n: number; hash: string } | null> => {
    const list = t.tasks.routes.routes["tasks.list"] as (req: Request) => Response | Promise<Response>;
    return TasksReply.parse(await (await list(new Request("http://127.0.0.1/"))).json()).tasks[0]!.card;
  };
  const press = async (answer: "deny" | "task"): Promise<number> => {
    const { n, hash } = (await card())!;
    return t.post("tasks.answer", { n, hash, answer });
  };
  const row = async () => TasksReply.parse(await (await (t.tasks.routes.routes["tasks.list"] as (req: Request) => Response | Promise<Response>)(new Request("http://127.0.0.1/"))).json()).tasks[0]!;
  const choose = (model: string): void => { main = model; t.tasks.settingsChanged(); };
  const forgetModel = (): unknown => t.db.query("UPDATE tasks SET model_ref = NULL").run();
  return { ...t, sent, settled, card, press, row, choose, chooseForOldTask: (model: string) => { forgetModel(); choose(model); } };
}

test("a task stays with the AI it began with when the main one changes, also after a new message and Continue", async () => {
  const t = twoModels([use("web_search"), say("one"), say("two"), say("three")], "router");
  await t.until("the first answer", () => t.sent.length > 0);
  t.choose("cloud");
  await t.settled("done");
  await t.post("tasks.message", { text: "more" });
  await t.until("the second report", () => t.store.task(t.id)!.result === "two");
  await t.post("tasks.message", { text: "and more" });
  await t.post("tasks.stop", {});
  await t.post("tasks.continue", {});
  await t.settled("done");
  expect(new Set(t.sent)).toStrictEqual(new Set(["router"]));
  expect((await t.row()).model).toStrictEqual({ ref: "fake:router@router", name: "fake:router@router", service: "Fake", local: false });
});

test("Continue with the main AI gives up the kept one, asks before it leaves this Mac, and keeps the new one", async () => {
  const t = twoModels([say("one"), say("two")]);
  await t.settled("done");
  t.choose("cloud");
  await t.post("tasks.message", { text: "more" });
  await t.post("tasks.stop", {});
  expect(await t.post("tasks.continue", { model: null })).toBe(200);
  await t.settled("waiting");
  expect([t.sent.includes("cloud"), t.store.task(t.id)!.modelRef]).toStrictEqual([false, null]);
  await t.press("task");
  await t.settled("done");
  expect(t.store.task(t.id)!.modelRef).toBe("fake:cloud@cloud");
});

test("a task keeps no AI until it may use it: one that waits for a Yes follows the main one", async () => {
  const t = twoModels([say("one"), say("two")]);
  await t.settled("done");
  t.chooseForOldTask("cloud");
  await t.post("tasks.message", { text: "more" });
  await t.settled("waiting");
  expect([t.store.task(t.id)!.modelRef, (await t.row()).model?.ref]).toStrictEqual([null, "fake:cloud@cloud"]);
  t.choose("home");
  await t.settled("done");
  expect([t.sent, t.store.task(t.id)!.modelRef]).toStrictEqual([["home", "home"], "fake:home"]);
});

test("a task that used a model on this Mac asks once, by name, before another service gets what it read", async () => {
  const t = twoModels([say("one"), say("two"), say("three")]);
  await t.settled("done");
  t.chooseForOldTask("cloud");
  await t.post("tasks.message", { text: "more" });
  await t.settled("waiting");
  expect(await t.card()).toMatchObject({ answers: ["deny", "task"], ask: { kind: "move", to: "The cloud" } });
  expect(await t.press("deny")).toBe(200);
  t.chooseForOldTask("cloud");
  expect([t.sent, t.store.task(t.id)!.status]).toStrictEqual([["home"], "waiting"]);
  expect(await t.press("task")).toBe(200);
  await t.settled("done");
  await t.post("tasks.message", { text: "and more" });
  await t.until("the third answer", () => t.sent.length === 3);
  await t.settled("done");
  expect(t.sent).toStrictEqual(["home", "cloud", "cloud"]);
});

test("a Yes to one service is not a Yes to another, and the local model goes on without a question", async () => {
  const t = twoModels([say("one"), say("two")]);
  await t.settled("done");
  t.chooseForOldTask("cloud");
  await t.post("tasks.message", { text: "more" });
  await t.settled("waiting");
  const old = (await t.card())!;
  t.chooseForOldTask("other");
  expect(await t.post("tasks.answer", { n: old.n, hash: old.hash, answer: "task" })).toBe(409);
  expect([t.sent, await t.card()]).toMatchObject([["home"], { ask: { to: "The other" } }]);
  t.chooseForOldTask("home");
  await t.settled("done");
  expect(t.sent).toStrictEqual(["home", "home"]);
});

test("an AI picked for this very task needs no second question; Continue alone does", async () => {
  const t = twoModels([say("one"), say("two")]);
  await t.settled("done");
  t.chooseForOldTask("cloud");
  await t.post("tasks.message", { text: "more" });
  await t.settled("waiting");
  await t.post("tasks.stop", {});
  await t.post("tasks.continue", {});
  await t.settled("waiting");
  expect(t.sent).toStrictEqual(["home"]);
  await t.post("tasks.stop", {});
  await t.post("tasks.continue", { model: "fake:cloud" });
  await t.settled("done");
  expect(t.sent).toStrictEqual(["home", "cloud"]);
});

test("a task that waits for a Yes to one service goes on at once with the AI the person picks instead", async () => {
  const t = twoModels([say("one"), say("two")]);
  await t.settled("done");
  t.chooseForOldTask("cloud");
  await t.post("tasks.message", { text: "more" });
  await t.settled("waiting");
  expect(await t.post("tasks.continue", { model: "fake:other" })).toBe(200);
  await t.settled("done");
  expect(t.sent).toStrictEqual(["home", "other"]);
});

test("a task that never used a model on this Mac is not asked, also through an added server", async () => {
  const t = twoModels([use("web_search"), use("web_search"), say("one")], "router");
  await t.settled("done");
  expect(t.sent).toStrictEqual(["router", "router", "router"]);
});

test("a second service is asked about too, and one that already got the text is not asked again", async () => {
  const t = twoModels([say("one"), say("two"), say("three"), say("four")]);
  await t.settled("done");
  for (const service of ["cloud", "other"]) {
    t.chooseForOldTask(service);
    await t.post("tasks.message", { text: "more" });
    await t.settled("waiting");
    await t.press("task");
    await t.settled("done");
  }
  t.chooseForOldTask("cloud");
  await t.post("tasks.message", { text: "more" });
  await t.settled("done");
  await t.until("the fourth answer", () => t.sent.length === 4);
  expect(t.sent).toStrictEqual(["home", "cloud", "other", "cloud"]);
});

test("each step of a task is asked with the strength that Settings has at that moment, and none is asked when none is chosen", async () => {
  const levels: (ThinkingLevel | undefined)[] = [undefined, "careful", "balanced"];
  const t = setup([use("mail__alfa"), use("mail__alfa"), say("done")], "write", {}, "auto", undefined, () => levels.shift());
  await t.ended();
  expect(t.requests.map((r) => r.thinking)).toStrictEqual([undefined, "careful", "balanced"]);
  expect("thinking" in t.requests[0]!).toBe(false);
});

test("the list says which of the person's models always think the same: one with a choice and one that could not answer are not named", async () => {
  const model = (ref: string | null): ModelClient => ({
    ref: { provider: "fake", model: ref ?? "main", local: false },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream() { yield* say("done"); },
    ...(ref === "fake:deep" ? { thinkingChoice: () => Promise.resolve("levels" as const) } : ref === "fake:away" ? { thinkingChoice: () => Promise.resolve("unknown" as const) } : {}),
  });
  const t = setup([], "write", {}, "auto", { model, myModels: () => [{ ref: "fake:deep" }, { ref: "fake:away" }, { ref: "fake:plain" }] });
  const list = t.tasks.routes.routes["tasks.list"] as (req: Request) => Response | Promise<Response>;
  const same = async () => TasksReply.parse(await (await list(new Request("http://127.0.0.1/"))).json()).thinkSame;
  await same();
  expect(await same()).toStrictEqual(["fake:main", "fake:plain"]);
});

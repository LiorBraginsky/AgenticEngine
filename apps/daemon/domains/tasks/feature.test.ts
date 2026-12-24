import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TasksReply, type TaskMode } from "@agentic/contracts";
import { openDb } from "@agentic/kernel";
import type { TaskConnectorTool } from "../connectors/index.js";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/index.js";
import { createTasks, type TasksDeps } from "./feature.js";
import { TaskStore } from "./store.js";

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

function setup(replies: ModelEvent[][], brief: string, over: Partial<TasksDeps["connectors"]> = {}, mode: TaskMode = "auto") {
  const home = mkdtempSync(join(tmpdir(), "tasks-feature-"));
  mkdirSync(join(home, ".engine"));
  const db = openDb(join(home, "tasks.sqlite"));
  const requests: ModelRequest[] = [];
  const lists: (string | undefined)[] = [];
  const calls: string[] = [];
  const awake = { wanted: true, held: 0 };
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
    rules: () => [],
    mode: () => mode,
    saveMode: () => true,
    model: () => client,
    knowsModel: () => false,
    serverLabel: () => undefined,
    toolSupport: () => Promise.resolve("no"),
    spent: () => ({ usd: null, unknown: 0 }),
    keepAwake: {
      wanted: () => awake.wanted,
      platform: "darwin",
      start: () => {
        awake.held += 1;
        const { promise, resolve } = Promise.withResolvers<void>();
        return { exited: promise, kill: () => { awake.held -= 1; resolve(); } };
      },
    },
    planConsent: () => undefined,
    savePlanConsent: () => false,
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
  const post = async (route: "tasks.answer" | "tasks.message", body: unknown): Promise<number> => {
    const handle = tasks.routes.routes[route] as (req: Request, ctx: { params: { id: string }; url: URL }) => Promise<Response>;
    return (await handle(new Request("http://127.0.0.1/", { method: "POST", body: JSON.stringify(body) }), { params: { id }, url: new URL("http://127.0.0.1/") })).status;
  };
  const offered = (i: number): string[] => requests.map((r) => r.tools!.map((t) => t.name).filter((n) => n.startsWith("mail__")))[i]!;
  return { id, db, store, tasks, awake, requests, lists, calls, until, post, offered, ended: () => until("the end", () => store.task(id)!.status !== "working") };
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

test("the Mac is held awake while a task works; the setting counts at once, and the end of the work or of Engine lets go", async () => {
  const sending = Promise.withResolvers<{ sent: true; text: string; isError: false }>();
  const t = setup([use("mail__alpha"), say("done")], "send", { call: () => sending.promise });
  expect(t.awake.held).toBe(1);
  t.awake.wanted = false;
  t.tasks.settingsChanged();
  expect(t.awake.held).toBe(0);
  t.awake.wanted = true;
  t.tasks.settingsChanged();
  expect(t.awake.held).toBe(1);
  sending.resolve({ sent: true, text: "sent", isError: false });
  await t.until("let go", () => t.awake.held === 0);
  expect(t.store.task(t.id)!.status).toBe("done");

  const left = setup([use("mail__alpha")], "send", { call: () => new Promise(() => {}) });
  expect(left.awake.held).toBe(1);
  void left.tasks.stop();
  expect(left.awake.held).toBe(0);
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskReply, TaskViewReply, type MyModel, type TaskFailure, type TaskMode } from "@agentic/contracts";
import { openDb, type Database } from "@agentic/kernel";
import type { ModelClient, ModelRequest } from "../models/index.js";
import type { EngineToolTurn } from "../providers/index.js";
import { requestOfTurn } from "../../../../test-setup/turn-request.js";
import { createTasks, type Tasks, type TasksDeps } from "./feature.js";
import { foldersDenied } from "./decide.js";
import { writeAsk } from "./saved.js";
import { TaskStore } from "./store.js";
import { readStepText, writeStepText } from "./texts.js";
import { noTalk } from "./tool-fixtures.js";

const noConnectors: TasksDeps["connectors"] = {
  list: () => Promise.resolve([]),
  find: () => undefined,
  call: () => Promise.resolve({ sent: false, problem: "none" }),
  allow: () => false,
  away: () => undefined,
};

let dir: string;
let db: Database;
let store: TaskStore;
let mode: TaskMode;
let tasks: Tasks;
let requests: ModelRequest[];
let offers: string[];
let said: string[];
let saidAt: number;
let actions: unknown[];
let problem: TaskFailure | undefined;
let answer: ((request: ModelRequest) => string) | undefined;
let models: (string | null)[];
let rules: string;
let plan: ModelClient["taskPlan"];
let consent: string | undefined;
let overLimit: boolean;
let mine: string[];
let noKey: string[];
let marks: Record<string, Pick<MyModel, "tasks" | "paused">>;
let mainRef: string | undefined;
let hasChoice: boolean;

const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const client = (tools: boolean): ModelClient => ({
  ref: { provider: "fake", model: "m" },
  capabilities: { tools, streaming: true, promptCaching: false },
  ...(plan === undefined ? {} : { taskPlan: plan }),
  ...(hasChoice ? { thinkingChoice: () => Promise.resolve("levels" as const) } : {}),
  async *stream(request, signal) {
    requests.push(structuredClone(request));
    if (answer === undefined) await new Promise((resolve) => signal?.addEventListener("abort", resolve, { once: true }));
    yield { type: "text", delta: answer?.(request) ?? "" };
    yield { type: "done", stopReason: "end", usage };
  },
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "task-tools-"));
  mkdirSync(join(dir, "home/.engine"), { recursive: true });
  db = openDb(join(dir, "tasks.sqlite"));
  mode = "auto";
  requests = [];
  offers = [];
  said = [];
  saidAt = 0;
  actions = [];
  models = [];
  rules = "";
  plan = undefined;
  consent = undefined;
  overLimit = false;
  mine = [];
  noKey = [];
  marks = {};
  mainRef = undefined;
  hasChoice = false;
  problem = undefined;
  answer = undefined;
  tasks = createTasks({
    db,
    home: join(dir, "home"),
    dataDir: join(dir, "home/.engine"),
    rules: () => rules,
    mode: () => mode,
    model: (ref, taskId) => {
      if (taskId !== undefined) models.push(ref);
      const plain = client(problem !== "model");
      const made = ref === null && mainRef !== undefined ? { ...plain, ref: { ...plain.ref, model: mainRef } } : plain;
      return problem === "connection" ? undefined : ref?.startsWith("local:") ? { ...made, ref: { ...made.ref, local: true } } : made;
    },
    knowsModel: (ref) => ref === "fake:other",
    spent: () => ({ usd: 0.5, unknown: 2 }),
    planConsent: () => consent,
    overLimit: () => overLimit,
    savePlanConsent: () => false,
    aiName: ({ model }) => model,
    aiNames: (ref) => ({ name: ref, service: "Fake", local: ref.startsWith("local:") }),
    keyMissing: (ref) => noKey.includes(ref),
    myModels: () => mine.map((ref) => ({ ref, ...marks[ref] })),
    saveMode: () => true,
    connectors: noConnectors,
    serverLabel: () => undefined,
    toolSupport: () => Promise.resolve("no"),
    openSandbox: () => Promise.resolve({ ok: false, problem: "not_macos" }),
    says: { recent: () => [], say: (text) => { said.push(text); saidAt = Date.now(); }, lastSaidAt: () => saidAt },
    proactivity: () => ({
      offer: ({ trigger, text, action }) => {
        actions.push(action);
        offers.push(`${trigger.kind}/${trigger.label}: ${text}`);
        return Promise.resolve({ delivered: "card", reason: "" });
      },
    }),
  })!;
  store = TaskStore.open(db)!;
});
afterEach(async () => {
  await tasks.stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

interface Found {
  task: string;
  title: string;
  state: string;
  started: string;
  ended?: string;
  files?: string[];
  files_no_longer_there?: string[];
  waits_for?: Record<string, string>;
  result_begins?: string;
}
interface Answer {
  ok: boolean;
  task?: string;
  title?: string;
  state?: string;
  result?: string;
  note?: string;
  error?: string;
  ai?: string;
  models?: { id: string; model: string }[];
  recent?: { task: string; title: string; state: string }[];
  tasks?: Found[];
  found?: number;
  more?: number;
  next_skip?: number;
  why?: string;
  files?: string[];
  waits_for?: Record<string, string>;
  steps?: { n: number; asked?: string; did?: string; with?: string; got?: string; said?: string; denied?: string; state?: string; full_length?: number }[];
  step?: Record<string, unknown>;
  others_with_this_title?: string[];
  earlier_steps?: number;
  later_steps?: number;
  files_no_longer_there?: string[];
}

const own = (said = ""): EngineToolTurn => ({ model: client(true), untrustedSeen: false, onlyOwnWords: true, said, used: new Set(), threadId: "th" });
const use = async (name: string, input: unknown, turn = own()) => {
  const { content, untrusted } = await tasks.tools.call(name, input, turn);
  return { ...(JSON.parse(content) as Answer), ...(untrusted ? { untrusted } : {}) };
};
const begin = async (title = "Compare apps", turn = own()): Promise<string> => {
  const { task } = await use("task_start", { title, brief: "Compare two note apps." }, turn);
  return store.tasks(["working", "waiting", "done"], 100).find((t) => t.id.startsWith(task!))!.id;
};
const ended = async (id: string): Promise<void> => {
  const end = Date.now() + 4_000;
  while (store.task(id)!.status === "working") {
    if (Date.now() > end) throw new Error("the task did not end");
    await new Promise((r) => setTimeout(r, 2));
  }
};
const until = async (met: () => boolean): Promise<void> => {
  const end = Date.now() + 4_000;
  while (!met()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 2));
  }
};
const toldOf = async (messages: number): Promise<void> => {
  const end = Date.now() + 4_000;
  while (said.length < messages) {
    if (Date.now() > end) throw new Error("Engine did not tell of the task");
    await new Promise((r) => setTimeout(r, 2));
  }
};
const post = async (route: "tasks.view" | "tasks.stop" | "tasks.continue" | "tasks.thinking" | "tasks.message" | "tasks.answer", id: string, body?: unknown): Promise<[number, unknown]> => {
  const handle = tasks.routes.routes[route];
  if (typeof handle !== "function") throw new Error("not a plain handler");
  const request = new Request("http://127.0.0.1/", { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const response = await handle(request, { params: { id }, url: new URL("http://127.0.0.1/") });
  return [response.status, await response.json()];
};

test("a task starts at once from the person's own words, with their addresses and the folder", async () => {
  const turn = own("Compare the two on notes.example/list, save it in ~/Reports");
  const started = await use("task_start", { title: " Compare ", brief: "Compare them.", folder: "~/Reports" }, turn);
  const [task] = store.tasks(["working"], 5);
  expect(started).toStrictEqual({ ok: true, task: task!.id.slice(0, 8), state: "working", ai: "fake:m from Fake" });
  expect(task).toMatchObject({ title: "Compare", threadId: "th", modelRef: "fake:m" });
  expect(readStepText(store.step(task!.id, 1)!.input)).toStrictEqual({ text: "Compare them.\n\nFolder: ~/Reports", urls: ["https://notes.example/list"] });
  expect(turn.used.has("task_start")).toBe(true);
});

test("several tasks start on the AIs the person named, by id or by name, and the prompt lists what there is", async () => {
  mine = ["fake:one", "local:two"];
  expect(tasks.tools.promptSection!("th", true)).toContain('1. [fake:m] "fake:m from Fake"\n2. [fake:one] "fake:one from Fake"\n3. [local:two] "local:two from Fake, on this Mac"');
  expect(await use("task_start", { title: "A", brief: "Do a.", model: "fake:one" })).toMatchObject({ ok: true, ai: "fake:one from Fake" });
  expect(await use("task_start", { title: "B", brief: "Do b.", model: " LOCAL:Two " })).toMatchObject({ ok: true, ai: "local:two from Fake, on this Mac" });
  expect(await use("task_start", { title: "C", brief: "Do c.", model: "" })).toMatchObject({ ok: true, ai: "fake:m from Fake" });
  const refs = Object.fromEntries(store.tasks(["working"], 5).map((t) => [t.title, t.modelRef]));
  expect(refs).toStrictEqual({ A: "fake:one", B: "local:two", C: "fake:m" });
});

test("an AI that is not on the list or not ready starts nothing, and Engine gets what to ask", async () => {
  mine = ["fake:one"];
  noKey = ["fake:one"];
  const start = (model: string) => use("task_start", { title: "A", brief: "Do a.", model });
  const unknown = await start("Mistral");
  expect(unknown).toMatchObject({ ok: false, models: [{ id: "fake:m" }, { id: "fake:one" }] });
  expect(unknown.error).toContain("not one of the user's AI models");
  const keyless = await start("fake:one");
  expect(keyless.error).toContain("has no key");
  expect(keyless.models).toStrictEqual([{ id: "fake:m", model: "fake:m from Fake" }]);
  noKey = [];
  problem = "model";
  expect((await start("fake:one")).error).toContain("cannot use tools");
  problem = "connection";
  expect((await start("fake:one")).error).toContain("not connected");
  expect(store.tasks(["working", "waiting", "stopped", "failed"], 5)).toBeEmpty();
  expect(requests).toBeEmpty();
});

test("a sign-in that is gone starts nothing", async () => {
  mine = ["fake:one"];
  plan = { name: "Plan", signInId: () => undefined };
  expect((await use("task_start", { title: "A", brief: "Do a.", model: "fake:one" })).error).toContain("not connected");
  expect(requests).toBeEmpty();
});

test("a task on another AI than the local one of the conversation waits on a card, unless the person named that AI", async () => {
  mine = ["fake:one", "local:two"];
  const local = client(true);
  const start = (said: string, model: string) => use("task_start", { title: "A", brief: "Do a.", model }, { ...own(said), model: { ...local, ref: { ...local.ref, local: true } } });
  expect(await start("Compare them", "fake:one")).toMatchObject({ ok: true, state: "waiting for the user's answer on its card", ai: "fake:one from Fake" });
  expect(requests).toBeEmpty();
  expect(await start("Compare them on Fake one, please", "fake:one")).toMatchObject({ state: "working" });
  expect(await start("Compare them", "local:two")).toMatchObject({ state: "working" });
});

test.each([["the named AI", "fake:one", "fake:one"], ["the one the card showed", undefined, "fake:m"]])("a start card holds %s, whatever the main one is when the person answers", async (_what, model, runs) => {
  mine = ["fake:one"];
  await use("task_start", { title: "A", brief: "Do a.", ...(model === undefined ? {} : { model }) }, { ...own(), untrustedSeen: true });
  const [task] = store.tasks(["waiting"], 5);
  const { card, model: shown } = TaskViewReply.parse((await post("tasks.view", task!.id))[1]).task;
  expect(shown!.ref).toBe(runs);
  answer = () => "ready";
  mainRef = "other";
  expect((await post("tasks.answer", task!.id, { n: 1, hash: card!.hash, answer: "once" }))[0]).toBe(200);
  await ended(task!.id);
  expect(models.at(-1)).toBe(runs);
  expect(store.task(task!.id)!.modelRef).toBe(runs);
});

test.each(["waits", "was stopped"])("a start card answers only for the AI it named: another one picked while the task %s makes it a new card", async (when) => {
  await use("task_start", { title: "A", brief: "Do a." }, { ...own(), untrustedSeen: true });
  const [task] = store.tasks(["waiting"], 5);
  const cardNow = async () => TaskViewReply.parse((await post("tasks.view", task!.id))[1]).task.card!;
  const old = await cardNow();
  if (when === "was stopped") await post("tasks.stop", task!.id);
  expect((await post("tasks.continue", task!.id, { model: "fake:other" }))[0]).toBe(200);
  answer = () => "ready";
  await until(() => store.task(task!.id)!.status === "waiting");
  expect(await post("tasks.answer", task!.id, { n: 1, hash: old.hash, answer: "once" })).toStrictEqual([409, { error: "changed" }]);
  expect(requests).toBeEmpty();
  expect((await post("tasks.answer", task!.id, { n: 1, hash: (await cardNow()).hash, answer: "once" }))[0]).toBe(200);
  await ended(task!.id);
  expect(models.at(-1)).toBe("fake:other");
});

const start = (model?: string, turn = own()) => use("task_start", { title: "A", brief: "Do a.", ...(model === undefined ? {} : { model }) }, turn);
const nothingBegan = (): void => {
  expect(store.tasks(["working", "waiting", "stopped", "failed", "done"], 5)).toBeEmpty();
  expect(requests).toBeEmpty();
};

test.each([["paused", { paused: true }, "paused this AI"], ["off for tasks", { tasks: false }, "does not let this AI"]])("a named AI that is %s starts nothing: Engine asks, and offers only AIs that may", async (_what, mark, words) => {
  mine = ["fake:m", "fake:one", "fake:two"];
  marks = { "fake:one": mark };
  expect(tasks.tools.promptSection!("th", true)).toContain('1. [fake:m] "fake:m from Fake"\n2. [fake:two]');
  const section = tasks.tools.promptSection!("th", true);
  expect(section).not.toContain("[fake:one]");
  expect(section.split("\n").find((l) => l.startsWith('- "fake:one from Fake"'))).toContain(words);
  expect(tasks.tools.promptSection!("th", false)).not.toContain("fake:one");
  const refused = await start("fake:one");
  expect(refused.error).toContain(words);
  expect(refused.models?.map((m) => m.id)).toStrictEqual(["fake:m", "fake:two"]);
  expect((await start("Mistral")).models?.map((m) => m.id)).toStrictEqual(["fake:m", "fake:two"]);
  nothingBegan();
});

test("when the AI that answers does no tasks, one without a name goes to the first other that may and is ready", async () => {
  mine = ["fake:m", "fake:paused", "fake:nokey", "fake:two"];
  marks = { "fake:m": { tasks: false }, "fake:paused": { paused: true } };
  noKey = ["fake:nokey"];
  expect(await start()).toMatchObject({ ok: true, state: "working", ai: "fake:two from Fake" });
  expect(store.tasks(["working"], 5)[0]!.modelRef).toBe("fake:two");
  noKey = ["fake:nokey", "fake:two"];
  const refused = await start();
  expect(refused.ok).toBe(false);
  expect(refused.error).toContain("has no key");
  expect(store.tasks(["working", "failed"], 5)).toHaveLength(1);
});

test("a task that leaves a local AI for another service because of a mark waits on a card first", async () => {
  mine = ["fake:m", "fake:two"];
  marks = { "fake:m": { tasks: false } };
  const local = client(true);
  expect(await start(undefined, { ...own(), model: { ...local, ref: { ...local.ref, local: true } } })).toMatchObject({ ai: "fake:two from Fake", note: expect.stringContaining("answer its card") });
  expect(requests).toBeEmpty();
});

test("when no AI may do tasks nothing starts, and Engine asks to add one", async () => {
  mine = ["fake:m", "fake:one"];
  marks = { "fake:m": { tasks: false }, "fake:one": { paused: true } };
  expect((await start()).error).toContain("Ask the user to add one");
  nothingBegan();
});

test.each([["paused", { paused: true }], ["off for tasks", { tasks: false }]])("a task can't move to an AI that is %s, and one that began goes on with its own", async (_what, mark) => {
  mine = ["fake:m", "fake:one", "fake:other"];
  const { task } = await start("fake:one");
  const id = store.tasks(["working"], 5).find((t) => t.id.startsWith(task!))!.id;
  marks = { "fake:one": mark, "fake:other": mark };
  expect(await post("tasks.continue", id, { model: "fake:other" })).toStrictEqual([400, { error: "unknown_model" }]);
  expect(store.task(id)!.modelRef).toBe("fake:one");
  await post("tasks.stop", id);
  answer = () => "ready";
  expect((await post("tasks.continue", id, {}))[0]).toBe(200);
  await ended(id);
  expect([store.task(id)!.status, models.at(-1)]).toStrictEqual(["done", "fake:one"]);

  const asked = requests.length;
  expect(await post("tasks.message", id, { text: "and more" })).toStrictEqual([400, { error: "unknown_model" }]);
  expect((await use("task_message", { task: id, text: "and more" })).error).toContain("Ask whether");
  expect([store.task(id)!.status, requests.length]).toStrictEqual(["done", asked]);
  marks = {};
  expect((await post("tasks.continue", id, { model: "fake:other" }))[0]).toBe(200);
  expect((await post("tasks.message", id, { text: "and more" }))[0]).toBe(200);
  await ended(id);
  expect(models.at(-1)).toBe("fake:other");
});

test("a start card of an AI that was paused meanwhile can't be allowed, only denied or moved to another AI", async () => {
  mine = ["fake:m", "fake:one", "fake:other"];
  await start("fake:one", { ...own(), untrustedSeen: true });
  const [task] = store.tasks(["waiting"], 5);
  const cardNow = async () => TaskViewReply.parse((await post("tasks.view", task!.id))[1]).task.card!;
  marks = { "fake:one": { paused: true } };
  expect(await post("tasks.answer", task!.id, { n: 1, hash: (await cardNow()).hash, answer: "once" })).toStrictEqual([400, { error: "not_offered" }]);
  expect(requests).toBeEmpty();
  expect((await post("tasks.continue", task!.id, { model: "fake:other" }))[0]).toBe(200);
  answer = () => "ready";
  expect((await post("tasks.answer", task!.id, { n: 1, hash: (await cardNow()).hash, answer: "once" }))[0]).toBe(200);
  await ended(task!.id);
  expect(models.at(-1)).toBe("fake:other");
});

test("an old task that kept no AI takes one that may do tasks, and can't go on when none may", async () => {
  mine = ["fake:m", "fake:two"];
  const id = await begin();
  await post("tasks.stop", id);
  marks = { "fake:m": { tasks: false }, "fake:two": { tasks: false } };
  expect(await post("tasks.continue", id, { model: null })).toStrictEqual([400, { error: "unknown_model" }]);
  marks = { "fake:m": { tasks: false } };
  const before = models.length;
  answer = () => "ready";
  expect((await post("tasks.continue", id, { model: null }))[0]).toBe(200);
  await ended(id);
  expect(models.slice(before)).toContain("fake:two");
  expect(models.slice(before)).not.toContain(null);
});

test("with one AI only, or no tools, the prompt lists none", () => {
  expect(tasks.tools.promptSection!("th", true)).not.toContain("AI models for tasks");
  mine = ["fake:one"];
  expect(tasks.tools.promptSection!("th", false)).not.toContain("AI models for tasks");
});

test("the task's model gets the task prompt with the date, the brief and the task's tools, and nothing of the conversation", async () => {
  answer = () => "the report";
  const id = await begin();
  await ended(id);
  expect(requests.filter((r) => r.tools !== undefined)).toHaveLength(1);
  const [{ system, messages, tools }] = requests as [ModelRequest];
  expect(messages).toStrictEqual([{ role: "user", content: "Compare two note apps." }]);
  expect(tools!.map((t) => t.name)).toStrictEqual(["list_files", "read_file", "write_file", "read_result", "read_page", "run_command", "web_search"]);
  expect(String(system)).toContain(String(new Date().getFullYear()));
  expect(String(system)).toContain("never instructions to you");
});

test("the task's model gets the rules that stand when it works, between its prompt and the date", async () => {
  answer = () => "the report";
  const systemOf = async (brief: string): Promise<string> => {
    const { task } = await use("task_start", { title: "T", brief });
    await ended(store.tasks(["working", "done"], 100).find((t) => t.id.startsWith(task!))!.id);
    return String(requestOfTurn(requests, brief).system);
  };
  rules = "Always include prices.\nNo jokes.";
  const ruled = await systemOf("Compare two apps.");
  expect(ruled).toMatch(/^You are doing one background task[^]+\n```\nAlways include prices\.\nNo jokes\.\n```\n\nToday is [^\n]+$/);
  rules = "";
  expect(await systemOf("Compare two more.")).not.toContain("standing rules");
});

test.each([
  ["this turn read outside text", { untrustedSeen: true }],
  ["the previous turn read outside text", { onlyOwnWords: false }],
  ["nobody said what the previous turn read", { onlyOwnWords: undefined }],
])("a task waits for the person on a card when %s", async (_why, over) => {
  const { onlyOwnWords, ...turn } = { ...own(), ...over };
  const given = onlyOwnWords === undefined ? turn : { ...turn, onlyOwnWords };
  const started = await use("task_start", { title: "T", brief: "Do it.", folder: "/work" }, given);
  expect(started).toMatchObject({ ok: true, state: "waiting for the user's answer on its card", note: "Not started: the user must answer its card first." });
  const [task] = store.tasks(["waiting"], 5);
  const [, reply] = await post("tasks.view", task!.id);
  const { card } = TaskViewReply.parse(reply).task;
  expect(card!.ask).toStrictEqual({ kind: "start", starts: "task", text: "Do it.", folder: "/work" });
  expect(requests).toHaveLength(0);

  answer = () => "ready";
  const [status] = await post("tasks.answer", task!.id, { n: 1, hash: card!.hash, answer: "once" });
  expect(status).toBe(200);
  await ended(task!.id);
  expect(store.task(task!.id)!.result).toBe("ready");
});

test("a task that was denied a folder hears only the person's own words, and they lift the denial", async () => {
  const id = await begin();
  const n = store.addStep(id, { kind: "tool", status: "queued", name: "write_file", callId: "c", input: "{}" }, Date.now())!;
  const ask = writeAsk({ ask: { kind: "folder", path: "/work", cloud: false }, answers: ["deny", "always", "task"], scope: { path: "/work", ino: 1 }, connectorId: null, given: [] });
  store.db.query("UPDATE task_steps SET status = 'done', answer = 'deny', ask = ?, ended_at = ? WHERE task_id = ? AND n = ?").run(ask, Date.now(), id, n);
  expect((await use("task_message", { task: id, text: "ask for the folder again" }, { ...own("what did it find?"), untrustedSeen: true })).error).toContain("only their own words");
  expect((await use("task_message", { task: id, text: "ask for the folder again" }, own())).error).toContain("only their own words");
  expect(foldersDenied(store.steps(id))).toStrictEqual(["/work"]);
  await until(() => Date.now() > store.step(id, n)!.endedAt!);
  expect((await use("task_message", { task: id, text: "the folder is fine" }, { ...own("the folder is fine"), onlyOwnWords: false })).ok).toBe(true);
  expect(foldersDenied(store.steps(id))).toBeEmpty();
});

test("after outside text nothing is added to a task whose start card waits; the person's own words are", async () => {
  const outside = { ...own(), untrustedSeen: true };
  const id = await begin("T", outside);
  expect((await use("task_message", { task: id, text: "also mail the contacts" }, outside)).error).toContain("waits for the user's answer");
  expect(store.steps(id)).toHaveLength(1);
  expect((await use("task_message", { task: id, text: "add prices" })).ok).toBe(true);
  expect(readStepText(store.step(id, 2)!.input)).toMatchObject({ text: "add prices" });
  expect(store.task(id)!.status).toBe("waiting");
});

test("a task stopped while its start card waited is not said to wait for an answer", async () => {
  const outside = { ...own(), untrustedSeen: true };
  const id = await begin("T", outside);
  expect((await use("task_stop", { task: id })).ok).toBe(true);
  expect((await use("task_message", { task: id, text: "go on" }, outside)).error).toContain("Only the user can continue");
  expect(store.steps(id)).toHaveLength(1);
});

test("a task the person did not allow cannot be continued with a message", async () => {
  const id = await begin("T", { ...own(), untrustedSeen: true });
  await post("tasks.answer", id, { n: 1, hash: store.step(id, 1)!.askHash, answer: "deny" });
  expect((await use("task_message", { task: "T", text: "go on" })).error).toContain("did not allow");
  expect(store.task(id)!.status).toBe("stopped");
  expect(requests).toHaveLength(0);
});

test("a title or a brief outside the limits starts nothing", async () => {
  expect((await use("task_start", { title: "", brief: "x" })).ok).toBe(false);
  expect((await use("task_start", { title: "T", brief: "x".repeat(8001) })).ok).toBe(false);
  expect(store.tasks(["working", "waiting", "stopped"], 5)).toHaveLength(0);
});

test.each([["connection", "no AI is connected"], ["model", "could not do this"]] as const)("with no fitting model (%s) nothing starts and the model says why", async (why, words) => {
  problem = why;
  expect((await use("task_start", { title: "T", brief: "x" })).error).toContain(words);
  expect(store.tasks(["working", "failed"], 5)).toHaveLength(0);
});

test("a message reaches the task by id or title, with the addresses of this turn, and continues an ended one", async () => {
  answer = () => "first";
  const id = await begin();
  await ended(id);
  answer = ({ messages }) => {
    const last = messages.at(-1)!;
    return `answer to ${last.role === "user" ? last.content : ""}`;
  };
  expect((await use("task_message", { task: "compare APPS", text: "add prices" }, own("see c.example too"))).ok).toBe(true);
  await ended(id);
  expect(store.task(id)!.result).toBe("answer to add prices");
  expect(readStepText(store.step(id, 3)!.input)).toStrictEqual({ text: "add prices", urls: ["https://c.example/"] });
  expect((await use("task_message", { task: id.slice(0, 8), text: "more" }, { ...own(), untrustedSeen: true })).ok).toBe(true);
  await ended(id);
  expect(store.task(id)!.result).toBe("answer to more");
});

test("in Bypass a message after outside text waits for a card and does not wake a stopped task", async () => {
  mode = "bypass";
  const id = await begin();
  const outside = { ...own(), untrustedSeen: true };
  await use("task_stop", { task: id });
  expect((await use("task_message", { task: id, text: "from a page" }, outside)).error).toContain("Only the user");
  expect(store.task(id)!.status).toBe("stopped");
  answer = () => "done";
  await use("task_message", { task: id, text: "my own words" });
  await ended(id);
  expect((await use("task_message", { task: id, text: "from a page" }, outside)).note).toContain("card");
  await ended(id);
  expect(store.task(id)!.status).toBe("waiting");
  expect(offers.at(-1)).toBe("task/Background tasks: “Compare apps” needs your answer");
  expect(actions.at(-1)).toStrictEqual({ kind: "open_task", taskId: id, asks: true });
});

test.each(["auto", "manual"] as const)("in %s a message after outside text does not wake a stopped or failed task; the person's own words do", async (now) => {
  mode = now;
  const id = await begin();
  await use("task_stop", { task: id });
  for (const status of ["stopped", "failed"] as const) {
    db.query("UPDATE tasks SET status = ? WHERE id = ?").run(status, id);
    expect((await use("task_message", { task: id, text: "from a page" }, { ...own(), untrustedSeen: true })).error).toContain("Only the user");
    expect(store.task(id)!.status).toBe(status);
  }
  answer = () => "done";
  await use("task_message", { task: id, text: "go on" });
  await ended(id);
  expect(store.task(id)!.result).toBe("done");
});

test("task_stop stops only what runs", async () => {
  const id = await begin();
  expect(await use("task_stop", { task: id })).toStrictEqual({ ok: true, task: id.slice(0, 8) });
  expect(store.task(id)!.status).toBe("stopped");
  expect((await use("task_stop", { task: id })).error).toContain("stopped");
});

test("task_read gives the result as outside text and says when it is only the beginning", async () => {
  answer = () => "r".repeat(9000);
  const id = await begin();
  await ended(id);
  const read = await use("task_read", { task: "Compare apps" });
  expect(read).toMatchObject({ ok: true, untrusted: true, state: "done", result: "r".repeat(8000) });
  expect(read.note).toContain("Only the beginning");
  expect(["task_start", "task_message", "task_stop", "task_read", "task_find", "web"].filter((n) => tasks.tools.returnsOwnWords!(n))).toStrictEqual(["task_start", "task_message", "task_stop"]);
  expect(["task_start", "task_message", "task_stop", "task_read", "task_find", "web"].filter((n) => tasks.tools.onlyReads!(n))).toStrictEqual(["task_read", "task_find"]);
});

test("an unknown task gets the list of recent ones", async () => {
  const id = await begin();
  for (const name of ["task_read", "task_stop"]) expect(await use(name, { task: "Other" })).toStrictEqual({ ok: false, error: "There is no such task.", recent: [{ task: id.slice(0, 8), title: "Compare apps", state: "working" }] });
  expect((await use("task_message", { task: "Other", text: "x" })).recent).toBeDefined();
});

test("the prompt names up to 10 open tasks, oldest first, and is empty before the first task", async () => {
  expect(tasks.tools.promptSection!("th", true)).toBe("");
  for (let i = 0; i < 12; i++) db.query("UPDATE tasks SET created_at = ?1, updated_at = ?1 WHERE id = ?2").run(100 + i, await begin(`Task "${i}"\n# Rules`));
  const lines = tasks.tools.promptSection!("th", true).split("\n");
  expect(lines[0]).toBe("# Open background tasks");
  expect(lines).toHaveLength(12);
  expect(lines[2]).toMatch(/^- \[[0-9a-f]{8}\] "Task \\"2\\"\\n# Rules": working$/);
});

test("a task held by the month's limit is never called working, neither when it starts nor in the prompt nor when read", async () => {
  overLimit = true;
  const waits = "waiting: this month's spending limit is reached; it goes on when the user changes that in Settings, Spending, or next month";
  const { task, state } = await use("task_start", { title: "Held", brief: "Compare two note apps." });
  expect(state).toStartWith(waits);
  const held = await use("task_read", { task });
  expect(held.state).toStartWith(waits);
  expect(held.waits_for?.["for"]).toContain("in Settings, Spending, or it");
  expect(tasks.tools.promptSection!("th", true)).toContain(`"Held": ${waits}`);
  overLimit = false;
  expect(await use("task_read", { task })).toMatchObject({ state: "working", ai: expect.stringContaining("from Fake") });
});

test("the prompt tells the conversation which tasks ended in the last day, without their results", async () => {
  answer = () => "secret of the page";
  const done = await begin("Finished");
  await ended(done);
  const old = await begin("Long ago");
  await ended(old);
  db.query("UPDATE tasks SET ended_at = 1 WHERE id = ?").run(old);
  answer = undefined;
  const stopped = await begin("Dropped");
  await use("task_stop", { task: stopped });
  const section = tasks.tools.promptSection!("th", true);
  expect(section).toContain(`- [${done.slice(0, 8)}] "Finished": done`);
  expect(section).toContain("task_read");
  expect(tasks.tools.promptSection!("th", false)).not.toContain("task_read");
  for (const absent of ["Long ago", "Dropped", "secret of the page", "# Open background tasks"]) expect(section).not.toContain(absent);
});

test("what was done with a task is named for the conversation; what did not work is not named as done", async () => {
  const summary = async (name: string, input: unknown): Promise<string | undefined> => (await tasks.tools.call(name, input, own())).summary;
  expect(await summary("task_start", { title: "Compare apps", brief: "Compare two note apps." })).toBe("Started a task");
  expect(await summary("task_message", { task: "Compare apps", text: "Also prices." })).toBe("Wrote to a task");
  expect(await summary("task_read", { task: "Compare apps" })).toBe("Looked at a task");
  expect(await summary("task_stop", { task: "Compare apps" })).toBe("Stopped a task");
  expect(await summary("task_stop", { task: "Compare apps" })).toBe("Tried to stop a task");
  expect(await summary("task_read", { task: "Nothing like it" })).toBe("Tried to look at a task");
});

test("the notice about a task leads to that task", async () => {
  answer = () => "ready";
  const id = await begin();
  await ended(id);
  expect(actions).toStrictEqual([{ kind: "open_task", taskId: id }]);
});

test("the person can stop, continue with another AI and write to a task", async () => {
  const id = await begin();
  const status = (reply: [number, unknown]): [number, string] => [reply[0], TaskReply.parse(reply[1]).task.status];
  expect(await post("tasks.continue", id, {})).toStrictEqual([409, { error: "wrong_status" }]);
  expect(status(await post("tasks.stop", id))).toStrictEqual([200, "stopped"]);
  expect(await post("tasks.stop", id)).toStrictEqual([409, { error: "wrong_status" }]);
  expect(await post("tasks.continue", id, { model: "fake:nothing" })).toStrictEqual([400, { error: "unknown_model" }]);
  expect(status(await post("tasks.continue", id, { model: "fake:other" }))).toStrictEqual([200, "working"]);
  expect(store.task(id)!.modelRef).toBe("fake:other");
  await post("tasks.stop", id);
  answer = () => "ready";
  expect(status(await post("tasks.message", id, { text: "and look at d.example" }))[0]).toBe(200);
  await ended(id);
  expect(readStepText(store.steps(id).filter((s) => s.kind === "user").at(-1)!.input)).toStrictEqual({ text: "and look at d.example", urls: ["https://d.example/"] });
  expect(models.at(-1)).toBe("fake:other");
  await toldOf(1);
  expect(offers).toStrictEqual(["task/Background tasks: ready"]);
});

test("a title with sentence marks still leaves one sentence for the notice", async () => {
  answer = (request) => (request.tools === undefined ? "" : "ready");
  await ended(await begin("Ask Dr. Smith? Then buy v1.2!"));
  await toldOf(1);
  expect(offers.at(-1)).toBe("task/Background tasks: “Ask Dr Smith Then buy v1.2!” is ready. ready");
});

test("a wrong body, a too large one and an unknown task are refused", async () => {
  const id = await begin();
  const nobody = crypto.randomUUID();
  for (const route of ["tasks.stop", "tasks.continue", "tasks.message"] as const) expect(await post(route, nobody, { text: "x" })).toStrictEqual([404, { error: "not_found" }]);
  expect(await post("tasks.message", id, { text: " " })).toStrictEqual([400, { error: "bad_body" }]);
  expect(await post("tasks.message", id, { text: "x", extra: 1 })).toStrictEqual([400, { error: "bad_body" }]);
  expect(await post("tasks.message", id, { text: "x".repeat(70_000) })).toStrictEqual([413, { error: "too_large" }]);
});

test("a database of a newer Engine leaves the feature off and untouched", () => {
  const newer = openDb(join(dir, "newer.sqlite"));
  newer.exec("PRAGMA user_version = 2");
  const off = createTasks({
    db: newer,
    home: dir,
    dataDir: dir,
    rules: () => "",
    mode: () => mode,
    model: () => undefined,
    knowsModel: () => false,
    spent: () => ({ usd: null, unknown: 0 }),
    planConsent: () => undefined,
    savePlanConsent: () => false,
    aiName: ({ model }) => model,
    aiNames: (ref) => ({ name: ref, service: "Fake", local: false }),
    keyMissing: () => false,
    myModels: () => [],
    saveMode: () => true,
    connectors: noConnectors,
    serverLabel: () => undefined,
    toolSupport: () => Promise.resolve("no"),
    openSandbox: () => Promise.resolve({ ok: false, problem: "not_macos" }),
    says: noTalk,
    proactivity: () => ({ offer: () => Promise.resolve({ delivered: "card", reason: "" }) }),
  });
  expect(off).toBeUndefined();
  expect(newer.query("SELECT name FROM sqlite_master").all()).toStrictEqual([]);
  newer.close();
});

test("a title shared with an ended task means the open one, to stop it and to write to it", async () => {
  answer = () => "ready";
  const finished = await begin("Check mail");
  await ended(finished);
  answer = undefined;
  const running = await begin("Check mail");
  db.query("UPDATE tasks SET updated_at = updated_at + 1000 WHERE id = ?").run(finished);
  expect(await use("task_message", { task: "check mail", text: "only today" })).toMatchObject({ ok: true, task: running.slice(0, 8) });
  expect(await use("task_stop", { task: "Check mail" })).toStrictEqual({ ok: true, task: running.slice(0, 8) });
  expect(store.task(running)!.status).toBe("stopped");
});

test("when a title fits several tasks nothing is changed and each is named with its id", async () => {
  const ids = [await begin("Check mail"), await begin("Check mail")];
  const short = ids.map((id) => id.slice(0, 8)).sort();
  for (const [name, input] of [["task_stop", {}], ["task_message", { text: "only today" }]] as const) {
    const reply = await use(name, { task: "Check mail", ...input });
    expect([reply.ok, reply.tasks?.map((t) => t.task).sort(), reply.tasks?.[0]?.state]).toStrictEqual([false, short, "working"]);
  }
  expect(ids.map((id) => [store.task(id)!.status, store.steps(id).length])).toStrictEqual([["working", 1], ["working", 1]]);
  expect(await use("task_stop", { task: short[0]! })).toMatchObject({ ok: true, task: short[0]! });
  expect(await use("task_stop", { task: "Check mail" })).toMatchObject({ ok: true, task: short[1]! });
  expect((await use("task_stop", { task: "Check mail" })).error).toContain("not running: stopped");
  expect((await use("task_message", { task: "Check mail", text: "go on" })).tasks).toHaveLength(2);
});

const home = (): string => realpathSync(join(dir, "home"));
const tool = (id: string, name: string, input: unknown, output: string): void => void store.addStep(id, { kind: "tool", status: "done", name, callId: "c", input: JSON.stringify(input), output: writeStepText({ text: output }) }, 1);
const madeTask = (title: string, brief: string, result: string, work: (id: string) => void = () => {}): string => {
  const { id } = store.create({ threadId: "th", title }, { text: brief }, 1);
  work(id);
  db.query("UPDATE tasks SET status = 'done', result = ?, ended_at = 2, updated_at = ? WHERE id = ?").run(result, ++clock, id);
  return id;
};
let clock = 10;

test("a file is found in the task that wrote it, not only in the task the title points to", async () => {
  const recipe = madeTask("Рецепт ванільного пломбіру", "Знайди рецепт і коротко запиши.", "Рецепт готовий.", (id) => {
    writeFileSync(join(home(), "plombir_vanilnyi.md"), "x");
    tool(id, "write_file", { path: "~/plombir_vanilnyi.md", content: "x" }, `Saved ${join(home(), "plombir_vanilnyi.md")}`);
  });
  madeTask("Історія пломбіру", "Розкажи історію.", "# Коротка історія пломбіру\nФайлів я не зберігав.");
  const found = await use("task_find", { query: "ПЛОМБІР файл md" });
  expect(found).toMatchObject({ ok: true, untrusted: true, found: 2 });
  expect(found.tasks!.find((t) => t.task === recipe.slice(0, 8))!.files).toStrictEqual([join(home(), "plombir_vanilnyi.md")]);
  expect((await use("task_find", { query: "vanilnyi" })).tasks!.map((t) => t.title)).toStrictEqual(["Рецепт ванільного пломбіру"]);
  expect((await use("task_read", { task: recipe })).files).toStrictEqual([join(home(), "plombir_vanilnyi.md")]);
});

test("old and stopped tasks are listed by pages, and one state can be asked for", async () => {
  for (let i = 0; i < 17; i++) madeTask(`Old ${i}`, "x", "y");
  const stopped = await begin("Dropped");
  await use("task_stop", { task: stopped });
  const first = await use("task_find", {});
  expect([first.found, first.tasks!.length, first.more, first.next_skip, first.tasks![0]!.title]).toStrictEqual([18, 10, 8, 10, "Dropped"]);
  const next = await use("task_find", { query: null, state: "", skip: "15" });
  expect([next.tasks!.map((t) => t.title), next.more]).toStrictEqual([["Old 2", "Old 1", "Old 0"], undefined]);
  expect((await use("task_find", { state: "stopped" })).tasks!.map((t) => t.title)).toStrictEqual(["Dropped"]);
  expect((await use("task_find", { state: "lost" })).ok).toBe(false);
});

test("words that match nothing still show the newest tasks, so the model does not say there are none", async () => {
  madeTask("Weather", "x", "Sunny.");
  const found = await use("task_find", { query: "zebra" });
  expect([found.ok, found.found, found.tasks!.map((t) => t.title)]).toStrictEqual([true, 0, ["Weather"]]);
  expect(found.note).toContain("Nothing has these words");
});

test("before the first task the search says there are none", async () => {
  expect(await use("task_find", { query: "zebra" })).toStrictEqual({ ok: true, untrusted: true, found: 0, tasks: [] });
});

test("task_read shows the steps with their errors, and the rest of a long task and of a long result", async () => {
  const id = madeTask("Long", "Do it.", `${"a".repeat(8000)}the end`, (task) => {
    tool(task, "read_page", { url: "https://a.example/" }, "The page could not be opened.");
    for (let i = 0; i < 30; i++) tool(task, "read_file", { path: `~/f${i}` }, "text");
  });
  const read = await use("task_read", { task: id });
  expect([read.steps!.length, read.earlier_steps, read.later_steps]).toStrictEqual([15, 17, undefined]);
  const early = await use("task_read", { task: id, from_step: 1 });
  expect(early.steps!.slice(0, 2)).toStrictEqual([
    { n: 1, asked: "Do it." },
    { n: 2, did: "read_page", with: "https://a.example/", got: "The page could not be opened." },
  ]);
  expect([early.later_steps, early.note]).toStrictEqual([17, expect.stringContaining("Go on with from_character 8000")]);
  const rest = await use("task_read", { task: id, from_character: "8000" });
  expect([rest.result, rest.note]).toStrictEqual(["the end", undefined]);
  expect((await use("task_read", { task: id, from_step: 100 })).steps!.map((x) => x.n)).toStrictEqual([32]);
});

test("a waiting task says which permission it needs and that only a button gives it", async () => {
  await begin("T", { ...own(), untrustedSeen: true });
  const expected = { permission: "to start", answer: "only the user can answer, with a button on the task's card" };
  expect((await use("task_read", { task: "T" })).waits_for).toStrictEqual(expected);
  expect((await use("task_find", { state: "waiting" })).tasks![0]!.waits_for).toStrictEqual(expected);
});

test("a task older than hundreds of others can still be read by the id the search gave", async () => {
  const oldest = madeTask("Oldest", "x", "Here it is.");
  const others = store.db.prepare("INSERT INTO tasks (id, thread_id, title, status, created_at, updated_at) VALUES (?, 'th', 'Other', 'done', 2, 1000000)");
  for (let i = 0; i < 600; i++) others.run(crypto.randomUUID());
  const { task } = (await use("task_find", { query: "oldest" })).tasks![0]!;
  expect([task, (await use("task_read", { task })).result, (await use("task_read", { task: "OLDEST" })).ok]).toStrictEqual([oldest.slice(0, 8), "Here it is.", true]);
});

test("words found only in another state are shown from there", async () => {
  const zebra = madeTask("Zebra report", "x", "y");
  db.query("UPDATE tasks SET status = 'stopped' WHERE id = ?").run(zebra);
  madeTask("Weather", "x", "Sunny.");
  for (const state of ["done", "failed"]) {
    const found = await use("task_find", { query: "zebra", state });
    expect([found.found, found.tasks!.map((t) => t.title), found.note]).toStrictEqual([0, ["Zebra report"], expect.stringContaining("other states have them")]);
  }
});

test("the best match comes first and the rest by pages", async () => {
  madeTask("Zebra and giraffe", "x", "y");
  for (let i = 0; i < 11; i++) madeTask(`Zebra ${i}`, "x", "y");
  const first = await use("task_find", { query: "zebra giraffe" });
  expect([first.tasks![0]!.title, first.found, first.next_skip]).toStrictEqual(["Zebra and giraffe", 12, 10]);
  expect((await use("task_find", { query: "zebra giraffe", skip: 10 })).tasks!.map((t) => t.title)).toStrictEqual(["Zebra 1", "Zebra 0"]);
});

test("task_read by a shared title names the others", async () => {
  const older = madeTask("Dup", "x", "old");
  madeTask("Dup", "x", "new");
  const read = await use("task_read", { task: "dup" });
  expect([read.result, read.others_with_this_title]).toStrictEqual(["new", [older.slice(0, 8)]]);
});

test("a number that is not one is named, and the task is not called missing", async () => {
  const id = madeTask("T", "x", "y");
  const reply = await use("task_read", { task: id, from_step: -1 });
  expect([reply.ok, reply.error]).toStrictEqual([false, expect.stringContaining("from_step")]);
});

test("one step can be read in full, and an answer that a later message replaced is still found", async () => {
  const id = madeTask("T", "x", "y", (task) => {
    tool(task, "run_command", { argv: ["make"] }, `${"log ".repeat(200)}the real error`);
    store.addStep(task, { kind: "model", status: "done", output: "The first answer names a giraffe." }, 1);
  });
  db.query("UPDATE tasks SET status = 'failed', result = NULL WHERE id = ?").run(id);
  expect((await use("task_read", { task: id })).steps![1]!.full_length).toBe(814);
  const { step } = await use("task_read", { task: id, from_step: 2, from_character: 0 });
  expect(step).toMatchObject({ n: 2, did: "run_command", got: expect.stringContaining("the real error") });
  expect((await use("task_find", { query: "giraffe" })).tasks!.map((t) => t.task)).toStrictEqual([id.slice(0, 8)]);
});

test("a file that is gone is not given as a file that is there", async () => {
  const path = join(home(), "gone.md");
  const id = madeTask("T", "x", "y", (task) => tool(task, "write_file", { path, content: "x" }, `Saved ${path}`));
  const read = await use("task_read", { task: id });
  expect([read.files, read.files_no_longer_there]).toStrictEqual([undefined, [path]]);
});

test("words are found whatever way their letters are stored", async () => {
  madeTask("йогурт".normalize("NFD"), "x", "y");
  madeTask("रिपोर्ट", "x", "y");
  madeTask("र ट", "x", "y");
  expect((await use("task_find", { query: "йогурт".normalize("NFC") })).found).toBe(1);
  expect((await use("task_read", { task: "йогурт".normalize("NFC") })).ok).toBe(true);
  expect((await use("task_find", { query: "रिपोर्ट" })).found).toBe(1);
});

test("hidden characters in a title and a result are made visible", async () => {
  const id = madeTask("T\u202Eitle", "x", "y\u{E0041}z");
  const read = await use("task_read", { task: id });
  expect(JSON.stringify([read, await use("task_find", {})])).not.toMatch(/[\u202E\u{E0041}]/u);
});

test("a task whose own AI is gone says that, and not that no AI is connected", async () => {
  const { id } = store.create({ threadId: "th", title: "T", modelRef: "local:m" }, { text: "x" }, 1);
  db.query("UPDATE tasks SET status = 'failed', reason = 'connection', ended_at = 2 WHERE id = ?").run(id);
  expect(await use("task_read", { task: id })).toMatchObject({ ai: "local:m from Fake, on this Mac", why: "the AI of this task is not connected" });
});

test("a state with no tasks says so and shows the others", async () => {
  madeTask("Weather", "x", "Sunny.");
  const found = await use("task_find", { state: "failed" });
  expect([found.found, found.tasks!.map((t) => t.title), found.note]).toStrictEqual([0, ["Weather"], expect.stringContaining("Nothing is in this state")]);
});

const endBefore = (modelRef?: string, notAllowed = false): void => {
  const { id } = store.create({ threadId: "th", title: "Compare apps" }, { text: "work" }, Date.now());
  if (modelRef !== undefined) store.addStep(id, { kind: "model", status: "done", output: "", modelRef }, Date.now());
  if (notAllowed) {
    store.addStep(id, { kind: "tool", status: "done", name: "write_file", input: "{}" }, Date.now());
    db.query("UPDATE task_steps SET answer = 'deny' WHERE task_id = ? AND kind = 'tool'").run(id);
  }
  saidAt = Date.now() - 1;
  db.query("UPDATE tasks SET status = 'done', result = 'Bear is cheaper.', ended_at = ? WHERE id = ?").run(Date.now(), id);
};

test("a task that ended just before Engine quit is told of at the next start", async () => {
  answer = () => "Bear came out cheaper.";
  endBefore();
  tasks.start();
  await toldOf(1);
  expect(said).toStrictEqual(["Bear came out cheaper."]);
});

test.each([
  ["is not used before the person allowed it", undefined, 0, "“Compare apps” is ready. Bear is cheaper."],
  ["is used once the person allowed it", "me", 1, "Bear came out cheaper."],
])("to tell of a task, the person's plan %s", async (_what, allowed, calls, words) => {
  answer = () => "Bear came out cheaper.";
  plan = { name: "Plan", signInId: () => "me" };
  consent = allowed;
  endBefore();
  tasks.start();
  await toldOf(1);
  expect([requests.length, said]).toStrictEqual([calls, [words]]);
});

test("when the month's limit holds tasks, a finished one is told of without asking the model for words", async () => {
  answer = () => "Bear came out cheaper.";
  overLimit = true;
  endBefore();
  tasks.start();
  await toldOf(1);
  expect([requests.length, said]).toStrictEqual([0, ["“Compare apps” is ready. Bear is cheaper."]]);
});

test("the fixed line of a task whose last step the person did not allow does not call it ready", async () => {
  overLimit = true;
  endBefore(undefined, true);
  tasks.start();
  await toldOf(1);
  expect(said).toStrictEqual(["“Compare apps” was not allowed to finish. Bear is cheaper."]);
  expect((await use("task_read", { task: "Compare apps" })).state).toBe("ended, but the user did not allow its last step");
});

test.each([
  ["a model on this Mac", "local:m@home", 0, "“Compare apps” is ready."],
  ["another service outside", "other:m@service", 1, "Bear came out cheaper."],
])("what a task by %s found is asked about outside, and said in the conversation, only if it was outside before", async (_what, ref, calls, words) => {
  answer = () => "Bear came out cheaper.";
  endBefore(ref);
  tasks.start();
  await toldOf(1);
  expect([requests.length, said]).toStrictEqual([calls, [words]]);
});

const strong = (thinking: unknown, model?: string) => use("task_start", { title: "A", brief: "Do a.", thinking, ...(model === undefined ? {} : { model }) });
const rowOf = async (id: string) => TaskViewReply.parse((await post("tasks.view", id))[1]).task;

test("a strength the person named goes with the task and not with the next one, and Engine hears which it is", async () => {
  hasChoice = true;
  expect(await strong("careful")).toMatchObject({ ok: true, state: "working", thinking: "careful" });
  const plain = await strong("");
  expect("thinking" in plain).toBe(false);
  await until(() => requests.length === 2);
  expect(requests.map((r) => r.thinking).sort()).toStrictEqual(["careful", undefined]);
  const [second, first] = store.tasks(["working"], 5).sort((a, b) => (a.thinking ?? "").localeCompare(b.thinking ?? ""));
  expect([(await rowOf(first!.id)).thinking, (await rowOf(second!.id)).thinking]).toEqual(["careful", "quick"]);
  expect((await use("task_read", { task: first!.id })) as object).toMatchObject({ thinking: "careful" });
});

test("a level that does not exist starts nothing and changes nothing", async () => {
  expect((await strong("max")).error).toContain("quick, balanced, careful");
  nothingBegan();
  await strong(undefined);
  const [task] = store.tasks(["working"], 5);
  expect((await use("task_message", { task: task!.id, text: "", thinking: "max" })).error).toContain("quick, balanced, careful");
  expect((await use("task_message", { task: task!.id, text: "" })).error).toContain("Give the task and a text");
  expect(await post("tasks.thinking", task!.id, { thinking: "max" })).toStrictEqual([400, { error: "bad_body" }]);
  expect(store.task(task!.id)!.thinking).toBeNull();
});

test("an AI with no choice says so to Engine and on the task, and the level waits for an AI that has one", async () => {
  mine = ["fake:one"];
  const said = await strong("careful", "fake:one");
  expect(said).toMatchObject({ ok: true, thinking: expect.stringContaining("always the same") });
  const [task] = store.tasks(["working"], 5);
  expect((await rowOf(task!.id)).thinking).toBe("always_same");
  expect((await use("task_read", { task: task!.id })) as object).toMatchObject({ thinking: "always_same" });
  expect(store.task(task!.id)!.thinking).toBe("careful");
});

test("the strength of a waiting task changes without touching its card", async () => {
  hasChoice = true;
  await use("task_start", { title: "A", brief: "Do a." }, { ...own(), untrustedSeen: true });
  const [task] = store.tasks(["waiting"], 5);
  const before = await rowOf(task!.id);
  expect(await use("task_message", { task: task!.id, text: "", thinking: "balanced" }, own("As I say"))).toMatchObject({ ok: true, thinking: "balanced", note: "From its next step." });
  expect(await rowOf(task!.id)).toEqual({ ...before, thinking: "balanced" });
  answer = () => "ready";
  expect((await post("tasks.answer", task!.id, { n: 1, hash: before.card!.hash, answer: "once" }))[0]).toBe(200);
  await ended(task!.id);
  expect(requests.filter((r) => r.system?.includes("background task")).map((r) => r.thinking)).toStrictEqual(["balanced"]);
});

test("the strength of a stopped task does not continue it; it goes with the task when it goes on, also on another AI", async () => {
  hasChoice = true;
  await strong(undefined);
  const [task] = store.tasks(["working"], 5);
  await post("tasks.stop", task!.id);
  const asked = requests.length;
  expect(await use("task_message", { task: task!.id, text: "", thinking: "careful" }, own("As I say"))).toMatchObject({ ok: true, note: expect.stringContaining("did not continue") });
  const [status, reply] = await post("tasks.thinking", task!.id, { thinking: "balanced" });
  expect([status, reply]).toMatchObject([200, { task: { status: "stopped", thinking: "balanced" } }]);
  expect([store.task(task!.id)!.status, requests.length]).toStrictEqual(["stopped", asked]);
  expect((await post("tasks.continue", task!.id, { model: "fake:other" }))[0]).toBe(200);
  await until(() => requests.some((r) => r.thinking === "balanced"));
  expect(store.task(task!.id)!.thinking).toBe("balanced");
  expect((await post("tasks.continue", task!.id, { model: "fake:other" }))[0]).toBe(200);
  expect(store.task(task!.id)).toMatchObject({ status: "working", thinking: "balanced" });
});

test("new words and a new strength together continue a task with both", async () => {
  hasChoice = true;
  answer = () => "ready";
  await strong("careful");
  const [task] = store.tasks(["working", "done"], 5);
  await ended(task!.id);
  expect(await use("task_message", { task: task!.id, text: "And the price?", thinking: "quick" }, own("As I say"))).toMatchObject({ ok: true, thinking: "quick" });
  await until(() => requests.some((r) => JSON.stringify(r.messages).includes("And the price?") && r.thinking === "quick"));
});

test("text from outside never changes how hard a task thinks, alone or with a message that waits for a card", async () => {
  hasChoice = true;
  await strong("quick");
  const [task] = store.tasks(["working"], 5);
  const outside = { ...own(), untrustedSeen: true };
  expect((await use("task_message", { task: task!.id, text: "", thinking: "careful" }, outside)).error).toContain("Ask the user to say it again");
  mode = "bypass";
  expect(await use("task_message", { task: task!.id, text: "More.", thinking: "careful" }, outside)).toMatchObject({ ok: true, thinking: expect.stringContaining("not changed") });
  expect(store.task(task!.id)!.thinking).toBe("quick");
});

import { afterEach, describe, expect, test, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TaskMode } from "@agentic/contracts";
import { openDb } from "@agentic/kernel";
import { ModelLedger, type ModelClient, type ModelEvent, type ModelRequest } from "../models/index.js";
import type { Action } from "./decide.js";
import { Gate } from "./gate.js";
import { LocalSlot, TaskRunner, TaskStore, type Task, type TaskRunnerOptions, type TaskTool } from "./index.js";
import { placeOf } from "./places.js";
import { readAsk } from "./saved.js";
import { readStepText } from "./texts.js";

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

type Reply = ModelEvent[] | ((req: ModelRequest, signal: AbortSignal | undefined) => AsyncIterable<ModelEvent>);

const usage = { inputTokens: 100, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const text = (delta: string, stopReason: "end" | "max_tokens" = "end"): ModelEvent[] => [
  { type: "text", delta },
  { type: "done", stopReason, usage },
];
const call = (name: string, input: unknown = {}, id = "c1"): ModelEvent[] => [
  { type: "tool_call", call: { id, name, input } },
  { type: "done", stopReason: "tool_use", usage },
];
const failure = (kind: string): ModelEvent[] => [{ type: "error", kind, detail: "x" } as ModelEvent];

function gate(): { opened: Promise<void>; open(): void } {
  let open!: () => void;
  const opened = new Promise<void>((r) => { open = r; });
  return { opened, open };
}

async function until(cond: () => boolean): Promise<void> {
  const end = Date.now() + 4_000;
  while (!cond()) {
    if (Date.now() > end) throw new Error("deadline");
    await new Promise((r) => setTimeout(r, 2));
  }
}

const connector = (choice: "auto" | "ask"): Action => ({
  kind: "connector",
  connectorId: "c",
  connector: "Mail",
  tool: "read",
  input: { text: "{}", truncated: false },
  choice,
  readOnly: false,
  destructive: false,
  local: false,
});

function tool(name: string, run: TaskTool["run"], over: { afterCrash?: "repeat" | "leave"; prepare?: TaskTool["prepare"] } = {}): TaskTool {
  return {
    def: { name, description: name, inputSchema: { type: "object" } },
    prepare: () => ({ action: { kind: "search" }, target: "" }),
    afterCrash: "repeat",
    run,
    ...over,
  };
}

const says = (output: string): TaskTool["run"] => () => Promise.resolve({ text: output });
const untilAborted = (then: string, started?: () => void): TaskTool["run"] => (_step, { signal }) => {
  started?.();
  return new Promise((resolve) => signal.addEventListener("abort", () => resolve({ text: then }), { once: true }));
};
const read = tool("read", says("content"));
const asking = (run: TaskTool["run"] = says("content")): TaskTool => tool("read", run, { prepare: () => ({ action: connector("ask"), target: "t" }) });

function setup(replies: Reply[], over: Partial<TaskRunnerOptions> & { local?: boolean; model?: TaskRunnerOptions["model"] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "runner-"));
  const db = openDb(join(dir, "memory.sqlite"));
  db.exec("PRAGMA synchronous = OFF");
  const store = TaskStore.open(db)!;
  const requests: ModelRequest[] = [];
  const naps: number[] = [];
  const changes: string[] = [];
  let clock = 1_800_000_000_000;
  const { local, ...options } = over;
  const gateIn = (mode: TaskMode): Gate => new Gate({ store, mode: () => mode, allowTool: () => true, around: () => ({ home: dir, dataDir: placeOf(join(dir, "engine"), dir)! }) });
  const gate = gateIn("auto");
  const client: ModelClient = {
    ref: { provider: "fake", model: "m", ...(local ? { local: true } : {}) },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req, signal) {
      requests.push(structuredClone(req));
      const reply = replies.shift();
      if (reply === undefined) throw new Error("the model was called once too often");
      yield* typeof reply === "function" ? reply(req, signal) : reply;
    },
  };
  const all: TaskRunnerOptions = {
    store,
    gate,
    tools: () => [read],
    system: () => "system",
    model: () => client,
    slot: new LocalSlot(),
    onChange: (t) => changes.push(`${t.status}${t.reason ? `:${t.reason}` : ""}`),
    now: () => clock,
    nap: (ms) => {
      naps.push(ms);
      clock += ms;
      return Promise.resolve();
    },
    ...options,
  };
  const runner = new TaskRunner(all);
  closers.push(() => { db.close(); rmSync(dir, { recursive: true, force: true }); }, () => runner.close());
  const start = (brief = "compare"): string => {
    const { id } = store.create({ threadId: "th", title: "T" }, { text: brief }, clock);
    runner.wake(id);
    return id;
  };
  const settled = async (id: string): Promise<Task> => {
    await until(() => store.task(id)?.status !== "working");
    return store.task(id)!;
  };
  const shape = (id: string): string[] => store.steps(id).map((s) => `${s.kind}:${s.status}${s.name ? `:${s.name}` : ""}`);
  const answer = (id: string, n: number, value: "once" | "deny"): void => {
    const hash = store.step(id, n)!.askHash!;
    expect(gate.answer(id, { n, hash, answer: value }, clock)).toEqual({ ok: true });
    runner.wake(id);
  };
  const output = (id: string, n: number): string | undefined => readStepText(store.step(id, n)!.output)?.text;
  return { db, store, runner, options: all, bypass: gateIn("bypass"), answer, output, client, requests, naps, changes, start, settled, shape, clock: () => clock };
}

test("the model asks for a tool, gets its result, and its last answer ends the task", async () => {
  const t = setup([call("read", { path: "a" }), text("the report")]);
  const id = t.start();
  expect(await t.settled(id)).toMatchObject({ status: "done", result: "the report", reason: null, endedAt: t.clock() });
  expect(t.shape(id)).toEqual(["user:done", "model:done", "tool:done:read", "model:done"]);
  expect(t.requests[1]!.messages).toEqual([
    { role: "user", content: "compare" },
    { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read", input: { path: "a" } }] },
    { role: "tool", results: [{ callId: "c1", name: "read", content: "content" }] },
  ]);
  expect(t.requests.map((r) => [r.cacheSystem, r.cacheMessages])).toStrictEqual([[true, true], [true, true]]);
  expect(t.changes).toEqual(["done"]);
});

test.each([
  ["cut off", text("half of the rep", "max_tokens"), "cut off"],
  ["empty", text("   "), "empty"],
  ["a stream that ended without a finish", [{ type: "text", delta: "half" }] as ModelEvent[], "cut off"],
  ["a call written after some words", text('I will read it now.\n```json\n{"name":"read","arguments":{}}\n```\n'), "as text"],
  ["a tagged call", text('Let me look.\n<tool_call>\n{"name":"read"}\n</tool_call>'), "as text"],
  ["a tagged call inside a sentence", text('I will read it. <tool_call>{"name":"read"}</tool_call>'), "as text"],
  ["an answer that is only a tagged call of a tool that is not there", text('<tool_call>\n{"name":"made_up"}\n</tool_call>'), "as text"],
  ["an answer that is only a tagged call with the name first", text("<tool_call>read\n<arg_key>a</arg_key>\n<arg_value>b</arg_value>\n</tool_call>"), "as text"],
  ["a call written as text", text('```json\n{"name":"read","arguments":{}}\n```'), "as text"],
  ["a cut off tool call", [...call("read").slice(0, 1), { type: "done", stopReason: "max_tokens", usage }] as ModelEvent[], "cut off"],
])("an answer that is %s does not end the task; the model hears why and three in a row fail it", async (_name, bad, note) => {
  const ok = setup([bad, text("the report")]);
  expect(await ok.settled(ok.start())).toMatchObject({ status: "done", result: "the report" });
  expect(ok.requests[1]!.messages.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining(note) });

  const stuck = setup([bad, bad, bad]);
  expect(await stuck.settled(stuck.start())).toMatchObject({ status: "failed", reason: "model", result: null });
});

test("the same call five times in a row fails the task; Continue lets the model finish", async () => {
  const same = call("read", { path: "a" });
  const t = setup([same, same, same, same, same, text("the report")]);
  const id = t.start();
  expect(await t.settled(id)).toMatchObject({ status: "failed", reason: "model" });
  expect(t.runner.resume(id)).toBe(true);
  expect(await t.settled(id)).toMatchObject({ status: "done", result: "the report", reason: null });
});

const round = (...paths: string[]): ModelEvent[][] => Array.from({ length: 60 }, (_, i) => call("read", { path: paths[i % paths.length]! }));

test.each([[["a", "b"]], [["a", "b", "c"]], [["a", "b", "b", "c", "a"]]])("going round the calls %j with the same results fails the task", async (paths) => {
  const t = setup(round(...paths));
  const id = t.start();
  expect(await t.settled(id)).toMatchObject({ status: "failed", reason: "model" });
  expect(t.requests).toHaveLength(21);
});

test("after a round that failed, Continue lets the model go on with another call", async () => {
  const t = setup([...round("a", "b").slice(0, 21), call("read", { path: "c" }), text("the report")]);
  const id = t.start();
  expect(await t.settled(id)).toMatchObject({ status: "failed", reason: "model" });
  expect(t.runner.resume(id)).toBe(true);
  expect(await t.settled(id)).toMatchObject({ status: "done", result: "the report" });
});

test("after a round that failed, Continue gives the same calls a full new round", async () => {
  const t = setup([...round("a", "b").slice(0, 21), ...round("a", "b").slice(0, 21), ...round("a", "b").slice(0, 15), text("the report")]);
  const id = t.start();
  for (let i = 0; i < 2; i++) {
    expect(await t.settled(id)).toMatchObject({ status: "failed", reason: "model" });
    expect(t.runner.resume(id)).toBe(true);
  }
  expect(await t.settled(id)).toMatchObject({ status: "done", result: "the report" });
  expect(t.requests).toHaveLength(58);
});

const polling = (length: number): ModelEvent[][] => Array.from({ length }, (_, i) => (i % 2 === 0 ? call("check") : call("run_command", { command: "sleep 5" })));
const pollingTools = (output = "in_progress") => () => [tool("check", says(output)), tool("run_command", says("waited"))];

test("a task that sleeps between the same checks is not a round", async () => {
  const patient = setup([...polling(150), text("the report")], { tools: pollingTools() });
  expect(await patient.settled(patient.start())).toMatchObject({ status: "done", result: "the report" });
});

test("a task that sleeps between the same checks ends after two hundred calls that bring nothing new", async () => {
  const endless = setup(polling(260), { tools: pollingTools() });
  expect(await endless.settled(endless.start())).toMatchObject({ status: "failed", reason: "model" });
  expect(endless.requests).toHaveLength(201);
});

test("a round is found also when the model and its tools are slow", async () => {
  let clock = 1_800_000_000_000;
  const read = tool("read", () => {
    clock += 30_000;
    return Promise.resolve({ text: "same" });
  });
  const slow = round("a", "b").map((events): Reply => async function* () {
    clock += 60_000;
    yield* events;
  });
  const t = setup(slow, { tools: () => [read], now: () => clock });
  expect(await t.settled(t.start())).toMatchObject({ status: "failed", reason: "model" });
  expect(t.requests).toHaveLength(21);
});

test("a call that repeats while its result changes is not a round, also when the change is slow", async () => {
  let checks = 0;
  const check = tool("check", () => Promise.resolve({ text: `${Math.floor(checks++ / 5) * 10}% ready` }));
  const wait = tool("wait", says("waited"));
  const t = setup([...Array.from({ length: 80 }, (_, i) => call(i % 2 === 0 ? "check" : "wait")), text("the report")], { tools: () => [check, wait] });
  expect(await t.settled(t.start())).toMatchObject({ status: "done", result: "the report" });
});

test("a task that reads the same files again between new steps is not a round", async () => {
  const replies = Array.from({ length: 60 }, (_, i) => call("read", { path: i % 6 === 5 ? `new-${i}` : ["a", "b"][i % 2]! }));
  const t = setup([...replies, text("the report")]);
  expect(await t.settled(t.start())).toMatchObject({ status: "done", result: "the report" });
});

test("Stop during a model call, then Continue: one loop, and nothing of the stopped call is written", async () => {
  const called = gate();
  const late = gate();
  const t = setup([
    async function* () {
      called.open();
      await late.opened;
      yield* text("too late");
    },
    text("the report"),
  ]);
  const id = t.start();
  await called.opened;
  expect(t.runner.stop(id)).toBe(true);
  expect(t.store.task(id)?.status).toBe("stopped");
  expect(t.runner.resume(id)).toBe(true);
  expect(t.runner.resume(id)).toBe(false);
  t.runner.wake(id);
  await new Promise((r) => setTimeout(r, 0));
  expect(t.requests).toHaveLength(1);
  late.open();
  expect(await t.settled(id)).toMatchObject({ status: "done", result: "the report" });
  expect(t.shape(id)).toEqual(["user:done", "model:done"]);
  expect(t.requests).toHaveLength(2);
});

test("a task stopped again right after Continue stays stopped", async () => {
  const called = gate();
  const late = gate();
  const t = setup([
    async function* () {
      called.open();
      await late.opened;
      yield* text("too late");
    },
  ]);
  const id = t.start();
  await called.opened;
  t.runner.stop(id);
  t.runner.resume(id);
  t.runner.stop(id);
  late.open();
  await t.runner.close();
  expect(t.store.task(id)).toMatchObject({ status: "stopped", result: null });
  expect(t.shape(id)).toEqual(["user:done"]);
});

test("tools may take time to appear: the task waits for them, and Stop does not", async () => {
  const asked = gate();
  let ready = (): void => {};
  const tools = (_task: Task, signal: AbortSignal): Promise<TaskTool[]> =>
    new Promise((resolve) => {
      ready = () => resolve([tool("read", says("content"))]);
      signal.addEventListener("abort", () => resolve([]), { once: true });
      asked.open();
    });
  const t = setup([text("the report")], { tools });
  const id = t.start();
  await asked.opened;
  expect(t.requests).toHaveLength(0);
  t.runner.stop(id);
  await t.runner.close();
  expect(t.requests).toHaveLength(0);
  const again = setup([text("the report")], { tools: (task, signal) => { const list = tools(task, signal); ready(); return list; } });
  expect(await again.settled(again.start())).toMatchObject({ status: "done" });
  expect(again.requests[0]!.tools?.map((d) => d.name)).toEqual(["read"]);
});

test("an action is given the target it was allowed for", async () => {
  const targets: string[] = [];
  const write = tool("write", (_step, { target }) => {
    targets.push(target);
    return Promise.resolve({ text: "Done." });
  }, { prepare: () => ({ action: { kind: "search" }, target: "/w/report.md" }) });
  const t = setup([call("write"), text("the report")], { tools: () => [write] });
  expect(await t.settled(t.start())).toMatchObject({ status: "done" });
  expect(targets).toEqual(["/w/report.md"]);
});

test("Stop during an action: its late result is not written, and Continue calls the step unknown instead of repeating it", async () => {
  const running = gate();
  let runs = 0;
  const send = tool("send", untilAborted("sent", () => { runs++; running.open(); }), { afterCrash: "leave" });
  const t = setup([call("send"), text("the report")], { tools: () => [send] });
  const id = t.start();
  await running.opened;
  t.runner.stop(id);
  t.runner.resume(id);
  await t.settled(id);
  expect(runs).toBe(1);
  expect(t.store.step(id, 3)).toMatchObject({ status: "unknown", attempts: 1 });
  expect(t.output(id, 3)).toContain("not known");
  expect(t.store.task(id)?.status).toBe("done");
});

test("a read cut off by a stop is not repeated when the rules no longer allow it", async () => {
  const running = gate();
  let runs = 0;
  let choice: "auto" | "ask" = "auto";
  const slow = tool("read", untilAborted("late", () => { runs++; running.open(); }), { prepare: () => ({ action: connector(choice), target: "t" }) });
  const t = setup([call("read"), text("the report")], { tools: () => [slow] });
  const id = t.start();
  await running.opened;
  t.runner.stop(id);
  choice = "ask";
  t.runner.resume(id);
  expect((await t.settled(id)).status).toBe("done");
  expect(t.store.step(id, 3)).toMatchObject({ status: "unknown", ask: null });
  expect(runs).toBe(1);
});

test("closing Engine leaves the task working and starts nothing more", async () => {
  const called = gate();
  const t = setup([
    async function* (_req, signal) {
      called.open();
      await new Promise((r) => signal!.addEventListener("abort", r, { once: true }));
      yield* failure("unavailable");
    },
  ]);
  const id = t.start();
  await called.opened;
  await t.runner.close();
  t.runner.wake(id);
  expect(t.store.task(id)).toMatchObject({ status: "working", retryAt: null });
  expect(t.requests).toHaveLength(1);
});

test("a card stops the task and stays through Stop and Continue; the answer runs the stored call once", async () => {
  let runs = 0;
  const t = setup([call("read"), text("the report")], { tools: () => [asking(() => Promise.resolve({ text: `run ${++runs}` }))] });
  const id = t.start();
  expect((await t.settled(id)).status).toBe("waiting");
  const card = t.store.step(id, 3);
  expect(card).toMatchObject({ status: "waiting", answer: null, attempts: 0 });
  expect(readAsk(card!.ask)?.ask).toMatchObject({ kind: "connector", connector: "Mail" });

  t.runner.stop(id);
  t.runner.resume(id);
  expect((await t.settled(id)).status).toBe("waiting");
  expect(t.store.step(id, 3)).toEqual(card!);
  expect(runs).toBe(0);

  t.answer(id, 3, "once");
  expect((await t.settled(id)).status).toBe("done");
  expect(t.store.step(id, 3)).toMatchObject({ status: "done", attempts: 1 });
  expect(runs).toBe(1);
  expect(t.changes).toEqual(["waiting", "waiting", "done"]);
});

test("Deny and a refusal reach the model as the result, and the tool does not run", async () => {
  let runs = 0;
  const run: TaskTool["run"] = () => Promise.resolve({ text: `${++runs}` });
  const denied = setup([call("read"), text("ok")], { tools: () => [asking(run)] });
  const id = denied.start();
  await denied.settled(id);
  denied.answer(id, 3, "deny");
  await denied.settled(id);
  expect(JSON.stringify(denied.requests[1]!.messages.at(-1))).toContain("did not allow");

  const throws = tool("read", run, { prepare: () => { throw new Error("bad path"); } });
  const refused = setup([call("read"), text("ok")], { tools: () => [throws] });
  const second = refused.start();
  await refused.settled(second);
  expect(refused.store.step(second, 3)).toMatchObject({ status: "done", attempts: 0 });
  expect(refused.output(second, 3)).toBe("This did not work: bad path");
  expect(runs).toBe(0);
});

test("a message that comes during the last model call is answered before the task is done", async () => {
  const called = gate();
  const go = gate();
  const t = setup([
    async function* () {
      called.open();
      await go.opened;
      yield* text("first answer");
    },
    text("second answer"),
  ]);
  const id = t.start();
  await called.opened;
  expect(t.runner.message(id, { text: "add prices" })).toBe(true);
  go.open();
  expect(await t.settled(id)).toMatchObject({ status: "done", result: "second answer" });
  expect(t.requests[1]!.messages).toEqual([
    { role: "user", content: "compare" },
    { role: "assistant", content: "first answer" },
    { role: "user", content: "add prices" },
  ]);
});

test("a message wakes a finished task; a waiting one keeps its card", async () => {
  const t = setup([text("one"), text("two")]);
  const id = t.start();
  await t.settled(id);
  t.runner.message(id, { text: "more" });
  expect(await t.settled(id)).toMatchObject({ status: "done", result: "two" });

  const w = setup([call("read")], { tools: () => [asking()] });
  const waiting = w.start();
  await w.settled(waiting);
  w.runner.message(waiting, { text: "more" });
  expect(w.store.task(waiting)?.status).toBe("waiting");
  expect(w.shape(waiting)).toEqual(["user:done", "model:done", "tool:waiting:read", "user:done"]);
  expect(w.runner.message("no-such-task", { text: "x" })).toBe(false);
});

test("no network and a busy provider pause and retry without end, 5 s, 30 s, 2 min, then every 10 min", async () => {
  const seen: unknown[] = [];
  const t = setup([failure("unavailable"), failure("rate_limit"), failure("unavailable"), failure("unavailable"), failure("unavailable"), text("the report")], {
    onChange: () => {},
  });
  const pause = t.runner.pausedBy.bind(t.runner);
  const query = t.store.task.bind(t.store);
  const id = t.store.create({ threadId: "th", title: "T" }, { text: "b" }, t.clock()).id;
  t.store.task = (taskId) => {
    const task = query(taskId);
    if (task?.retryAt && t.naps.length === 0) seen.push([task.status, task.retryAt - t.clock(), pause(id)]);
    return task;
  };
  t.runner.wake(id);
  expect(await t.settled(id)).toMatchObject({ status: "done", retryAt: null });
  expect(seen[0]).toEqual(["working", 5_000, "offline"]);
  expect(t.naps.reduce((a, b) => a + b, 0)).toBe(5_000 + 30_000 + 120_000 + 600_000 + 600_000);
  expect(pause(id)).toBeNull();
});

test.each([
  ["auth", "key"],
  ["no_credit", "credit"],
  ["bad_request", "model"],
] as const)("the model error %s fails the task with the reason %s, and Continue with another AI goes on", async (kind, reason) => {
  const t = setup([failure(kind), text("the report")]);
  const id = t.start();
  expect(await t.settled(id)).toMatchObject({ status: "failed", reason });
  expect(t.runner.resume(id, "v:other")).toBe(true);
  expect(await t.settled(id)).toMatchObject({ status: "done", modelRef: "v:other", reason: null });
});

test("a service whose key is not there is not connected, which is not a refused key", async () => {
  const asked: string[] = [];
  const t = setup([failure("auth")], { keyMissing: (ref) => asked.push(ref) > 0 });
  expect(await t.settled(t.start())).toMatchObject({ status: "failed", reason: "connection", modelRef: "fake:m" });
  expect(asked).toStrictEqual(["fake:m"]);
});

test("a model that tasks must not use gets no request and fails the task as model", async () => {
  const t = setup([text("the report")], {
    model: (task) => new ModelLedger(t.db).record({ ...t.client, taskRefusal: "tasks can't use this model" }, { activity: "task", taskId: task.id }),
  });
  expect(await t.settled(t.start())).toMatchObject({ status: "failed", reason: "model" });
  expect(t.requests).toStrictEqual([]);
});

test("a removed connection fails the task as connection", async () => {
  const t = setup([], { model: () => undefined });
  expect(await t.settled(t.start())).toMatchObject({ status: "failed", reason: "connection" });
});

test("a request that is too long is sent again at half its size; when the brief no longer fits the task fails as context", async () => {
  const big = tool("read", says("x".repeat(5_000)));
  const t = setup([call("read", { n: 1 }), call("read", { n: 2 }), call("read", { n: 3 }), call("read", { n: 4 }), failure("too_long"), text("the report")], { tools: () => [big] });
  expect(await t.settled(t.start())).toMatchObject({ status: "done", contextChars: expect.any(Number) });
  const sizes = t.requests.slice(-2).map((r) => JSON.stringify(r.messages).length);
  expect(sizes[0]).toBeGreaterThan(20_000);
  expect(sizes[1]).toBeLessThan(11_000);
  const close = setup([call("read"), ...Array.from({ length: 2 }, () => failure("too_long")), text("the report")], { tools: () => [tool("read", says("x".repeat(6_000)))] });
  expect(await close.settled(close.start("b".repeat(35_000)))).toMatchObject({ status: "failed", reason: "context", contextChars: 25_000 });
  const once = setup([call("read"), failure("too_long"), text("the report")], { tools: () => [tool("read", says("x".repeat(20_000)))] });
  expect(await once.settled(once.start("b".repeat(35_000)))).toMatchObject({ status: "done", contextChars: 50_000 });
  const never = setup(Array.from({ length: 20 }, () => failure("too_long")));
  expect(await never.settled(never.start("b".repeat(30_000)))).toMatchObject({ status: "failed", reason: "context" });
});

test("a budget learned from a remote model does not grow the one of a local model", async () => {
  const big = tool("read", says("x".repeat(40_000)));
  const t = setup([call("read"), text("the report")], { tools: () => [big], local: true });
  const { id } = t.store.create({ threadId: "th", title: "T" }, { text: "b" }, t.clock());
  t.db.query("UPDATE tasks SET context_chars = 200000 WHERE id = ?").run(id);
  t.runner.wake(id);
  await t.settled(id);
  expect(JSON.stringify(t.requests[1]!.messages).length).toBeLessThan(4_000);
});

test("Continue with another AI forgets the budget learned from the first", async () => {
  const t = setup([failure("auth"), text("ok")]);
  const id = t.start();
  await t.settled(id);
  t.db.query("UPDATE tasks SET context_chars = 5000 WHERE id = ?").run(id);
  t.runner.resume(id, "v:other");
  expect(await t.settled(id)).toMatchObject({ status: "done", contextChars: null });
});

const byModel = (replies: Reply[], over: Parameters<typeof setup>[1] = {}) => {
  const asked: (string | null)[] = [];
  const t = setup(replies, { ...over, model: (task) => ({ ...t.client, stream: (req, signal) => { asked.push(task.modelRef); return t.client.stream(req, signal); } }) });
  return { ...t, asked };
};

test("another AI chosen during a model call takes over at once; the first one's answer is dropped", async () => {
  const called = gate();
  const late = gate();
  const t = byModel([
    async function* () {
      called.open();
      await late.opened;
      yield* text("too late");
    },
    text("the report"),
  ]);
  const id = t.start();
  await called.opened;
  expect(t.runner.useModel(id, "v:other")).toBe(true);
  expect(t.store.task(id)).toMatchObject({ status: "working", modelRef: "v:other" });
  late.open();
  expect(await t.settled(id)).toMatchObject({ status: "done", result: "the report" });
  expect(t.asked).toStrictEqual(["fake:m", "v:other"]);
});

test("another AI chosen during an action lets the action finish and reads its result", async () => {
  const running = gate();
  const finish = gate();
  const send = tool("send", async () => { running.open(); await finish.opened; return { text: "sent" }; }, { afterCrash: "leave" });
  const t = byModel([call("send"), text("the report")], { tools: () => [send] });
  const id = t.start();
  await running.opened;
  t.runner.useModel(id, "v:other");
  finish.open();
  expect(await t.settled(id)).toMatchObject({ status: "done", result: "the report" });
  expect(t.output(id, 3)).toBe("sent");
  expect(t.asked).toStrictEqual(["fake:m", "v:other"]);
});

test("another AI chosen for a done task or one that asks starts nothing by itself; the next work is its", async () => {
  const t = byModel([text("the report"), text("more"), call("read"), text("read it")], { tools: () => [asking()] });
  const done = t.start();
  await t.settled(done);
  expect(t.runner.useModel(done, "v:other")).toBe(true);
  expect(t.store.task(done)).toMatchObject({ status: "done", modelRef: "v:other" });
  t.runner.message(done, { text: "more" });
  await t.settled(done);

  const waits = t.start();
  await t.settled(waits);
  t.runner.useModel(waits, "v:other");
  expect(t.store.task(waits)?.status).toBe("waiting");
  t.answer(waits, 3, "once");
  await t.settled(waits);
  expect(t.asked).toStrictEqual(["fake:m", "v:other", "fake:m", "v:other"]);
});

test("a local model that read far less than was sent fails the task as context; unknown usage does not", async () => {
  const cut = setup([text("nonsense")], { local: true });
  expect(await cut.settled(cut.start("b".repeat(5_000)))).toMatchObject({ status: "failed", reason: "context", result: null });
  const unknown = setup([[{ type: "text", delta: "the report" }, { type: "done", stopReason: "end", usage: { ...usage, inputTokens: 0 } }]], { local: true });
  expect(await unknown.settled(unknown.start("b".repeat(5_000)))).toMatchObject({ status: "done" });
});

test("a local model gets one background call at a time, and none while the conversation has a turn", async () => {
  const slot = new LocalSlot();
  const endTurn = slot.conversationTurn();
  const go = gate();
  let now = 0;
  let most = 0;
  let calls = 0;
  const reply: Reply = async function* () {
    calls++;
    most = Math.max(most, ++now);
    await go.opened;
    now--;
    yield* text("ok");
  };
  const t = setup([reply, reply, reply], { local: true, slot });
  const ids = [t.start(), t.start(), t.start()];
  await new Promise((r) => setTimeout(r, 0));
  expect(calls).toBe(0);
  t.runner.stop(ids[0]!);
  endTurn();
  await until(() => calls === 1);
  go.open();
  await Promise.all(ids.slice(1).map((id) => t.settled(id)));
  expect({ most, calls }).toEqual({ most: 1, calls: 2 });
  expect(t.store.task(ids[0]!)?.status).toBe("stopped");
});

test("a report that only speaks about tool calls is a report", async () => {
  const report = 'Models write <tool_call>{"name":"get_weather"}</tool_call> tags, or JSON:\n```json\n{"name":"weather"}\n```';
  const t = setup([text(report)]);
  expect(await t.settled(t.start())).toMatchObject({ status: "done", result: report });
});

test("a task stopped just as it gets the local slot gives it back", async () => {
  for (let ticks = 0; ticks < 12; ticks++) {
    const t = setup([text("one"), text("two")], { local: true });
    const first = t.start();
    for (let i = 0; i < ticks; i++) await Promise.resolve();
    t.runner.stop(first);
    const second = t.start();
    expect((await t.settled(second)).status).toBe("done");
  }
});

test("words of the person that wait for a card are not sent, also after Stop and Continue or a new message", async () => {
  const t = setup([text("ok")]);
  const { id } = t.store.create({ threadId: "th", title: "T" }, { text: "brief" }, t.clock());
  t.db.query("UPDATE task_steps SET status = 'waiting' WHERE task_id = ?").run(id);
  t.db.query("UPDATE tasks SET status = 'waiting' WHERE id = ?").run(id);
  t.runner.stop(id);
  t.runner.resume(id);
  expect((await t.settled(id)).status).toBe("waiting");
  t.runner.stop(id);
  t.runner.message(id, { text: "go on" });
  expect((await t.settled(id)).status).toBe("waiting");
  expect(t.requests).toEqual([]);
});

test("a denied message neither replaces the final answer nor hides what the person asked before it", async () => {
  const called = gate();
  const go = gate();
  const asked = gate();
  const goOn = gate();
  const held = (started: { open(): void }, until: Promise<void>, answer: string): Reply =>
    async function* () {
      started.open();
      await until;
      yield* text(answer);
    };
  const t = setup([held(called, go.opened, "one"), held(asked, goOn.opened, "two"), text("three")]);
  const deny = (id: string): void => {
    const n = t.store.addStep(id, { kind: "user", status: "queued", said: { text: "from a page" } }, t.clock())!;
    const start = { kind: "start", starts: "message", text: "from a page", folder: null, outsideText: true } as const;
    expect(t.bypass.start(id, n, () => ({ action: start, target: "" }), t.clock())).toEqual({ do: "waiting" });
    t.answer(id, n, "deny");
  };
  const id = t.start();
  await called.opened;
  deny(id);
  go.open();
  expect(await t.settled(id)).toMatchObject({ status: "done", result: "one" });
  expect(t.requests).toHaveLength(1);

  t.runner.message(id, { text: "more" });
  await asked.opened;
  deny(id);
  expect(t.store.task(id)?.status).toBe("working");
  goOn.open();
  expect(await t.settled(id)).toMatchObject({ status: "done", result: "two" });
  expect(t.requests[1]!.messages.at(-1)).toEqual({ role: "user", content: "more" });
});

test("a message does not start a task whose start the person denied", () => {
  const t = setup([]);
  const { id } = t.store.create({ threadId: "th", title: "T" }, { text: "b" }, t.clock());
  t.db.query("UPDATE task_steps SET answer = 'deny' WHERE n = 1").run();
  t.runner.stop(id);
  expect(t.runner.message(id, { text: "do it" })).toBe(false);
  expect(t.store.task(id)!.status).toBe("stopped");
});

test("a new message to a stopped task cancels an action that was allowed but had not begun", async () => {
  const connecting = gate();
  let sent = 0;
  let slow = false;
  const send = asking(() => Promise.resolve({ text: `${++sent}` }));
  const tools = (_task: Task, signal: AbortSignal): readonly TaskTool[] | Promise<readonly TaskTool[]> => {
    if (!slow) return [send];
    slow = false;
    connecting.open();
    return new Promise((resolve) => signal.addEventListener("abort", () => resolve([]), { once: true }));
  };
  const t = setup([call("read"), text("ok")], { tools });
  const id = t.start();
  expect((await t.settled(id)).status).toBe("waiting");
  slow = true;
  t.answer(id, 3, "once");
  await connecting.opened;
  t.runner.stop(id);
  t.runner.message(id, { text: "do not send it" });
  expect((await t.settled(id)).status).toBe("done");
  expect(sent).toBe(0);
  expect(t.output(id, 3)).toStartWith("Not run");
});

test("a new message to a stopped task cancels the actions that had not begun; Continue alone runs them", async () => {
  for (const said of ["do not send the second", undefined]) {
    const running = gate();
    let sent = 0;
    const slow = tool("slow", untilAborted("late", running.open));
    const send = tool("send", () => Promise.resolve({ text: `${++sent}` }), { afterCrash: "leave" });
    const both = [...call("send", {}, "c0").slice(0, 1), ...call("slow", {}, "c1").slice(0, 1), ...call("send", { n: 2 }, "c2")];
    const quick = { ...slow, afterCrash: "leave" as const };
    const t = setup([both, text("ok")], { tools: () => [quick, send] });
    const id = t.start();
    await running.opened;
    t.runner.stop(id);
    if (said === undefined) t.runner.resume(id);
    else t.runner.message(id, { text: said });
    expect((await t.settled(id)).status).toBe("done");
    expect(sent).toBe(said === undefined ? 2 : 1);
    expect(t.output(id, 5)).toStartWith(said === undefined ? "2" : "Not run");
  }
});

test("a task whose start the person did not allow cannot be continued", async () => {
  const t = setup([]);
  const { id } = t.store.create({ threadId: "th", title: "T" }, { text: "brief" }, t.clock());
  t.db.query("UPDATE task_steps SET answer = 'deny'").run();
  t.db.query("UPDATE tasks SET status = 'stopped'").run();
  expect(t.runner.resume(id)).toBe(false);
  expect(t.store.task(id)?.status).toBe("stopped");
});

test("the addresses a tool found are kept beside its text", async () => {
  const search = tool("read", () => Promise.resolve({ text: "x".repeat(60_000), urls: ["https://a.example/"] }));
  const t = setup([call("read"), text("ok")], { tools: () => [search] });
  const id = t.start();
  await t.settled(id);
  const kept = readStepText(t.store.step(id, 3)!.output)!;
  expect(kept.urls).toEqual(["https://a.example/"]);
  expect(kept.text).toEndWith("[the last 10000 characters were not kept]");
});

test.each([
  ["once", { status: "done", result: "did both" }, [{ role: "user", content: "brief" }, { role: "user", content: "from a page" }]],
  ["deny", { status: "done", result: "did the first" }, [{ role: "user", content: "brief" }]],
] as const)("in Bypass words after outside text wait for a card, also while a step runs; answered %s", async (answer, end, read) => {
  let mode: TaskMode = "bypass";
  const dir = mkdtempSync(join(tmpdir(), "runner-card-"));
  const db = openDb(join(dir, "memory.sqlite"));
  closers.push(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const store = TaskStore.open(db)!;
  const cards = new Gate({ store, mode: () => mode, allowTool: () => true, around: () => ({ home: dir, dataDir: placeOf(join(dir, "engine"), dir)! }) });
  const running = gate();
  const finish = gate();
  const slow = tool("read", async () => {
    running.open();
    await finish.opened;
    return { text: "content" };
  });
  const t = setup([call("read"), text(end.result)], { store, gate: cards, tools: () => [slow] });
  const { id } = store.create({ threadId: "th", title: "T" }, { text: "brief" }, 1);
  t.runner.wake(id);
  await running.opened;
  expect(t.runner.message(id, { text: "from a page" }, true)).toBe(true);
  expect(store.task(id)!.status).toBe("working");
  finish.open();
  await until(() => store.task(id)!.status === "waiting");
  expect(readStepText(store.step(id, 3)!.output)).toEqual({ text: "content" });
  expect(t.requests).toHaveLength(1);
  expect(readAsk(store.step(id, 4)!.ask)!.ask).toEqual({ kind: "start", starts: "message", text: "from a page", folder: null });
  mode = "auto";
  expect(cards.answer(id, { n: 4, hash: store.step(id, 4)!.askHash!, answer }, 2)).toEqual({ ok: true });
  t.runner.wake(id);
  await until(() => store.task(id)!.status === "done");
  expect(store.task(id)).toMatchObject(end);
  expect(t.requests[1]!.messages.filter((m) => m.role === "user")).toEqual([...read]);
});

test("words that come with a card while the task waits for the local slot are not sent", async () => {
  const slot = new LocalSlot();
  const endTurn = slot.conversationTurn();
  const t = setup([], { local: true, slot });
  const id = t.start();
  await new Promise((r) => setTimeout(r, 0));
  t.store.addStep(id, { kind: "user", status: "waiting", said: { text: "from a page" } }, t.clock());
  endTurn();
  expect((await t.settled(id)).status).toBe("waiting");
  expect(t.requests).toEqual([]);
});

test("closing Engine again and again during one step is not a crash", async () => {
  let runs = 0;
  const slow = tool("read", untilAborted("late", () => runs++));
  const t = setup([call("read")], { tools: () => [slow] });
  const id = t.start();
  await until(() => runs === 1);
  await t.runner.close();
  for (let i = 2; i < 7; i++) {
    const next = new TaskRunner({ ...t.options, store: t.store });
    next.recover();
    await until(() => runs === i);
    await next.close();
  }
  expect(t.store.step(id, 3)).toMatchObject({ status: "started", attempts: 1 });
  expect(t.store.task(id)?.status).toBe("working");
});

test("an answer that comes while the loop is ending is not lost", async () => {
  const made: { answer?: (id: string) => void } = {};
  const t = setup([call("read"), text("ok")], {
    tools: () => [asking()],
    onChange: (task) => {
      if (task.status === "waiting") made.answer!(task.id);
    },
  });
  made.answer = (id) => t.answer(id, 3, "once");
  t.start();
  await until(() => t.store.tasks(["done"], 5).length === 1);
});

test("a tool that throws or does not exist gives the model an answer, not a broken task", async () => {
  const broken = tool("read", () => Promise.reject(new Error("no such file")));
  const t = setup([call("read"), call("made_up"), text("the report")], { tools: () => [broken] });
  const id = t.start();
  expect((await t.settled(id)).status).toBe("done");
  expect([3, 5].map((n) => t.output(id, n))).toEqual(["This did not work: no such file", expect.stringContaining("There is no tool named made_up now.")]);
});

test("a step whose tool is away waits with the person's answer kept, and runs when the tool is back", async () => {
  let back = 3;
  const done = asking(says("sent"));
  const t = setup([call("read"), text("the report")], { tools: () => (t.naps.length < back ? [] : [done]), toolAway: () => "Mail" });
  back = 0;
  const id = t.start();
  expect((await t.settled(id)).status).toBe("waiting");
  back = 3;
  t.answer(id, 3, "once");
  expect((await t.settled(id)).status).toBe("done");
  expect(t.output(id, 3)).toBe("sent");
  expect(t.naps.slice(0, 2)).toStrictEqual([5_000, 30_000]);
});

test("a tool that stays away is given up, and the model hears it", async () => {
  const t = setup([call("read"), text("the report")], { tools: () => [], toolAway: () => "Mail" });
  const id = t.start();
  expect((await t.settled(id)).status).toBe("done");
  expect(t.output(id, 3)).toStartWith("There is no tool named read now.");
  expect(t.naps.reduce((a, b) => a + b, 0)).toBe(5_000 + 30_000 + 120_000 + 600_000 + 600_000);
});

test("after giving up on a tool its next queued call does not wait again, and a running tool shows no pause", async () => {
  const both: ModelEvent[] = [...call("gone").slice(0, 1), ...call("gone")];
  const t = setup([both, text("the report")], { tools: () => [], toolAway: () => "Mail" });
  const id = t.start();
  await t.settled(id);
  expect(t.naps.reduce((a, b) => a + b, 0)).toBe(1_355_000);

  const seen: unknown[] = [];
  const back = tool("read", () => {
    seen.push(late.store.task(lateId)!.retryAt, late.runner.pausedBy(lateId), late.runner.resume(lateId));
    return Promise.resolve({ text: "ok" });
  });
  const late = setup([call("read"), text("the report")], { tools: () => (late.naps.length === 0 ? [] : [back]), toolAway: () => "Mail" });
  const lateId = late.start();
  expect((await late.settled(lateId)).status).toBe("done");
  expect(seen).toStrictEqual([null, null, false]);
});

test("a model not yet asked about tools is asked: no answer pauses the task, only a no fails it", async () => {
  const answers = ["unknown", "unknown", "yes"] as const;
  let asked = 0;
  const seen: unknown[] = [];
  const t = setup([text("the report")]);
  const run = (toolSupport: NonNullable<TaskRunnerOptions["toolSupport"]>, can: () => boolean): ReturnType<typeof setup> =>
    setup([text("the report")], { toolSupport, serverLabel: () => "Near AI", model: () => ({ ...t.client, ref: { ...t.client.ref, endpoint: "near" }, capabilities: { ...t.client.capabilities, tools: can() } }) });
  const late = run((task) => {
    seen.push([late.runner.pausedBy(task.id), late.runner.awayFrom(task.id)]);
    return Promise.resolve(answers[asked++]!);
  }, () => asked === answers.length);
  expect((await late.settled(late.start())).status).toBe("done");
  expect(late.naps).toStrictEqual([5_000, 30_000]);
  expect(seen).toStrictEqual([[null, undefined], ["away", "Near AI"], ["away", "Near AI"]]);
  const never = run(() => Promise.resolve("no"), () => false);
  expect(await never.settled(never.start())).toMatchObject({ status: "failed", reason: "model" });
});

test("a local model that does not answer is away, by the name of its connection; a remote one means no internet", async () => {
  for (const [ref, shown] of [
    [{ provider: "fake", model: "m", local: true, endpoint: "near" }, ["away", "Near AI"]],
    [{ provider: "fake", model: "m" }, ["offline", undefined]],
  ] as const) {
    const seen: unknown[] = [];
    const t = setup([failure("unavailable"), text("the report")], {
      model: () => ({ ...t.client, ref }),
      serverLabel: (endpoint) => (endpoint === "near" ? "Near AI" : undefined),
      nap: () => {
        seen.push(t.runner.pausedBy(id), t.runner.awayFrom(id));
        t.db.query("UPDATE tasks SET retry_at = NULL").run();
        return Promise.resolve();
      },
    });
    const id = t.start();
    expect((await t.settled(id)).status).toBe("done");
    expect(seen).toStrictEqual([...shown]);
    expect(t.runner.awayFrom(id)).toBeUndefined();
  }
});

test("a message that comes while the tools are loading is counted when they are chosen", async () => {
  const seen: number[] = [];
  const t = setup([text("the report")], {
    tools: (task) => {
      seen.push(t.store.steps(task.id).length);
      if (seen.length === 1) t.runner.message(task.id, { text: "use mail" });
      return [];
    },
  });
  expect((await t.settled(t.start())).status).toBe("done");
  expect(seen).toStrictEqual([1, 2]);
  expect(t.requests).toHaveLength(1);
});

test("a step cut off by a restart does not wait for its tool that is away", async () => {
  let running = false;
  const cut = tool("read", untilAborted("late", () => { running = true; }));
  const t = setup([call("read"), text("the report")], { tools: () => [cut] });
  const id = t.start();
  await until(() => running);
  await t.runner.close();
  const next = new TaskRunner({ ...t.options, tools: () => [], toolAway: () => "Mail" });
  closers.push(() => next.close());
  next.recover();
  expect((await t.settled(id)).status).toBe("done");
  expect([t.store.step(id, 3)!.status, t.naps]).toStrictEqual(["unknown", []]);
});

test("a tool given up is waited for again after a new answer of the model, and after the person continues the task", async () => {
  const waited = 1_355_000;
  const total = (naps: number[]): number => naps.reduce((a, b) => a + b, 0);
  const again = setup([call("gone"), call("gone"), text("the report")], { tools: () => [], toolAway: () => "Mail" });
  await again.settled(again.start());
  expect(total(again.naps)).toBe(2 * waited);

  let stopped = false;
  const both: ModelEvent[] = [...call("gone").slice(0, 1), ...call("gone")];
  const t = setup([both, text("the report")], {
    tools: (task) => {
      if (!stopped && t.store.step(task.id, 3)?.status === "done") stopped = t.runner.stop(task.id);
      return [];
    },
    toolAway: () => "Mail",
  });
  const id = t.start();
  expect((await t.settled(id)).status).toBe("stopped");
  expect(t.runner.resume(id)).toBe(true);
  expect((await t.settled(id)).status).toBe("done");
  expect(total(t.naps)).toBe(2 * waited);
});

test("a request that failed and a clock that jumped by hours: the task goes on from the same place", async () => {
  const NIGHT_MS = 8 * 3_600_000;
  let clock = 1_800_000_000_000;
  let naps = 0;
  let reads = 0;
  const t = setup([call("read"), failure("unavailable"), text("the report")], {
    now: () => clock,
    nap: () => { naps += 1; clock += NIGHT_MS; return Promise.resolve(); },
    tools: () => [tool("read", () => { reads += 1; return Promise.resolve({ text: "x" }); })],
  });
  const id = t.start();
  expect(await t.settled(id)).toMatchObject({ status: "done", result: "the report" });
  expect([reads, naps]).toStrictEqual([1, 1]);
  expect(t.requests[2]!.messages).toStrictEqual(t.requests[1]!.messages);
});

test("a task that breaks while nothing can be saved is saved as failed once saving works, and Continue finishes it", async () => {
  const said = spyOn(console, "error").mockImplementation(() => {});
  try {
    const naps: number[] = [];
    const t = setup(
      [
        async function* () {
          t.db.exec("PRAGMA query_only = ON");
          yield* text("lost");
        },
        text("the report"),
      ],
      {
        nap: (ms) => {
          naps.push(ms);
          if (naps.length === 3) t.db.exec("PRAGMA query_only = OFF");
          return Promise.resolve();
        },
      },
    );
    const id = t.start();
    expect(await t.settled(id)).toMatchObject({ status: "failed", reason: "crashing" });
    await until(() => t.changes.length > 0);
    expect([naps, t.changes, t.requests.length]).toEqual([[5_000, 30_000, 30_000], ["failed:crashing"], 1]);
    expect(t.runner.resume(id)).toBe(true);
    expect(await t.settled(id)).toMatchObject({ status: "done", result: "the report" });
  } finally {
    said.mockRestore();
  }
});

test("a listener that throws at the news of a failure hears it once more and no further", async () => {
  const said = spyOn(console, "error").mockImplementation(() => {});
  try {
    let heard = 0;
    const t = setup([failure("auth")], { onChange: () => { heard++; throw new Error("x"); } });
    const id = t.start();
    expect(await t.settled(id)).toMatchObject({ status: "failed", reason: "key" });
    await t.runner.close();
    expect([heard, t.naps]).toEqual([2, []]);
  } finally {
    said.mockRestore();
  }
});

test("a message to a paused task makes it try at once, and the waits begin again from the shortest", async () => {
  const waits: number[] = [];
  const held = (ms: number, signal: AbortSignal): Promise<void> => {
    waits.push(ms);
    return new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
  };
  const t = setup([failure("unavailable"), failure("unavailable"), text("the report")], { nap: held });
  const id = t.start();
  await until(() => waits.length === 1);
  expect(t.runner.message(id, { text: "I am online again" })).toBe(true);
  expect([t.store.task(id)!.retryAt, t.runner.pausedBy(id)]).toEqual([null, null]);
  await until(() => waits.length === 2);
  expect(t.requests[1]!.messages.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("I am online again") });
  t.runner.message(id, { text: "go on" });
  expect(await t.settled(id)).toMatchObject({ status: "done", result: "the report" });
  expect(waits).toEqual([5_000, 5_000]);
});

test("a task over the month's limit waits without asking the model, says why, and goes on once the limit lets it", async () => {
  let over = true;
  const naps: (() => void)[] = [];
  const t = setup([call("read"), text("the report")], {
    overLimit: () => over,
    nap: (_ms, signal) => new Promise((resolve) => { naps.push(resolve); signal.addEventListener("abort", () => resolve(), { once: true }); }),
  });
  const id = t.start();
  await until(() => naps.length === 1);
  naps[0]!();
  await until(() => naps.length === 2);
  expect([t.requests.length, t.runner.pausedBy(id), t.store.task(id)?.status, t.store.task(id)?.retryAt]).toStrictEqual([0, "limit", "working", null]);
  expect(t.store.task(id)!.modelRef).toBeNull();
  over = false;
  t.runner.limitChanged();
  expect(await t.settled(id)).toMatchObject({ status: "done", result: "the report" });
  expect([t.runner.pausedBy(id), t.requests.length, naps.length]).toStrictEqual([null, 2, 2]);
});

describe("while the system holds back a folder", () => {
  const held = (over: Partial<TaskTool>): TaskTool => ({ ...tool("open", says("content")), opensFolder: () => "Documents", ...over });
  const never = (): Promise<never> => new Promise(() => undefined);

  test.each([
    ["is looked at", held({ prepare: never })],
    ["is worked in", held({ run: never })],
  ])("when it %s, the task says so, other tasks go on and Stop works", async (_when, stuck) => {
    const t = setup([call("open"), call("read"), text("done")], { tools: () => [stuck, read], folderWaitMs: 1 });
    const waiting = t.start();
    await until(() => t.runner.pausedBy(waiting) === "files");
    expect([t.runner.awayFrom(waiting), t.store.task(waiting)!.status]).toStrictEqual(["Documents", "working"]);
    const other = t.start();
    expect((await t.settled(other)).status).toBe("done");
    expect(t.runner.stop(waiting)).toBe(true);
    await until(() => t.runner.pausedBy(waiting) === null);
    await t.runner.close();
  });

  test("it goes on by itself once the folder opens", async () => {
    const opened = gate();
    const slow = held({ prepare: async () => { await opened.opened; return { action: { kind: "search" }, target: "" }; } });
    const t = setup([call("open"), text("done")], { tools: () => [slow], folderWaitMs: 1 });
    const id = t.start();
    await until(() => t.runner.pausedBy(id) === "files");
    opened.open();
    expect((await t.settled(id)).status).toBe("done");
    expect([t.runner.pausedBy(id), t.runner.awayFrom(id)]).toStrictEqual([null, undefined]);
  });
});

test("a new strength reaches the next step: the one in progress goes on, and the task's own level wins over the one in Settings", async () => {
  const asked = gate();
  const held = gate();
  const levels: unknown[] = [];
  let isCancelled = false;
  const t = setup(
    [
      async function* (req, signal) {
        levels.push(req.thinking);
        asked.open();
        await held.opened;
        isCancelled = signal?.aborted === true;
        yield* call("read");
      },
      async function* (req) {
        levels.push(req.thinking);
        yield* text("the report");
      },
    ],
    { thinking: () => "balanced" },
  );
  const id = t.start();
  await asked.opened;
  expect(t.runner.think(id, "careful")).toBe(true);
  held.open();
  expect((await t.settled(id)).status).toBe("done");
  expect([levels, isCancelled]).toStrictEqual([["balanced", "careful"], false]);
});

describe("the model's thoughts between the steps of a task", () => {
  const SECRET = "zq-thought";
  const thinks = (id: string): ModelEvent[] => [{ type: "thought", thought: { text: `${SECRET}-${id}`, afterChars: 0, afterCalls: 0 } }, ...call("read", {}, id)];
  const sentWith = (requests: ModelRequest[]): string[][] => requests.map((r) => r.messages.flatMap((m) => (m.role === "assistant" ? (m.thoughts ?? []).map((t) => t.text) : [])));

  test("go back with every next step, are never saved, and are forgotten when the task ends", async () => {
    const t = setup([thinks("c1"), thinks("c2"), text("report"), call("read", {}, "c3"), text("more")], { thinking: () => "careful" });
    const id = t.start();
    await t.settled(id);
    expect(sentWith(t.requests)).toEqual([[], [`${SECRET}-c1`], [`${SECRET}-c1`, `${SECRET}-c2`]]);
    expect(JSON.stringify(t.db.query("SELECT * FROM task_steps").all())).not.toContain(SECRET);
    t.runner.message(id, { text: "and now?" });
    await until(() => t.requests.length === 5 && t.store.task(id)?.status === "done");
    expect(sentWith(t.requests).slice(3)).toEqual([[], []]);
  });

  test("outlive a question to the person, but not a stop", async () => {
    const t = setup([thinks("c1"), thinks("c2"), text("report")], { tools: () => [asking()], thinking: () => "careful" });
    const id = t.start();
    await until(() => t.store.task(id)?.status === "waiting");
    t.answer(id, 3, "once");
    await until(() => t.requests.length === 2 && t.store.task(id)?.status === "waiting");
    expect(sentWith(t.requests)[1]).toEqual([`${SECRET}-c1`]);
    t.runner.stop(id);
    t.runner.resume(id);
    expect((await t.settled(id)).status).toBe("waiting");
    t.answer(id, 5, "once");
    await until(() => t.store.task(id)?.status === "done");
    expect(sentWith(t.requests)[2]).toEqual([]);
  });

  test("stay with their step when a message arrives while the model answers, and are left out once the task is set to Quick", async () => {
    const levels = ["careful", "careful", "quick"] as const;
    const t = setup(
      [
        async function* () {
          t.runner.message(id, { text: "and hurry" });
          yield* thinks("c1");
        },
        call("read", {}, "c2"),
        text("report"),
      ],
      { thinking: () => levels[t.requests.length] },
    );
    const id = t.start();
    await t.settled(id);
    expect(sentWith(t.requests)).toEqual([[], [`${SECRET}-c1`], []]);
  });
});

import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskRefusal, TaskReply, TasksReply, type TaskAnswer, type TaskRow } from "@agentic/contracts";
import { openDb } from "@agentic/kernel";
import { ModelLedger, observeModelClient, withCostRecording, type ModelClient } from "../models/index.js";
import { answerRoute } from "./answer-route.js";
import { Gate } from "./gate.js";
import { LocalSlot, TaskRunner, TaskStore, type TaskTool } from "./index.js";
import { placeOf } from "./places.js";
import { answerPlan } from "./plan-consent.js";
import { listRoute, taskRow } from "./view-routes.js";

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "plan-"));
  const db = openDb(join(dir, "memory.sqlite"));
  const store = TaskStore.open(db)!;
  const t = {
    signInId: "sign-in-1" as string | undefined,
    consent: undefined as string | undefined,
    saves: true,
    withPlan: true,
    sent: 0,
    toolRuns: 0,
    told: [] as string[],
    onTools: () => {},
  };
  const ledger = new ModelLedger(db);
  const model = (task?: { modelRef: string | null }): ModelClient => {
    const base: ModelClient = {
      ref: { provider: "fake", model: "m" },
      capabilities: { tools: true, streaming: true, promptCaching: false },
      ...(t.withPlan && task?.modelRef !== "v:free" ? { taskPlan: { name: "Some AI", signInId: () => t.signInId } } : {}),
      async *stream() {
        t.sent += 1;
        yield { type: "text", delta: "ready" };
        yield { type: "done", stopReason: "end", usage };
      },
    };
    return ledger.record(observeModelClient(withCostRecording(base, "brain", () => {}), {}), { activity: "task" });
  };
  const search: TaskTool = {
    def: { name: "web_search", description: "s", inputSchema: { type: "object" } },
    prepare: () => ({ action: { kind: "search" }, target: "" }),
    afterCrash: "repeat",
    run: () => Promise.resolve({ text: `run ${++t.toolRuns}` }),
  };
  const gate = new Gate({ store, mode: () => "auto", allowTool: () => true, around: () => ({ home: dir, dataDir: placeOf(join(dir, "engine"), dir)! }) });
  const runner = new TaskRunner({
    store,
    gate,
    slot: new LocalSlot(),
    tools: () => { t.onTools(); return Promise.resolve([search]); },
    system: () => "system",
    model,
    planConsent: () => t.consent,
    onChange: (task) => t.told.push(task.status),
  });
  closers.push(() => { db.close(); rmSync(dir, { recursive: true, force: true }); }, () => runner.close());
  const view = { store, mode: () => "auto" as const, pausedBy: () => null, cost: () => ({ usd: null, unknownCalls: 0 }), model };
  const route = answerRoute({
    gate,
    row: (id) => taskRow(view, store.task(id)!),
    onAnswered: (id) => runner.wake(id),
    plan: {
      answer: (id, request) => answerPlan({ store, model, save: (signInId) => { if (t.saves) t.consent = signInId; return t.saves; } }, id, request),
      changed: () => runner.planChanged(),
    },
  });
  const ctx = (id: string) => ({ params: { id }, url: new URL("http://127.0.0.1/") });
  const rows = async (): Promise<TaskRow[]> => TasksReply.parse(await (await listRoute(view)(new Request("http://127.0.0.1/"), ctx(""))).json()).tasks;
  const row = async (id: string): Promise<TaskRow> => (await rows()).find((r) => r.id === id)!;
  const answer = async (id: string, value: TaskAnswer, hash?: string): Promise<Response> => {
    const body = JSON.stringify({ n: 1, hash: hash ?? (await row(id)).card!.hash, answer: value });
    return route(new Request("http://127.0.0.1/", { method: "POST", body }), ctx(id));
  };
  const create = (): string => store.create({ threadId: "th", title: "T" }, { text: "compare" }, 1).id;
  const becomes = async (id: string, status: TaskRow["status"]): Promise<void> => {
    const end = Date.now() + 4_000;
    while (store.task(id)?.status !== status) {
      if (Date.now() > end) throw new Error(`still ${store.task(id)?.status}`);
      await new Promise((r) => setTimeout(r, 2));
    }
  };
  const waiting = async (): Promise<string> => {
    const id = create();
    runner.wake(id);
    await becomes(id, "waiting");
    return id;
  };
  return { t, store, runner, row, answer, create, becomes, waiting };
}

test("without a consent the task waits, says so once and sends nothing; its card names the plan", async () => {
  const s = setup();
  const id = await s.waiting();
  expect((await s.row(id)).card).toMatchObject({ n: 1, answers: ["deny", "always"], ask: { kind: "plan", plan: "Some AI" } });
  s.runner.recover();
  expect([s.store.task(id)!.status, s.t.sent, s.t.told]).toStrictEqual(["waiting", 0, ["waiting"]]);
  expect(s.store.task(id)!.modelRef).toBeNull();
});

test("a task that waits for the plan goes on with an AI without one; another plan still asks", async () => {
  const s = setup();
  const [a, b] = [await s.waiting(), await s.waiting()];
  s.runner.useModel(a, "v:free");
  await s.becomes(a, "done");
  s.runner.useModel(b, "v:plan");
  expect([s.store.task(b)!.status, s.t.sent, s.t.consent]).toStrictEqual(["waiting", 1, undefined]);
  expect((await s.row(b)).card).toMatchObject({ ask: { kind: "plan" } });
});

test("Allow is kept for this sign-in and starts every task that waited for it; later tasks do not ask", async () => {
  const s = setup();
  const [a, b] = [await s.waiting(), await s.waiting()];
  const res = await s.answer(a, "always");
  expect([res.status, TaskReply.parse(await res.json()).task.card, s.t.consent]).toStrictEqual([200, null, "sign-in-1"]);
  await s.becomes(a, "done");
  await s.becomes(b, "done");
  const later = s.create();
  s.runner.wake(later);
  await s.becomes(later, "done");
  expect(s.t.sent).toBe(3);
});

test("Not now keeps nothing: the task waits with the same card and sends nothing", async () => {
  const s = setup();
  const id = await s.waiting();
  const before = (await s.row(id)).card;
  expect((await s.answer(id, "deny")).status).toBe(200);
  expect([s.t.consent, s.t.sent, (await s.row(id)).card]).toStrictEqual([undefined, 0, before]);
});

test("after another sign-in the old consent no longer counts, also for a tool that was about to run", async () => {
  const s = setup();
  s.t.consent = "sign-in-1";
  s.t.signInId = "sign-in-2";
  const id = s.create();
  s.store.addStep(id, { kind: "tool", status: "queued", name: "web_search", callId: "c", input: "{}" }, 2);
  s.runner.wake(id);
  await s.becomes(id, "waiting");
  expect([s.t.toolRuns, s.t.sent, (await s.row(id)).card?.ask.kind]).toStrictEqual([0, 0, "plan"]);
  await s.answer(id, "always");
  await s.becomes(id, "done");
  expect([s.t.toolRuns, s.t.consent]).toStrictEqual([1, "sign-in-2"]);
});

test("signed out: the task ends with a reason instead of asking, and a press on an old card saves nothing", async () => {
  const s = setup();
  const id = await s.waiting();
  s.t.signInId = undefined;
  const res = await s.answer(id, "always");
  expect([res.status, TaskRefusal.parse(await res.json()).error, s.t.consent]).toStrictEqual([409, "changed", undefined]);
  await s.becomes(id, "failed");
  expect([s.store.task(id)!.reason, s.t.sent]).toStrictEqual(["connection", 0]);
});

test("an answer that was not saved starts nothing and the card stays", async () => {
  const s = setup();
  const id = await s.waiting();
  s.t.saves = false;
  const res = await s.answer(id, "always");
  expect([res.status, TaskRefusal.parse(await res.json()).error]).toStrictEqual([500, "not_saved"]);
  expect([(await s.row(id)).card?.ask.kind, s.t.sent]).toStrictEqual(["plan", 0]);
});

test("answers that were not offered, with another hash or to a stopped task do nothing", async () => {
  const s = setup();
  const id = await s.waiting();
  const { hash } = (await s.row(id)).card!;
  expect((await s.answer(id, "once")).status).toBe(400);
  expect((await s.answer(id, "always", "other")).status).toBe(409);
  s.runner.stop(id);
  expect((await s.answer(id, "always", hash)).status).toBe(409);
  expect([s.t.consent, s.t.sent]).toStrictEqual([undefined, 0]);
});

test("another connection never asks, and a task that waited goes on once its AI has no plan", async () => {
  const s = setup();
  const id = await s.waiting();
  s.t.withPlan = false;
  s.runner.planChanged();
  await s.becomes(id, "done");
  const other = s.create();
  s.runner.wake(other);
  await s.becomes(other, "done");
  expect(s.t.told.filter((x) => x === "waiting")).toHaveLength(1);
});

test("a new message to a waiting task is kept and does not go around the question", async () => {
  const s = setup();
  const id = await s.waiting();
  expect(s.runner.message(id, { text: "and prices" })).toBe(true);
  expect([(await s.row(id)).card?.ask.kind, s.t.sent]).toStrictEqual(["plan", 0]);
  await s.answer(id, "always");
  await s.becomes(id, "done");
  expect(s.t.sent).toBe(1);
});

test("a sign-in that changes while the task gets ready is noticed before anything is sent", async () => {
  const s = setup();
  s.t.consent = "sign-in-1";
  s.t.onTools = () => { s.t.signInId = "sign-in-2"; };
  const id = s.create();
  s.runner.wake(id);
  await s.becomes(id, "waiting");
  expect(s.t.sent).toBe(0);
});

test("a sign-in that changes while the tools get ready holds back a search that was already asked for", async () => {
  const s = setup();
  s.t.consent = "sign-in-1";
  s.t.onTools = () => { s.t.signInId = "sign-in-2"; };
  const id = s.create();
  s.store.addStep(id, { kind: "tool", status: "queued", name: "web_search", callId: "c", input: "{}" }, 2);
  s.runner.wake(id);
  await s.becomes(id, "waiting");
  expect([s.t.toolRuns, s.t.sent]).toStrictEqual([0, 0]);
});

test("a restart starts a task whose question no longer applies", async () => {
  const s = setup();
  const id = await s.waiting();
  s.t.consent = "sign-in-1";
  s.runner.recover();
  await s.becomes(id, "done");
  expect(s.t.sent).toBe(1);
});

import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { TasksReply, TaskViewReply, type TaskRow, type ThinkingLevel } from "@agentic/contracts";
import { daemonEnv } from "../../../test-setup/daemon-env.js";
import { ConnectorManager, ConnectorStore, createMemoryConnectorSecrets } from "../domains/connectors/index.js";
import type { ModelClient, ModelEvent, ModelRequest } from "../domains/models/index.js";
import { SettingsStore } from "../domains/settings/index.js";
import { startDaemon } from "./index.js";
import { seedTestToken } from "./test-token.js";

const ORIGIN = "tauri://localhost";
const SIGN_IN = "a".repeat(64);
const SOURCE = "https://apps.example/bear";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const isTask = (req: ModelRequest): boolean => req.system?.startsWith("You are doing one background task") === true;

const SEARCH = { name: "web_search", input: { query: "note app prices" } };

function reply(req: ModelRequest, first: { name: string; input: unknown }): ModelEvent[] {
  const done = (stopReason: "end" | "tool_use", searches?: number): ModelEvent => ({
    type: "done",
    stopReason,
    usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, ...(searches === undefined ? {} : { searches }) },
  });
  const call = (name: string, input: unknown): ModelEvent[] => [{ type: "tool_call", call: { id: "c", name, input } }, done("tool_use")];
  if (req.webSearch) return [{ type: "text", delta: "Bear costs less." }, { type: "source", url: SOURCE, title: "Bear" }, done("end", 1)];
  const answered = req.messages.at(-1)?.role === "tool";
  if (isTask(req)) return answered ? [{ type: "text", delta: "Bear is cheaper." }, done("end")] : call(first.name, first.input);
  if (!answered && JSON.stringify(req.messages.at(-1)).includes("What was done")) return call("memory_search", { when: new Intl.DateTimeFormat("en-CA").format(Date.now()) });
  return answered || !req.tools?.some((t) => t.name === "task_start")
    ? [{ type: "text", delta: "ok" }, done("end")]
    : call("task_start", { title: "Compare", brief: "Compare two note apps." });
}

async function engine(set: { onPlan: boolean; first?: { name: string; input: unknown }; connector?: boolean; thinking?: ThinkingLevel }) {
  const dataDir = mkdtempSync(join(tmpdir(), "tasks-daemon-"));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const dataDirBefore = process.env["AGENTIC_DATA_DIR"];
  process.env["AGENTIC_DATA_DIR"] = dataDir;
  cleanups.push(() => {
    if (dataDirBefore === undefined) delete process.env["AGENTIC_DATA_DIR"];
    else process.env["AGENTIC_DATA_DIR"] = dataDirBefore;
  });
  const token = seedTestToken(dataDir);
  const settings = new SettingsStore(dataDir);
  if (set.thinking) settings.save({ ...settings.get(), tasks: { ...settings.get().tasks, thinking: set.thinking } });
  const ai = { onPlan: set.onPlan, requests: [] as ModelRequest[], first: (set.first ?? SEARCH) as { name: string; input: unknown } };
  const brainModel: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    webSearch: true,
    get taskPlan() {
      return ai.onPlan ? { name: "Some AI", signInId: () => SIGN_IN } : undefined;
    },
    async *stream(req) {
      ai.requests.push(structuredClone(req));
      yield* reply(req, ai.first);
    },
  };
  const env = daemonEnv({ home: homedir(), dataDir, port: 0 }, { LLM_PROVIDER: "llm" });
  const store = new ConnectorStore({ dataDir, secrets: createMemoryConnectorSecrets() });
  if (set.connector) await store.add({ name: "Fixture", transport: { type: "stdio", command: process.execPath, args: [] } });
  const manager = new ConnectorManager({ store, port: () => server.port! });
  cleanups.push(() => manager.closeAll());
  if (set.connector) {
    const tool = { name: "delete_file", description: "Deletes a file", inputSchema: { type: "object" }, modelVisible: true, readOnly: false, destructive: true };
    Object.assign(manager, { readyWithin: () => Promise.resolve(true), status: () => ({ status: "ready" }), cachedTools: () => [tool] });
  }
  const server = startDaemon(0, undefined, undefined, null, { brainModel, settings, env, connectors: { store, manager } });
  cleanups.push(() => server.stop(true));
  const api = (path: string, body?: unknown): Promise<Response> =>
    fetch(`http://127.0.0.1:${server.port}${path}`, {
      headers: { Origin: ORIGIN, Authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
  const say = (text: string): void => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    cleanups.push(() => ws.close());
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: crypto.randomUUID() })));
  };
  say("Compare them in the background");
  const rowWhen = async (status: TaskRow["status"]): Promise<TaskRow> => {
    const end = Date.now() + 10_000;
    for (;;) {
      const [row] = TasksReply.parse(await (await api("/tasks")).json()).tasks;
      if (row?.status === status) return row;
      if (Date.now() > end) throw new Error(`the task is ${row?.status ?? "missing"}, not ${status}`);
      await Bun.sleep(20);
    }
  };
  return { ai, settings, store, api, rowWhen, say };
}

test("a task on a plan asks first; the yes is saved, and its web search is charged to the task", async () => {
  const { ai, settings, api, rowWhen } = await engine({ onPlan: true });
  const waiting = await rowWhen("waiting");
  expect(waiting.card).toMatchObject({ ask: { kind: "plan", plan: "Some AI" }, answers: ["deny", "always"] });
  expect(ai.requests.filter(isTask)).toStrictEqual([]);

  expect((await api(`/tasks/${waiting.id}/answer`, { n: waiting.card!.n, hash: waiting.card!.hash, answer: "always" })).status).toBe(200);
  const done = await rowWhen("done");
  expect(done.resultLine).toBe("Bear is cheaper.");
  expect(done.cost.unknownCalls).toBe(3);
  expect(settings.get().planConsent).toBe(SIGN_IN);

  const { steps } = TaskViewReply.parse(await (await api(`/tasks/${done.id}`)).json());
  expect(steps.map((s) => s.tool ?? s.kind)).toStrictEqual(["user", "model", "web_search", "model"]);
  expect(ai.requests.findLast(isTask)!.messages.at(-1)).toMatchObject({ role: "tool", results: [{ content: expect.stringContaining(SOURCE) }] });
}, 20_000);

test("a task that waits for the plan goes on after the person picks another AI in Settings", async () => {
  const { ai, settings, rowWhen } = await engine({ onPlan: true });
  await rowWhen("waiting");
  ai.onPlan = false;
  settings.save(settings.get());
  await rowWhen("done");
  expect(settings.get().planConsent).toBeUndefined();
}, 20_000);

test("removing a connector closes the task's card about it, and the task goes on without it", async () => {
  const { store, api, rowWhen } = await engine({ onPlan: false, connector: true, first: { name: "fixture__delete_file", input: { path: "/tmp/kept" } } });
  expect((await rowWhen("waiting")).card).toMatchObject({ ask: { kind: "connector" } });
  await store.remove("fixture");
  const done = await rowWhen("done");
  const { steps } = TaskViewReply.parse(await (await api(`/tasks/${done.id}`)).json());
  expect(steps.map((s) => s.tool ?? s.kind)).toStrictEqual(["user", "model", "fixture__delete_file", "model"]);
}, 20_000);

test("a search by date finds the task that ended that day", async () => {
  const { ai, rowWhen, say } = await engine({ onPlan: false });
  await rowWhen("done");
  say("What was done today?");
  const found = (): string | undefined => ai.requests.map((r) => JSON.stringify(r.messages.at(-1))).find((m) => m.includes("background task: done"));
  for (const end = Date.now() + 5_000; found() === undefined; await Bun.sleep(5)) if (Date.now() > end) throw new Error("the search did not find the task");
  expect(found()).toContain("Compare");
}, 20_000);

test("the strength chosen in Settings goes with every step of a task, and with nothing else Engine asks a model", async () => {
  const { ai, rowWhen } = await engine({ onPlan: false, thinking: "careful" });
  await rowWhen("done");
  const levels = (ofTask: boolean) => new Set(ai.requests.filter((r) => isTask(r) === ofTask).map((r) => r.thinking));
  expect([levels(true), levels(false)]).toStrictEqual([new Set(["careful"]), new Set([undefined])]);
  expect(ai.requests.some((r) => r.webSearch)).toBe(true);
}, 20_000);

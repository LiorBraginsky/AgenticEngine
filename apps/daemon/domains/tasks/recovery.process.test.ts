import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@agentic/kernel";
import { TaskStore, type Task } from "./index.js";

const dirs: string[] = [];
const children: Bun.Subprocess[] = [];
afterEach(async () => {
  for (const c of children.splice(0)) {
    c.kill("SIGKILL");
    await c.exited;
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const CHILD = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { openDb } from "@agentic/kernel";
import { Gate } from ${JSON.stringify(join(import.meta.dir, "gate.ts"))};
import { placeOf } from ${JSON.stringify(join(import.meta.dir, "places.ts"))};
import { LocalSlot, TaskRunner, TaskStore } from ${JSON.stringify(join(import.meta.dir, "index.ts"))};

const [dir, die] = process.argv.slice(-2);
const at = (point) => { if (point === die) process.kill(process.pid, "SIGKILL"); };
const did = (what) => appendFileSync(dir + "/did.txt", what + "\\n");
const store = TaskStore.open(openDb(dir + "/memory.sqlite"));
const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const def = (name) => ({ name, description: name, inputSchema: { type: "object" } });
const file = dir + "/report.txt";
const mail = { kind: "connector", connectorId: "c", connector: "Mail", tool: "send", input: { text: "{}", truncated: false }, choice: "ask", readOnly: false, destructive: false, local: false };
const search = (target) => ({ action: { kind: "search" }, target });
const tools = [
  { def: def("send"), prepare: () => { at("answer saved"); return { action: mail, target: "t" }; }, afterCrash: "leave", async run() { did("send"); at("action"); return { text: "sent" }; } },
  { def: def("read"), prepare: () => search(""), afterCrash: "repeat", async run() { did("read"); at("read"); return { text: "content" }; } },
  {
    def: def("write"),
    prepare: () => search(existsSync(file) ? "there" : "none"),
    afterCrash: "check",
    finished: () => readFileSync(file, "utf8") === "report",
    async run() { at("before write"); did("write"); writeFileSync(file, "report"); at("write"); return { text: "written" }; },
  },
];
const client = {
  ref: { provider: "fake", model: "m" },
  capabilities: { tools: true, streaming: true, promptCaching: false },
  async *stream(req) {
    const last = req.messages.at(-1);
    did("model");
    if (last.role === "tool") {
      at("results saved");
      yield { type: "text", delta: "the report" };
      yield { type: "done", stopReason: "end", usage };
      return;
    }
    at("call open");
    for (const name of ["send", "read", "write"]) yield { type: "tool_call", call: { id: name, name, input: {} } };
    yield { type: "done", stopReason: "tool_use", usage };
  },
};
const answer = (task) => {
  const n = store.steps(task.id).find((s) => s.status === "waiting").n;
  if (!gate.answer(task.id, { n, hash: store.step(task.id, n).askHash, answer: "once" }, Date.now()).ok) throw new Error("not answered");
  at("answered");
  runner.wake(task.id);
};
const gate = new Gate({ store, mode: () => "auto", around: () => ({ home: dir, dataDir: placeOf(dir + "/engine", dir) }) });
const runner = new TaskRunner({
  store,
  tools: () => tools,
  system: () => "s",
  model: () => client,
  slot: new LocalSlot(),
  gate,
  onChange: (task) => {
    if (task.status !== "waiting") { at("done"); return; }
    at("waiting");
    answer(task);
  },
});
runner.recover();
for (const task of store.tasks(["waiting"], 10)) answer(task);
`;

function newTask(): { dir: string; id: string } {
  const dir = mkdtempSync(join(tmpdir(), "task-recovery-"));
  dirs.push(dir);
  writeFileSync(join(dir, "child.ts"), CHILD.replace('"@agentic/kernel"', JSON.stringify(Bun.resolveSync("@agentic/kernel", import.meta.dir))));
  const db = openDb(join(dir, "memory.sqlite"));
  try {
    return { dir, id: TaskStore.open(db)!.create({ threadId: "th", title: "T" }, { text: "write a report" }, 1).id };
  } finally {
    db.close();
  }
}

async function life(dir: string, die: string): Promise<{ code: number; signal: Bun.Subprocess["signalCode"]; errors: string }> {
  const child = Bun.spawn([process.execPath, join(dir, "child.ts"), dir, die], { stdout: "ignore", stderr: "pipe" });
  children.push(child);
  const [errors] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  return { code: child.exitCode ?? -1, signal: child.signalCode, errors };
}

function look(dir: string, id: string): { task: Task; steps: string[]; written: string | null; did: Record<string, number> } {
  const db = openDb(join(dir, "memory.sqlite"));
  try {
    const store = TaskStore.open(db)!;
    const lines = existsSync(join(dir, "did.txt")) ? readFileSync(join(dir, "did.txt"), "utf8").trim().split("\n") : [];
    return {
      task: store.task(id)!,
      steps: store.steps(id).map((s) => `${s.kind}:${s.status}${s.name ? `:${s.name}` : ""}`),
      written: store.steps(id).find((s) => s.name === "write")?.output ?? null,
      did: Object.fromEntries(["model", "send", "read", "write"].map((k) => [k, lines.filter((l) => l === k).length])),
    };
  } finally {
    db.close();
  }
}

const KILLED = { signal: "SIGKILL", errors: "" };
const DONE = ["user:done", "model:done", "tool:done:send", "tool:done:read", "tool:done:write", "model:done"];
const once = { model: 2, send: 1, read: 1, write: 1 };

describe("kill -9 at each point where a task is saved, then a start on the same database", () => {
  test.each([
    ["call open", "working", DONE, { ...once, model: 3 }],
    ["answer saved", "working", DONE, once],
    ["waiting", "waiting", DONE, once],
    ["answered", "working", DONE, once],
    ["action", "working", DONE.with(2, "tool:unknown:send"), once],
    ["read", "working", DONE, { ...once, read: 2 }],
    ["before write", "working", DONE, once],
    ["write", "working", DONE, once],
    ["results saved", "working", DONE, { ...once, model: 3 }],
    ["done", "done", DONE, once],
  ])("%s", async (point, left, steps, did) => {
    const { dir, id } = newTask();
    expect(await life(dir, point)).toMatchObject(KILLED);
    expect(look(dir, id).task.status).toBe(left as Task["status"]);
    expect(await life(dir, "never")).toEqual({ code: 0, signal: null, errors: "" });
    const end = look(dir, id);
    expect(end.task).toMatchObject({ status: "done", result: "the report", reason: null });
    expect(end.steps).toEqual(steps);
    expect(end.did).toEqual(did);
    expect(end.written).toBe(JSON.stringify({ text: point === "write" ? "Done." : "written" }));
    expect(readFileSync(join(dir, "report.txt"), "utf8")).toBe("report");
  }, 30_000);

  test("a file that something else changed after the crash is not written over, and the model hears it", async () => {
    const { dir, id } = newTask();
    expect(await life(dir, "before write")).toMatchObject(KILLED);
    writeFileSync(join(dir, "report.txt"), "a note of the person");
    expect((await life(dir, "never")).code).toBe(0);
    expect(look(dir, id)).toMatchObject({ task: { status: "done" }, did: { write: 0 }, written: expect.stringContaining("something else changed this") });
    expect(readFileSync(join(dir, "report.txt"), "utf8")).toBe("a note of the person");
  }, 30_000);

  test("a step that takes Engine down three times fails the task as crashing", async () => {
    const { dir, id } = newTask();
    for (let i = 0; i < 3; i++) expect(await life(dir, "read")).toMatchObject(KILLED);
    expect((await life(dir, "read")).code).toBe(0);
    expect(look(dir, id)).toMatchObject({ task: { status: "failed", reason: "crashing" }, did: { read: 3 } });
  }, 30_000);
});

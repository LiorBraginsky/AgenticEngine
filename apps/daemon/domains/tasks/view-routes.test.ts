import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskRefusal, TasksReply, TaskViewReply, type TaskPause, type TaskStepLine } from "@agentic/contracts";
import { openDb, type Database } from "@agentic/kernel";
import { writeAsk } from "./saved.js";
import { TaskStore, type NewStep } from "./store.js";
import { ENDED_TASKS_MAX, listRoute, SOURCES_MAX, viewRoute, type ViewRoutesDeps } from "./view-routes.js";

let dir: string;
let db: Database;
let store: TaskStore;
let deps: ViewRoutesDeps;
let pause: TaskPause | null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tasks-view-"));
  db = openDb(join(dir, "tasks.sqlite"));
  store = TaskStore.open(db)!;
  pause = null;
  deps = { store, mode: () => "manual", pausedBy: () => pause, cost: () => ({ usd: 0.5, unknownCalls: 1 }) };
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const ctx = (id = "") => ({ params: { id }, url: new URL("http://127.0.0.1/") });
const request = new Request("http://127.0.0.1/");
const list = async () => TasksReply.parse(await (await listRoute(deps)(request, ctx())).json());
const view = async (id: string) => TaskViewReply.parse(await (await viewRoute({ ...deps, home: dir })(request, ctx(id))).json());
const create = (title: string, now = 1): string => store.create({ threadId: "th", title }, { text: "the brief" }, now).id;
const tool = (name: string, call: unknown, status: NewStep["status"] = "done") => ({ kind: "tool" as const, status, name, input: JSON.stringify(call) });
const end = (id: string, status: string, result: string | null, at: number): unknown =>
  db.query("UPDATE tasks SET status = ?, result = ?, updated_at = ?, ended_at = ? WHERE id = ?").run(status, result, at, at, id);

test("the list has the mode, every open task and the latest ended ones", async () => {
  const oldest = create("oldest", 1);
  for (let i = 0; i < ENDED_TASKS_MAX + 2; i++) end(create(`ended ${i}`), "done", null, 10 + i);
  const { mode, tasks } = await list();
  expect([mode, tasks.length, tasks[0]!.id]).toStrictEqual(["manual", ENDED_TASKS_MAX + 1, oldest]);
  expect(tasks[1]!.title).toBe(`ended ${ENDED_TASKS_MAX + 1}`);
});

test("a row says what the task does now, only while it works", async () => {
  const id = create("A\u202E");
  const doing = async () => (await list()).tasks[0]!.doing;
  expect(await doing()).toBeNull();
  store.addStep(id, tool("web_search", { query: "old" }), 2);
  store.addStep(id, tool("read_page", { url: "https://a.example/long/path?q=1" }, "started"), 2);
  store.addStep(id, tool("write_file", { path: "/x/a.md" }, "queued"), 2);
  expect(await doing()).toStrictEqual({ tool: "read_page", target: "a.example" });
  pause = "offline";
  expect((await list()).tasks[0]).toMatchObject({ title: "A\uFFFD", pausedBy: "offline", cost: { usd: 0.5, unknownCalls: 1 }, card: null });
  pause = "away";
  deps = { ...deps, awayFrom: () => "No\u202Etion" };
  expect((await list()).tasks[0]).toMatchObject({ pausedBy: "away", awayFrom: "No\uFFFDtion" });
  end(id, "stopped", null, 3);
  expect(await doing()).toBeNull();
});

test("a row names the AI a task keeps; an open task without one has the AI it would use, an ended one none", async () => {
  deps = { ...deps, aiNames: (ref) => ({ name: `N\u202E ${ref}`, service: null, local: true }), model: () => ({ ref: { provider: "v", model: "main", endpoint: "home" } }) };
  const kept = store.create({ threadId: "th", title: "A", modelRef: "v:own" }, { text: "b" }, 2).id;
  const open = create("B");
  const model = async (id: string) => (await view(id)).task.model;
  expect(await model(kept)).toStrictEqual({ ref: "v:own", name: "N\uFFFD v:own", service: null, local: true });
  expect((await model(open))?.ref).toBe("v:main@home");
  end(open, "done", null, 3);
  expect(await model(open)).toBeUndefined();
});

test("a waiting task has its card; a stopped one with the same step has none", async () => {
  const id = create("A");
  const n = store.addStep(id, tool("read_file", { path: "/d/a" }, "waiting"), 2)!;
  const ask = writeAsk({ ask: { kind: "folder", path: "/d", cloud: false }, answers: ["deny", "always", "task"], scope: { path: "/d", ino: 7 }, connectorId: null, given: [] });
  db.query("UPDATE task_steps SET ask = ?, ask_hash = 'h' WHERE task_id = ? AND n = ?").run(ask, id, n);
  db.query("UPDATE tasks SET status = 'waiting'").run();
  const { card, doing } = (await list()).tasks[0]!;
  expect([card, doing]).toStrictEqual([{ n, hash: "h", answers: ["deny", "always", "task"], ask: { kind: "folder", path: "/d", cloud: false } }, null]);
  db.query("UPDATE tasks SET status = 'stopped'").run();
  expect((await list()).tasks[0]!.card).toBeNull();
});

test("the result line is the first line with words, without marks and not too long", async () => {
  const id = create("A");
  const line = async (result: string | null) => (end(id, "done", result, 2), (await list()).tasks[0]!.resultLine);
  expect([await line(null), await line("\n---\n"), await line("\n---\n## The **best** one\nmore")]).toStrictEqual([null, null, "The best one"]);
  expect(await line("Saved to `notes.md` and `a b.txt`.")).toBe("Saved to notes.md and a b.txt.");
  expect((await line("x".repeat(500)))!.length).toBe(200);
  expect((await line(`${"x".repeat(198)}😀😀`))!.isWellFormed()).toBe(true);
});

test("an opened task has the person's words, the model's words and its steps without what they read", async () => {
  const id = create("A");
  store.addStep(id, { kind: "model", status: "done", output: "I will look" }, 2);
  store.addStep(id, { ...tool("read_file", { path: "/d/notes.md" }), output: '{"text":"private words"}' }, 2);
  store.addStep(id, tool("run_command", { argv: ["ls", "-l"] }), 2);
  store.addStep(id, tool("mail_send", { to: 1, path: 7 }), 2);
  store.addStep(id, { kind: "model", status: "done", output: "" }, 2);
  end(id, "done", "whole\nresult", 3);
  db.exec("UPDATE task_steps SET attempts = 1 WHERE kind = 'tool'");
  const line = { status: "done", tool: null, target: null, text: null };
  const reply = await view(id);
  expect(reply).toStrictEqual({
    task: (await list()).tasks[0]!,
    result: "whole\nresult",
    steps: [
      { ...line, n: 1, kind: "user", text: "the brief" },
      { ...line, n: 2, kind: "model", text: "I will look" },
      { ...line, n: 3, kind: "tool", tool: "read_file", target: "notes.md" },
      { ...line, n: 4, kind: "tool", tool: "run_command", target: "ls -l" },
      { ...line, n: 5, kind: "tool", tool: "mail_send", target: null },
      { ...line, n: 6, kind: "model" },
    ],
    sources: [],
  } as TaskViewReply);
});

test("words keep their emoji and spaces, and show what is hidden in them", async () => {
  const words = "⚠️ 👨‍👩‍👧 10\u00A0000 ₴";
  const id = store.create({ threadId: "th", title: words }, { text: `one\r\ntwo\u202E` }, 1).id;
  store.addStep(id, tool("web_search", { query: words }, "queued"), 2);
  store.addStep(id, tool("read_file", { path: "/d/a\u202Eb" }), 2);
  expect((await list()).tasks[0]).toMatchObject({ title: words, doing: { tool: "web_search", target: words } });
  end(id, "done", `${words}\u202E`, 3);
  const { task, result, steps } = await view(id);
  expect([task.resultLine, result, steps[0]!.text, steps[2]!.target]).toStrictEqual([`${words}\uFFFD`, `${words}\uFFFD`, "one\r\ntwo\uFFFD", "a\uFFFDb"]);
});

test("a failed task says why, and one with a broken card does not hide the others", async () => {
  const failed = create("failed");
  db.query("UPDATE tasks SET status = 'failed', reason = 'credit', retry_at = 9 WHERE id = ?").run(failed);
  const broken = create("broken");
  store.addStep(broken, tool("read_file", { path: "/d" }, "waiting"), 2);
  db.query("UPDATE task_steps SET ask = '{', ask_hash = 'h' WHERE task_id = ? AND n = 2").run(broken);
  db.query("UPDATE tasks SET status = 'waiting' WHERE id = ?").run(broken);
  expect((await list()).tasks).toMatchObject([{ title: "broken", card: null }, { title: "failed", status: "failed", reason: "credit", retryAt: 9 }]);
});

test("a task that is not there is not found", async () => {
  const res = await viewRoute({ ...deps, home: dir })(request, ctx(crypto.randomUUID()));
  expect([res.status, TaskRefusal.parse(await res.json())]).toStrictEqual([404, { error: "not_found" }]);
});

test("the sources are the pages the task opened, each once, and none that a search, a page or a model only named", async () => {
  const id = create("t");
  const found = (name: string, text: string, urls: string[]) => ({ ...tool(name, {}), output: JSON.stringify({ text, urls }) });
  expect((await view(id)).sources).toStrictEqual([]);
  store.addStep(id, found("web_search", "see https://prose.example/", ["https://never.example/", "https://b.example/2"]), 2);
  store.addStep(id, { kind: "model", status: "done", output: "https://model.example/" }, 3);
  store.addStep(id, found("read_page", "page", ["https://b.example/2", "https://linked.example/"]), 4);
  store.addStep(id, found("read_page", "page", ["http://a.example/1#top"]), 5);
  store.addStep(id, found("read_page", "again", ["https://b.example/2"]), 6);
  store.addStep(id, found("read_page", "odd", ["javascript:alert(1)"]), 7);
  store.addStep(id, { ...tool("read_page", {}), output: JSON.stringify({ text: "This page could not be opened." }) }, 8);
  expect((await view(id)).sources).toStrictEqual(["https://b.example/2", "https://a.example/1"]);
  for (let i = 0; i < SOURCES_MAX; i++) store.addStep(id, found("read_page", "many", [`https://many.example/${i}`]), 9 + i);
  expect((await view(id)).sources).toHaveLength(SOURCES_MAX);
});

test("a step that did nothing says so: the person's no, a refusal before it ran, or a failure", async () => {
  const id = create("t");
  const ran = (name: string, text: string, urls?: string[]) => ({ ...tool(name, {}), output: JSON.stringify({ text, ...(urls ? { urls } : {}) }) });
  const steps: [NewStep, attempts: number, answer: string | null, notDone: TaskStepLine["notDone"]][] = [
    [ran("write_file", "Saved /d/a.md"), 1, "once", undefined],
    [ran("write_file", "Deleted /d/a.md"), 1, null, undefined],
    [ran("write_file", "Done."), 2, null, undefined],
    [ran("read_page", "https://a.example/ words", ["https://a.example/"]), 1, null, undefined],
    [ran("read_file", "words"), 1, null, undefined],
    [ran("run_command", "Exit code 1.\nwrong"), 1, null, undefined],
    [ran("run_command", "Ended by SIGKILL.\nIt wrote nothing."), 1, null, undefined],
    [ran("run_command", "Stopped: it wrote nothing for 10 minutes.\n"), 1, null, undefined],
    [ran("run_command", "Commands cannot run in this folder."), 1, null, "refused"],
    [tool("write_file", {}, "queued"), 0, null, undefined],
    [tool("write_file", {}, "started"), 1, null, undefined],
    [ran("write_file", "The person did not allow this."), 0, "deny", "denied"],
    [{ kind: "user", status: "done", said: { text: "from a page" } }, 0, "deny", "denied"],
    [ran("read_page", "This address is not known."), 0, null, "refused"],
    [ran("read_page", "The page could not be opened."), 1, null, "refused"],
    [ran("write_file", "This did not work: no space left"), 1, null, "refused"],
  ];
  steps.forEach(([step, attempts, answer], i) => {
    store.addStep(id, step, 2);
    db.query("UPDATE task_steps SET attempts = ?, answer = ? WHERE task_id = ? AND n = ?").run(attempts, answer, id, i + 2);
  });
  expect((await view(id)).steps.slice(1).map((s) => s.notDone)).toStrictEqual(steps.map((s) => s[3]));
});

test("a failed task stays in the list however many tasks ended after it, in the order in which they ended", async () => {
  const failed = create("failed");
  end(failed, "failed", null, 5);
  for (let i = 0; i < ENDED_TASKS_MAX + 1; i++) end(create(`ended ${i}`), i % 2 === 0 ? "done" : "stopped", null, 10 + i);
  end(create("failed last"), "failed", null, 1000);
  const { tasks } = await list();
  expect([tasks.length, tasks[0]!.title, tasks.at(-1)!.id]).toStrictEqual([ENDED_TASKS_MAX + 2, "failed last", failed]);
});

test("a done task whose last step the person did not allow says so; one that did something after the no is done", async () => {
  const id = create("A");
  const step = (answer: "deny" | null): void => {
    end(id, "working", null, 2);
    const n = store.addStep(id, tool("write_file", { path: "/d/a.md" }), 2)!;
    db.query("UPDATE task_steps SET answer = ? WHERE task_id = ? AND n = ?").run(answer, id, n);
    store.addStep(id, { kind: "model", status: "done", output: "words" }, 2);
  };
  const notAllowed = async () => [(await list()).tasks[0]!.notAllowed, (await view(id)).task.notAllowed];
  step("deny");
  expect(await notAllowed()).toStrictEqual([undefined, undefined]);
  end(id, "done", "I could not save it", 3);
  expect(await notAllowed()).toStrictEqual([true, true]);
  step(null);
  end(id, "done", "saved elsewhere", 3);
  expect(await notAllowed()).toStrictEqual([undefined, undefined]);
  step("deny");
  end(id, "done", "I could not save it", 4);
  const ask = (text: string, answer: "deny" | null): void => {
    end(id, "working", null, 4);
    const n = store.addStep(id, { kind: "user", status: "done", said: { text } }, 4)!;
    db.query("UPDATE task_steps SET answer = ? WHERE task_id = ? AND n = ?").run(answer, id, n);
    end(id, "done", "Here is the summary", 5);
  };
  ask("not allowed either", "deny");
  expect(await notAllowed()).toStrictEqual([true, true]);
  ask("just tell me the summary", null);
  expect(await notAllowed()).toStrictEqual([undefined, undefined]);
  end(id, "working", null, 6);
  const card = store.addStep(id, tool("write_file", { path: "/d/b.md" }), 6)!;
  store.addStep(id, { kind: "user", status: "done", said: { text: "also in French" } }, 7);
  db.query("UPDATE task_steps SET answer = 'deny', status = 'done', ended_at = 8 WHERE task_id = ? AND n = ?").run(id, card);
  end(id, "done", "I could not save it", 9);
  expect(await notAllowed()).toStrictEqual([true, true]);
  db.query("UPDATE task_steps SET answer = 'once', ended_at = 9 WHERE task_id = ? AND n = ?").run(id, card + 1);
  expect(await notAllowed()).toStrictEqual([undefined, undefined]);
  step("deny");
  end(id, "failed", null, 10);
  expect(await notAllowed()).toStrictEqual([undefined, undefined]);
});

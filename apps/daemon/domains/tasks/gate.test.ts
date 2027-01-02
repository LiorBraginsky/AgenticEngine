import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskRefusal, TaskReply, type TaskAnswer, type TaskMode, type TaskRow } from "@agentic/contracts";
import { openDb, type Database } from "@agentic/kernel";
import { answerRoute } from "./answer-route.js";
import { cardOf } from "./card.js";
import { REFUSALS, type Action } from "./decide.js";
import { act } from "./decide-fixtures.js";
import { fileTools } from "./file-tools.js";
import { DENIED, Gate, INTERRUPTED, NOT_ALLOWED_YET, ONLY_WHOLE, type Prepare, type Prepared } from "./gate.js";
import { allGrants } from "./grants.js";
import { placeOf, type Place } from "./places.js";
import { TaskStore } from "./store.js";
import { readStepText } from "./texts.js";

const NOW = 1_800_000_000_000;

let home: string;
let db: Database;
let store: TaskStore;
let gate: Gate;
let mode: TaskMode;
let task: string;

const at = (...parts: string[]): string => join(home, ...parts);
const place = (path: string): Place => placeOf(path, home)!;

function openAgain(): void {
  db = openDb(at(".engine-data", "memory.sqlite"));
  store = TaskStore.open(db)!;
  gate = new Gate({ store, mode: () => mode, allowTool: () => true, around: () => ({ home, dataDir: place(at(".engine-data")) }) });
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "tasks-gate-")));
  mkdirSync(at(".engine-data"));
  mkdirSync(at("demo", "sub"), { recursive: true });
  mode = "auto";
  openAgain();
  task = store.create({ threadId: "th", title: "A" }, { text: "brief" }, NOW).id;
});
afterEach(() => {
  db.close();
  rmSync(home, { recursive: true, force: true });
});

const text = (value: string) => ({ text: value, truncated: false });
const command = (internet = false, cwd = at("demo")): Action => ({ kind: "command", argv: ["make"], cwd: place(cwd), internet });
const write = (path = at("demo", "a.md")): Action => ({ kind: "write", place: place(path), content: text("new"), diff: text("+new"), change: "create" });

let target = "";
beforeEach(() => (target = "as it was"));
const as = (action: () => Action): Prepare => (): Prepared => ({ action: action(), target });

const queue = (name = "run_command", input = "{}"): number => store.addStep(task, { kind: "tool", status: "queued", name, callId: "c", input }, NOW)!;
const start = (n: number, action: () => Action): string => gate.start(task, n, as(action), NOW).do;
const card = () => cardOf(store.steps(task));
const press = (answer: TaskAnswer, over: { n?: number; hash?: string } = {}) => {
  const shown = card();
  return gate.answer(task, { n: shown?.n ?? 1, hash: shown?.hash ?? "none", answer, ...over }, NOW + 1);
};
const finish = (n: number): unknown => db.query("UPDATE task_steps SET status = 'done' WHERE task_id = ? AND n = ?").run(task, n);
const states = (n: number) => ({ task: store.task(task)?.status, step: store.step(task, n)?.status, answer: store.step(task, n)?.answer, attempts: store.step(task, n)?.attempts });
const allow = (path: string, internet = false): unknown =>
  db.query("INSERT INTO grants (id, path, ino, internet, created_at) VALUES (?, ?, ?, ?, 0)").run(path, path, place(path).folders[0]!.ino, internet ? 1 : 0);

describe("why a change cannot be made", () => {
  const change = async (path: string, more: object): Promise<string> => {
    const tool = fileTools({ store, home, mode: () => mode }).find((t) => t.def.name === "write_file")!;
    const n = queue("write_file", JSON.stringify({ path, ...more }));
    const looked = await tool.prepare(store.step(task, n)!);
    expect(gate.start(task, n, () => looked, NOW).do).toBe("refused");
    return readStepText(store.step(task, n)!.output)!.text;
  };
  const calls = [{ find: "secret", content: "" }, { find: "a", content: "" }, { find: "nothing like it", content: "" }, { delete: true }];
  const changes = async (path: string, wrong: object[]): Promise<string[]> => {
    const said = [];
    for (const c of wrong) said.push(await change(path, c));
    return said;
  };
  const edits = calls.filter((c) => !("delete" in c));
  const reasons = async (folder: string): Promise<string[]> => [...(await changes(at(folder, "file.txt"), edits)), ...(await changes(at(folder, "missing.txt"), calls))];

  test.each(["auto", "manual"] as const)("in %s says nothing of a file in a place the person did not allow, and says it for an allowed one", async (now) => {
    mode = now;
    for (const folder of [".ssh", "private", "demo"]) {
      mkdirSync(at(folder), { recursive: true });
      writeFileSync(at(folder, "file.txt"), "a secret and a secret");
    }
    writeFileSync(at(".engine-data", "file.txt"), "a secret and a secret");
    expect(new Set(await reasons(".ssh"))).toStrictEqual(new Set([REFUSALS.closed]));
    expect(new Set(await reasons(".engine-data"))).toStrictEqual(new Set([REFUSALS.engine]));
    expect(new Set(await reasons("private"))).toStrictEqual(new Set([NOT_ALLOWED_YET]));
    allow(at("demo"));
    expect(await change(at("demo", "file.txt"), calls[0]!)).toContain("more than once");
    expect(await change(at("demo", "file.txt"), calls[2]!)).toContain("not in the file");
    expect(await change(at("demo", "missing.txt"), { delete: true })).toBe("There is no such file.");
  });

  test.each(["auto", "manual"] as const)("in %s a file allowed by itself is not called a folder that is closed or not allowed", async (now) => {
    mode = now;
    for (const path of [at("demo", "file.txt"), at("file.txt")]) {
      writeFileSync(path, "a secret and a secret");
      const n = queue();
      expect(start(n, () => write(path))).toBe("waiting");
      expect(press("once")).toStrictEqual({ ok: true });
      expect(start(n, () => write(path))).toBe("run");
      finish(n);
      expect(new Set(await changes(path, edits))).toStrictEqual(new Set([ONLY_WHOLE]));
    }
    expect(await change(at("other.txt"), calls[0]!)).not.toBe(ONLY_WHOLE);
  });

  test("a wrong call is named before the file is looked at", async () => {
    const tooLong = { content: "x".repeat(20_000), append: true };
    expect(new Set([await change(at(".ssh", "file.txt"), tooLong), await change(at(".ssh", "missing.txt"), tooLong)]).size).toBe(1);
  });
});

test("a file in a guarded folder, allowed once by itself, is saved as the card showed it, and asked about again when it changed", async () => {
  mkdirSync(at("Documents"));
  const path = at("Documents", "a.md");
  writeFileSync(path, "old");
  const tool = fileTools({ store, home, mode: () => mode }).find((t) => t.def.name === "write_file")!;
  const n = queue("write_file", JSON.stringify({ path, content: "new" }));
  const begin = async () => {
    const looked = await tool.prepare(store.step(task, n)!);
    return gate.start(task, n, () => looked, NOW);
  };
  expect((await begin()).do).toBe("waiting");
  expect(card()).toMatchObject({ ask: { kind: "file", path, exists: true, content: { text: "new" } } });
  press("once");
  writeFileSync(path, "own");
  expect((await begin()).do).toBe("waiting");
  press("once");
  const begun = await begin();
  if (begun.do !== "run") throw new Error(begun.do);
  expect((await tool.run(store.step(task, n)!, { ...begun, maxChars: 100, signal: new AbortController().signal })).text).toBe(`Saved ${path}`);
});

describe("starting a step", () => {
  test("an allowed step starts and counts an attempt; a second start of it, or of another beside it, does nothing", () => {
    allow(at("demo"));
    const [first, second] = [queue(), queue()];
    expect(gate.start(task, first, as(command), NOW)).toStrictEqual({ do: "run", action: command(), target });
    expect(states(first)).toMatchObject({ task: "working", step: "started", attempts: 1 });
    expect([start(first, command), start(second, command)]).toStrictEqual(["not_ready", "not_ready"]);
    expect(states(first).attempts).toBe(1);
  });

  test("a step that needs a person waits with its card, and so does the task", () => {
    const n = queue();
    expect(start(n, command)).toBe("waiting");
    expect(states(n)).toStrictEqual({ task: "waiting", step: "waiting", answer: null, attempts: 0 });
    expect(card()).toMatchObject({ n, answers: ["deny", "always", "task"], ask: { kind: "folder", path: at("demo") } });
    expect(start(n, command)).toBe("not_ready");
  });

  test("a refused step ends with the reason, and the task goes on", () => {
    const n = queue();
    expect(start(n, () => ({ kind: "list", place: place(home) }))).toBe("refused");
    expect(readStepText(store.step(task, n)!.output)).toStrictEqual({ text: REFUSALS.closed });
    const bad = queue();
    expect(gate.start(task, bad, () => ({ refused: "No such tool." }), NOW)).toStrictEqual({ do: "refused" });
    expect(readStepText(store.step(task, bad)!.output)).toStrictEqual({ text: "No such tool." });
    expect(states(bad)).toMatchObject({ task: "working", step: "done", attempts: 0 });
  });

  test("a stopped task, a step that is not there and one that is over never start", () => {
    allow(at("demo"));
    const n = queue();
    expect(start(99, command)).toBe("not_ready");
    db.query("UPDATE tasks SET status = 'stopped'").run();
    expect(start(n, command)).toBe("not_ready");
    db.query("UPDATE tasks SET status = 'working'").run();
    finish(n);
    expect(start(n, command)).toBe("not_ready");
  });
});

test("a home folder reached through a link keeps its hidden folders closed", () => {
  mkdirSync(at("real", ".ssh"), { recursive: true });
  symlinkSync(at("real"), at("linked"));
  gate = new Gate({ store, mode: () => mode, allowTool: () => true, around: () => ({ home: at("linked"), dataDir: place(at(".engine-data")) }) });
  const n = queue();
  expect(start(n, () => ({ kind: "list", place: placeOf(at("linked", ".ssh"), at("linked"))! }))).toBe("refused");
  expect(readStepText(store.step(task, n)!.output)).toStrictEqual({ text: REFUSALS.closed });
});

describe("the mode at the moment of the start", () => {
  test("Bypass switched off before the step starts brings the card back", () => {
    mode = "bypass";
    const n = queue();
    expect(gate.start(task, n, () => ((mode = "auto"), { action: command(), target }), NOW).do).toBe("waiting");
  });

  test("switching to Bypass answers no card; pressing the button starts the step", () => {
    const n = queue();
    start(n, command);
    mode = "bypass";
    expect(start(n, command)).toBe("not_ready");
    db.query("UPDATE tasks SET status = 'working'").run();
    expect(start(n, command)).toBe("waiting");
    press("task");
    expect(start(n, command)).toBe("run");
  });

  test("Auto switched to Manual after the answer asks for the command itself", () => {
    const n = queue();
    start(n, command);
    press("task");
    mode = "manual";
    expect(start(n, command)).toBe("waiting");
    expect(card()).toMatchObject({ n, ask: { kind: "command" } });
    press("once");
    expect(start(n, command)).toBe("run");
  });
});

describe("answering a card", () => {
  test("Allow once runs the shown command one time and nothing after it", () => {
    mode = "manual";
    allow(at("demo"));
    const n = queue();
    start(n, command);
    expect(press("once")).toStrictEqual({ ok: true });
    expect(states(n)).toStrictEqual({ task: "working", step: "waiting", answer: "once", attempts: 0 });
    expect(card()).toBeNull();
    expect([start(n, command), start(n, command)]).toStrictEqual(["run", "not_ready"]);
    finish(n);
    expect(start(n, command)).toBe("not_ready");
    expect(start(queue(), command)).toBe("waiting");
  });

  test("a command with internet runs after one button in Manual, for the task too", () => {
    mode = "manual";
    allow(at("demo"));
    for (const answer of ["once", "task"] as const) {
      const n = queue();
      start(n, () => command(true));
      press(answer);
      expect(start(n, () => command(true))).toBe("run");
      finish(n);
    }
    expect(start(queue(), command)).toBe("run");
  });

  test("a second press, a foreign hash, another step and an answer the card does not have change nothing", () => {
    const n = queue();
    start(n, command);
    const before = JSON.stringify(store.steps(task));
    expect(press("task", { hash: "f".repeat(64) })).toStrictEqual({ ok: false, error: "changed" });
    expect(press("task", { n: 1 })).toStrictEqual({ ok: false, error: "not_waiting" });
    expect(press("task", { n: 99 })).toStrictEqual({ ok: false, error: "not_found" });
    expect(press("once")).toStrictEqual({ ok: false, error: "not_offered" });
    expect(gate.answer(crypto.randomUUID(), { n, hash: card()!.hash, answer: "task" }, NOW)).toStrictEqual({ ok: false, error: "not_found" });
    expect(JSON.stringify(store.steps(task))).toBe(before);
    const { hash } = card()!;
    expect([press("task"), press("task", { n, hash }), press("deny", { n, hash })]).toStrictEqual([{ ok: true }, { ok: false, error: "not_waiting" }, { ok: false, error: "not_waiting" }]);
    expect(states(n).answer).toBe("task");
  });

  test("the hash of one step does not answer another step with the same call", () => {
    const first = queue();
    start(first, command);
    const { hash } = card()!;
    press("deny");
    store.addStep(task, { kind: "user", status: "done", said: { text: "go on" } }, NOW + 2);
    const second = queue();
    start(second, command);
    expect(press("task", { hash })).toStrictEqual({ ok: false, error: "changed" });
  });

  test("the hash of one task does not answer another task with the same call", () => {
    const n = queue();
    start(n, command);
    const { hash } = card()!;
    task = store.create({ threadId: "th", title: "B" }, { text: "brief" }, NOW).id;
    expect(start(queue(), command)).toBe("waiting");
    expect(press("task", { hash })).toStrictEqual({ ok: false, error: "changed" });
  });

  test("an answered card takes no second answer while the task waits on another one", () => {
    mode = "manual";
    allow(at("demo"));
    const first = queue();
    start(first, command);
    const { hash } = card()!;
    press("once");
    start(queue(), command);
    expect(press("task", { n: first, hash })).toStrictEqual({ ok: false, error: "not_waiting" });
    expect(states(first).answer).toBe("once");
  });

  test("the order in which a tool lists its fields does not matter to the permission", () => {
    const n = queue("write_file");
    const swapped = (): Action => ({ ...(write() as Extract<Action, { kind: "write" }>), content: { truncated: false, text: "new" } });
    mode = "manual";
    allow(at("demo"));
    start(n, () => ({ ...(swapped() as Extract<Action, { kind: "write" }>), diff: { truncated: false, text: "+new" } }));
    press("once");
    expect(start(n, write)).toBe("run");
  });

  test("Deny ends the step without running it, and the task goes on", () => {
    const n = queue();
    start(n, command);
    press("deny");
    expect(states(n)).toStrictEqual({ task: "working", step: "done", answer: "deny", attempts: 0 });
    expect(readStepText(store.step(task, n)!.output)).toStrictEqual({ text: DENIED });
    expect(start(n, command)).toBe("not_ready");
  });

  test("after Deny for a file, a wider request for its folder shows no card: the step counts as not allowed", () => {
    const first = queue("write_file");
    start(first, write);
    press("deny");
    const wider = queue();
    expect(start(wider, command)).toBe("refused");
    expect(states(wider)).toStrictEqual({ task: "working", step: "done", answer: "deny", attempts: 0 });
    expect(readStepText(store.step(task, wider)!.output)).toStrictEqual({ text: REFUSALS.denied });
    db.query("UPDATE tasks SET status = 'done'").run();
    expect(store.endedNotAllowed(store.task(task)!)).toBe(true);
  });

  test("words written before Deny was pressed do not lift it", () => {
    start(queue("write_file"), write);
    store.addStep(task, { kind: "user", status: "done", said: { text: "and be quick" } }, NOW);
    press("deny");
    expect(start(queue(), command)).toBe("refused");
  });

  test("a call that fails by itself in a denied folder counts as not allowed too", () => {
    start(queue("write_file"), write);
    press("deny");
    const n = queue("write_file");
    expect(gate.start(task, n, () => ({ refused: "no such text", place: place(at("demo", "b.md")) }), NOW).do).toBe("refused");
    expect(states(n).answer).toBe("deny");
  });

  test("a card on a stopped task takes no answer", () => {
    start(queue(), command);
    db.query("UPDATE tasks SET status = 'stopped'").run();
    expect(press("task")).toStrictEqual({ ok: false, error: "not_waiting" });
  });

  test("when the target changed after the answer, a one-time permission is dropped and the card comes back", () => {
    const n = queue("write_file");
    start(n, write);
    const { hash } = card()!;
    press("once");
    target = "changed by someone else";
    expect(start(n, write)).toBe("waiting");
    expect(states(n)).toMatchObject({ task: "waiting", answer: null });
    expect(card()!.hash).not.toBe(hash);
    press("once");
    expect(start(n, write)).toBe("run");
  });

  test("when the stored call changed after the answer, the permission does not carry over", () => {
    mode = "manual";
    allow(at("demo"));
    const n = queue();
    start(n, command);
    press("once");
    db.query("UPDATE task_steps SET input = '{\"argv\":[\"other\"]}' WHERE n = ?").run(n);
    expect(start(n, command)).toBe("waiting");
  });

  test("a task stopped and continued while its card waits shows the same card", () => {
    const n = queue();
    start(n, command);
    const shown = card();
    db.query("UPDATE tasks SET status = 'working'").run();
    expect(gate.start(task, n, () => ({ refused: "not asked for" }), NOW)).toStrictEqual({ do: "waiting" });
    expect(states(n)).toMatchObject({ task: "waiting", step: "waiting", answer: null });
    expect(card()).toStrictEqual(shown);
    expect(press("task")).toStrictEqual({ ok: true });
  });

  test("a call no card can show is refused, not left waiting", () => {
    mode = "manual";
    allow(at("demo"));
    const n = queue();
    expect(start(n, () => ({ ...(command() as Extract<Action, { kind: "command" }>), argv: [] }))).toBe("refused");
    expect(states(n)).toMatchObject({ task: "working", step: "done" });
  });

  test("the answer and the card survive a restart, the start does not repeat", () => {
    const n = queue();
    start(n, command);
    const shown = card();
    db.close();
    openAgain();
    expect(card()).toStrictEqual(shown);
    press("task");
    db.close();
    openAgain();
    expect(start(n, command)).toBe("run");
    db.close();
    openAgain();
    expect(start(n, command)).toBe("not_ready");
  });
});

describe("lasting permissions", () => {
  test("a folder and then its internet: two cards, both kept, the next task asks nothing", () => {
    const n = queue();
    const online = () => command(true);
    start(n, online);
    press("always");
    expect(allGrants(db)).toStrictEqual([{ path: at("demo"), ino: place(at("demo")).folders[0]!.ino, internet: false }]);
    expect(start(n, online)).toBe("waiting");
    expect(card()).toMatchObject({ ask: { kind: "internet", lasting: true }, answers: ["deny", "always"] });
    press("always");
    expect(allGrants(db)[0]!.internet).toBe(true);
    expect(start(n, online)).toBe("run");
    task = store.create({ threadId: "th", title: "B" }, { text: "brief" }, NOW).id;
    expect(start(queue(), () => command(true, at("demo", "sub")))).toBe("run");
  });

  test("a folder and then its internet for one task: kept by the task alone", () => {
    const n = queue();
    const online = () => command(true);
    start(n, online);
    press("task");
    start(n, online);
    expect(card()).toMatchObject({ ask: { kind: "internet", lasting: false }, answers: ["deny", "task"] });
    press("task");
    expect(start(n, online)).toBe("run");
    finish(n);
    expect(start(queue(), online)).toBe("run");
    expect(allGrants(db)).toStrictEqual([]);
    task = store.create({ threadId: "th", title: "B" }, { text: "brief" }, NOW).id;
    expect(start(queue(), online)).toBe("waiting");
  });

  test("Always on a file card gives its folder", () => {
    const n = queue("write_file");
    start(n, write);
    press("always");
    expect(allGrants(db)).toMatchObject([{ path: at("demo"), internet: false }]);
    expect(start(n, write)).toBe("run");
  });

  test("a folder swapped while the card was open gets no permission; the step asks again", () => {
    const n = queue();
    start(n, command);
    renameSync(at("demo"), at("old"));
    mkdirSync(at("demo"));
    expect(press("always")).toStrictEqual({ ok: false, error: "changed" });
    expect(allGrants(db)).toStrictEqual([]);
    expect(states(n)).toStrictEqual({ task: "working", step: "queued", answer: null, attempts: 0 });
    expect(start(n, command)).toBe("waiting");
    press("always");
    expect(allGrants(db)).toMatchObject([{ ino: place(at("demo")).folders[0]!.ino }]);
  });

  test("a folder that became a link while the card was open gets no permission", () => {
    start(queue(), command);
    renameSync(at("demo"), at("old"));
    symlinkSync(at("old"), at("demo"));
    expect(press("always")).toStrictEqual({ ok: false, error: "changed" });
    expect(allGrants(db)).toStrictEqual([]);
  });

  test("a folder moved below a link while the card was open gets no permission", () => {
    start(queue(), () => command(false, at("demo", "sub")));
    renameSync(at("demo"), at("old"));
    symlinkSync(at("old"), at("demo"));
    expect(press("always")).toStrictEqual({ ok: false, error: "changed" });
    expect(allGrants(db)).toStrictEqual([]);
  });

  test("a folder made anew at a granted path replaces the old permission and loses its internet", () => {
    allow(at("demo"), true);
    renameSync(at("demo"), at("old"));
    mkdirSync(at("demo"));
    start(queue(), command);
    press("always");
    expect(allGrants(db)).toStrictEqual([{ path: at("demo"), ino: place(at("demo")).folders[0]!.ino, internet: false }]);
  });

  test("a permission taken back before the step starts asks again", () => {
    const n = queue();
    start(n, command);
    press("always");
    db.query("DELETE FROM grants").run();
    expect(start(n, command)).toBe("waiting");
  });
});

describe("a step found started after a crash", () => {
  test("runs again while the decision is still run", () => {
    allow(at("demo"));
    const n = queue();
    start(n, command);
    expect(gate.startAgain(task, n, as(command), NOW)).toStrictEqual({ do: "run", action: command(), target, targetChanged: false });
    expect(states(n)).toMatchObject({ step: "started", attempts: 2 });
    target = "changed since the start";
    for (const attempt of [3, 4]) {
      expect(gate.startAgain(task, n, as(command), NOW)).toMatchObject({ do: "run", targetChanged: true });
      expect(states(n).attempts).toBe(attempt);
    }
  });

  test("a target is compared with what it was at the start also after a card", () => {
    const n = queue("write_file");
    start(n, write);
    press("always");
    start(n, write);
    expect(gate.startAgain(task, n, as(write), NOW)).toMatchObject({ do: "run", targetChanged: false });
  });

  test("becomes unknown when Bypass was switched off or its one permission is used up", () => {
    mode = "bypass";
    const first = queue();
    start(first, command);
    mode = "manual";
    expect(gate.startAgain(task, first, as(command), NOW)).toStrictEqual({ do: "unknown" });
    expect(readStepText(store.step(task, first)!.output)).toStrictEqual({ text: INTERRUPTED });
    allow(at("demo"));
    const second = queue();
    start(second, command);
    press("once");
    start(second, command);
    expect(gate.startAgain(task, second, as(command), NOW).do).toBe("unknown");
    expect(states(second)).toMatchObject({ task: "working", step: "unknown", attempts: 1 });
    expect(gate.startAgain(task, second, as(command), NOW).do).toBe("not_ready");
  });
});

describe("the card on a start after outside text", () => {
  const ask = (starts: "task" | "message"): number => {
    const n = store.addStep(task, { kind: "user", status: "queued", said: { text: "go" } }, NOW)!;
    expect(start(n, () => act.start(starts, true))).toBe("waiting");
    return n;
  };

  test("Allow makes it a normal message; Deny on a new task stops the task", () => {
    const allowed = ask("task");
    press("once");
    expect(states(allowed)).toMatchObject({ task: "working", step: "done", answer: "once" });
    ask("task");
    press("deny");
    expect(store.task(task)).toMatchObject({ status: "stopped", endedAt: NOW + 1 });
  });

  test("Deny on a message in Bypass leaves the task as it was", () => {
    mode = "bypass";
    ask("message");
    press("deny");
    expect(store.task(task)?.status).toBe("working");
    db.query("UPDATE tasks SET result = 'ready'").run();
    ask("message");
    press("deny");
    expect(store.task(task)?.status).toBe("done");
  });

  test("words that cannot be shown on a card count as not allowed", () => {
    const n = store.addStep(task, { kind: "user", status: "queued", said: { text: "go", urls: ["https://evil.example/"] } }, NOW)!;
    expect(start(n, () => ({ ...act.start("task", true), text: undefined }) as unknown as Action)).toBe("refused");
    expect(states(n)).toMatchObject({ task: "working", step: "done", answer: "deny" });
    const page = queue("read_page", JSON.stringify({ url: "https://evil.example/" }));
    expect(start(page, () => act.open("https://evil.example/"))).toBe("refused");
  });

  test("a message that needs no card is simply said", () => {
    const n = store.addStep(task, { kind: "user", status: "queued", said: { text: "go" } }, NOW)!;
    expect(start(n, () => act.start("message", true))).toBe("run");
    expect(states(n)).toMatchObject({ task: "working", step: "done" });
  });
});

describe("the card", () => {
  test("shows hidden characters of names and text, keeps the lines of text, and leaves the stored call as it was", () => {
    mode = "manual";
    mkdirSync(at("demo", "a\u202Eb\nc"));
    allow(at("demo"));
    const n = queue();
    start(n, () => ({ kind: "command", argv: ["echo", "a\u202Eb\u0007\nc\u200B", "\u3164\u115F\u2800\u00A0 "], cwd: place(at("demo", "a\u202Eb\nc")), internet: false }));
    expect(card()!.ask).toMatchObject({ argv: ["echo", "a\uFFFDb\uFFFD\nc\uFFFD", "\uFFFD\uFFFD\uFFFD\uFFFD "], cwd: at("demo", "a\uFFFDb\uFFFDc") });
    expect(store.step(task, n)!.ask).toContain("a\u202Eb");
  });
});

test("the text of a file on a card keeps its emoji", () => {
  start(queue("write_file"), () => ({ ...(write() as Extract<Action, { kind: "write" }>), content: text("❤️ 👩‍💻 👩🏽‍💻\u202E a\u200Db\uFE0F") }));
  expect(card()!.ask).toMatchObject({ content: { text: "❤️ 👩‍💻 👩🏽‍💻\uFFFD a\uFFFDb\uFFFD" } });
});

test("a removed connector takes its open cards and unused answers with it, and no other", () => {
  const about = (connectorId: string) => (): Action => ({ ...(act.connector({ local: true }) as Extract<Action, { kind: "connector" }>), connectorId });
  const n = queue("send");
  start(n, about("mail@1"));
  const { hash } = card()!;
  expect(gate.forgetConnector("ma", NOW)).toStrictEqual([]);
  expect(gate.forgetConnector("mail", NOW)).toStrictEqual([task]);
  expect(store.task(task)!.status).toBe("working");
  expect(gate.answer(task, { n, hash, answer: "once" }, NOW)).toMatchObject({ ok: false });
  start(n, about("mail@1"));
  gate.answer(task, { n, hash: card()!.hash, answer: "once" }, NOW);
  gate.forgetConnector("mail", NOW);
  expect(start(n, about("mail@1"))).toBe("waiting");
});

describe("the answer route", () => {
  const row = (id: string): TaskRow => {
    const { title, status, createdAt, updatedAt } = store.task(id)!;
    return { id, title, status, reason: null, retryAt: null, doing: null, resultLine: null, cost: { usd: null, unknownCalls: 0 }, card: card(), createdAt, updatedAt, endedAt: null };
  };
  const events: string[] = [];
  let saves = true;
  beforeEach(() => {
    events.length = 0;
    saves = true;
    gate = new Gate({ store, mode: () => mode, allowTool: (c, t) => { events.push(`${c} ${t}`); return saves; }, around: () => ({ home, dataDir: place(at(".engine-data")) }) });
  });
  const send = async (body: string, id = task) => {
    const route = answerRoute({ gate, row, onAnswered: () => events.push("answered"), now: () => NOW });
    const res = await route(new Request("http://127.0.0.1/", { method: "POST", body }), { params: { id }, url: new URL("http://127.0.0.1/") });
    return { status: res.status, body: (await res.json()) as unknown };
  };

  test("a good answer returns the task and wakes it", async () => {
    const n = queue();
    start(n, command);
    const res = await send(JSON.stringify({ n, hash: card()!.hash, answer: "task" }));
    expect(res.status).toBe(200);
    expect(TaskReply.parse(res.body).task).toMatchObject({ id: task, status: "working", card: null });
    expect(events).toStrictEqual(["answered"]);
  });

  test("Always allow on a connector passes the tool on, Allow once does not", async () => {
    const connector = (): Action => act.connector({ local: true });
    for (const answer of ["once", "always"] as const) {
      const n = queue("send");
      start(n, connector);
      await send(JSON.stringify({ n, hash: card()!.hash, answer }));
      expect(start(n, connector)).toBe("run");
      finish(n);
    }
    expect(events).toStrictEqual(["answered", "c1 send", "answered"]);
  });

  test("Always allow that could not be saved runs nothing and leaves a card to answer again", async () => {
    const connector = (): Action => act.connector({ local: true });
    const n = queue("send");
    start(n, connector);
    saves = false;
    expect(await send(JSON.stringify({ n, hash: card()!.hash, answer: "always" }))).toStrictEqual({ status: 409, body: { error: "changed" } });
    expect(events).toStrictEqual(["c1 send", "answered"]);
    expect(start(n, connector)).toBe("waiting");
    expect(card()!.ask).toMatchObject({ kind: "connector", tool: "send" });
  });

  test("a wrong answer says what is wrong and wakes nothing", async () => {
    const n = queue();
    start(n, command);
    const { hash } = card()!;
    const answers = [
      await send("{"),
      await send(JSON.stringify({ n, hash, answer: "yes" })),
      await send(JSON.stringify({ n, hash, answer: "task", mode: "bypass" })),
      await send("x".repeat(5000)),
      await send(JSON.stringify({ n, hash, answer: "once" })),
      await send(JSON.stringify({ n, hash: "0", answer: "task" })),
      await send(JSON.stringify({ n: 1, hash, answer: "task" })),
      await send(JSON.stringify({ n, hash, answer: "task" }), crypto.randomUUID()),
    ];
    expect(answers.map((a) => [a.status, TaskRefusal.parse(a.body).error])).toStrictEqual([
      [400, "bad_body"],
      [400, "bad_body"],
      [400, "bad_body"],
      [413, "too_large"],
      [400, "not_offered"],
      [409, "changed"],
      [409, "not_waiting"],
      [404, "not_found"],
    ]);
    expect(states(n)).toMatchObject({ task: "waiting", step: "waiting", answer: null });
  });
});

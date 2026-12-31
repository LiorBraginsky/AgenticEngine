import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskReply, TaskViewReply, type TaskAnswer, type TaskCard, type TaskMode } from "@agentic/contracts";
import { openDb, openSandbox, serve, type Database, type SandboxOpened } from "@agentic/kernel";
import type { ModelClient } from "../models/index.js";
import { openDoor, unused, type Ran } from "./command-fixtures.js";
import { DENIED } from "./gate.js";
import { BypassDoor } from "./bypass-door.js";
import { commandTool, type CommandToolDeps } from "./command-tool.js";
import { createTasks, type Tasks } from "./feature.js";
import { gitIdentity, toolFoldersOf } from "./person-tools.js";
import { freePort, TaskServers } from "./task-servers.js";
import { TaskWork, type Job } from "./task-work.js";
import { TaskStore, type TaskStep } from "./store.js";
import { readStepText } from "./texts.js";

let home: string;
let data: string;
let demo: string;
let db: Database;
let store: TaskStore;
let mode: TaskMode;
let tasks: Tasks;
let ran: Ran[];
let door: SandboxOpened;
let calls: unknown[];
let beforeResult: (() => Promise<unknown>)[];
const children: Bun.Subprocess[] = [];

const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const client: ModelClient = {
  ref: { provider: "fake", model: "m" },
  capabilities: { tools: true, streaming: true, promptCaching: false },
  async *stream() {
    const input = calls.shift();
    if (input === undefined) await beforeResult.shift()?.();
    if (input === undefined) yield { type: "text", delta: "the result" };
    else yield { type: "tool_call", call: { id: crypto.randomUUID(), name: "run_command", input } };
    yield { type: "done", stopReason: input === undefined ? "end" : "tool_use", usage };
  },
};

function engine(): Tasks {
  return createTasks({
    ...unused,
    db,
    home,
    dataDir: data,
    mode: () => mode,
    saveMode: (next) => ((mode = next), true),
    model: () => client,
    knowsModel: () => false,
    spent: () => ({ usd: 0, unknown: 0 }),
    openSandbox: () => Promise.resolve(door),
    proactivity: () => ({ offer: () => Promise.resolve({ accepted: false }) }) as never,
  })!;
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "task-commands-")));
  data = join(home, ".engine");
  demo = join(home, "demo");
  for (const folder of [data, join(demo, "sub")]) mkdirSync(folder, { recursive: true });
  db = openDb(join(home, "tasks.sqlite"));
  mode = "auto";
  ran = [];
  calls = [];
  beforeResult = [];
  door = { ok: true, sandbox: openDoor(ran) };
  tasks = engine();
  store = TaskStore.open(db)!;
});
afterEach(async () => {
  await tasks.stop();
  for (const c of children.splice(0)) {
    c.kill("SIGKILL");
    await c.exited;
  }
  db.close();
  rmSync(home, { recursive: true, force: true });
});

async function until<T>(what: string, look: () => T | undefined | false): Promise<T> {
  const end = Date.now() + 10_000;
  for (;;) {
    const found = look();
    if (found !== undefined && found !== false) return found;
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await Bun.sleep(5);
  }
}

const allow = (folder: string, internet = false): unknown =>
  db.query("INSERT INTO grants (id, path, ino, internet, created_at) VALUES (?, ?, ?, ?, 0)").run(folder, folder, statSync(folder).ino, internet ? 1 : 0);

function begin(...inputs: unknown[]): string {
  calls = inputs;
  const { id } = store.create({ threadId: "th", title: "T" }, { text: "work in demo" }, 1);
  tasks.start();
  return id;
}

const ended = (id: string) => until("the task to end", () => ["done", "failed"].includes(store.task(id)!.status) && store.task(id)!);
const outputs = (id: string): string[] => store.steps(id).flatMap((s) => (s.kind === "tool" ? [readStepText(s.output)?.text ?? s.status] : []));
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function cardOf(id: string): Promise<TaskCard> {
  await until("a card", () => store.task(id)!.status === "waiting");
  return TaskViewReply.parse(await (await call("tasks.view", id)).json()).task.card!;
}
const call = async (route: "tasks.view" | "tasks.answer" | "tasks.stop" | "tasks.continue" | "tasks.message", id: string, body: unknown = {}): Promise<Response> => {
  const handle = tasks.routes.routes[route];
  if (typeof handle !== "function") throw new Error("not a plain handler");
  const request = new Request("http://127.0.0.1/", { method: "POST", body: JSON.stringify(body) });
  return handle(request, { params: { id }, url: new URL("http://127.0.0.1/") });
};
async function press(id: string, answer: TaskAnswer): Promise<TaskCard["ask"]> {
  const { n, hash, ask } = await cardOf(id);
  TaskReply.parse(await (await call("tasks.answer", id, { n, hash, answer })).json());
  return ask;
}

const byMode = (): Pick<CommandToolDeps, "mode" | "bypass"> => ({ mode: () => mode, bypass: new BypassDoor({ mode: () => mode, home, toolFolders: () => [] }) });

const numberIn = (file: string): number | undefined => (existsSync(file) ? Number(readFileSync(file, "utf8")) || undefined : undefined);
const sh = (script: string): string[] => ["/bin/sh", "-c", script];
const portIn = (said: string): number => Number(/^Running on port (\d+)\./.exec(said)?.[1]);
const wait = { argv: sh("touch waiting; while [ ! -e go ]; do sleep 0.05; done"), cwd: "~/demo" };
const answer = (port: number): Promise<string | undefined> => fetch(`http://127.0.0.1:${port}/`).then((r) => r.text(), () => undefined);
const untilWaiting = (): Promise<boolean> => until("the next command", () => existsSync(join(demo, "waiting")));

describe("a command in an allowed folder", () => {
  test("runs with its arguments as they are, changes the folder, and its end and words reach the model", async () => {
    allow(demo);
    const id = begin({ argv: ["/bin/echo", "a b", "$(id)", ";"], cwd: "~/demo" }, { argv: sh("echo made > made; echo wrong >&2; exit 3"), cwd: join(demo, "sub") });
    expect((await ended(id)).status).toBe("done");
    expect(outputs(id)).toStrictEqual(["Exit code 0.\na b $(id) ;\n", "Exit code 3.\nwrong\n"]);
    expect(readFileSync(join(demo, "sub", "made"), "utf8")).toBe("made\n");
    expect(ran.map((r) => [r.options.work, r.options.cwd, r.options.internet])).toStrictEqual([[demo, demo, false], [demo, join(demo, "sub"), false]]);
  });

  test("has a home and a temporary folder of its own in Engine's folder, gone after it, with the person's name for git and nothing else", async () => {
    allow(demo);
    writeFileSync(join(home, ".gitconfig"), '[user]\n\tname = Someone # me\n\temail = "s@example.com"\n[credential]\n\thelper = store\n');
    const id = begin({ argv: sh('cat "$HOME/.gitconfig"; echo x > "$TMPDIR/x"; ls -ld "$HOME" | cut -c1-10'), cwd: demo });
    await ended(id);
    expect(outputs(id)).toStrictEqual(['Exit code 0.\n[user]\n\tname = "Someone"\n\temail = "s@example.com"\ndrwx------\n']);
    expect([ran[0]!.options.home, ran[0]!.options.tmp]).toStrictEqual(["home", "tmp"].map((name) => join(data, "task-work", id, "3", name)));
    expect(existsSync(join(data, "task-work", id, "3"))).toBe(false);
  });

  test("a folder that is not allowed asks for the folder first, and nothing runs after a no", async () => {
    const id = begin({ argv: ["/bin/echo", "x"], cwd: demo });
    expect(await press(id, "deny")).toStrictEqual({ kind: "folder", path: demo, cloud: false });
    await ended(id);
    expect(ran).toStrictEqual([]);
  });

  test("without cwd it runs in the one folder this task was given", async () => {
    const id = begin({ argv: ["/bin/pwd"] }, { argv: ["/bin/pwd"], cwd: demo }, { argv: ["/bin/pwd"] });
    expect((await press(id, "task")).kind).toBe("folder");
    await ended(id);
    expect(outputs(id)).toStrictEqual(["Say in cwd which folder to work in, with its full path.", `Exit code 0.\n${demo}\n`, `Exit code 0.\n${demo}\n`]);
  });

  test("a folder allowed for the task stays allowed after Stop and Continue, and is asked about again after the result", async () => {
    const id = begin({ argv: ["/bin/pwd"], cwd: demo }, wait);
    expect((await press(id, "task")).kind).toBe("folder");
    await untilWaiting();
    await call("tasks.stop", id);
    writeFileSync(join(demo, "go"), "");
    calls = [{ argv: ["/bin/pwd"], cwd: demo }];
    await call("tasks.continue", id);
    expect((await ended(id)).status).toBe("done");
    expect(outputs(id).at(-1)).toBe(`Exit code 0.\n${demo}\n`);

    calls = [{ argv: ["/bin/pwd"], cwd: demo }];
    await call("tasks.message", id, { text: "once more" });
    expect(await press(id, "deny")).toStrictEqual({ kind: "folder", path: demo, cloud: false });
    await ended(id);
    expect(outputs(id).at(-1)).toBe(DENIED);
  });

  test("a message during the last answer keeps the task at work, and its folder stays allowed", async () => {
    const id = begin({ argv: ["/bin/pwd"], cwd: demo });
    beforeResult = [
      async () => {
        await call("tasks.message", id, { text: "also this" });
        calls = [{ argv: ["/bin/pwd"], cwd: demo }];
        const sent = store.steps(id).at(-1)!.createdAt;
        await until("the next millisecond", () => Date.now() > sent);
      },
    ];
    expect((await press(id, "task")).kind).toBe("folder");
    await ended(id);
    expect(outputs(id)).toStrictEqual([`Exit code 0.\n${demo}\n`, `Exit code 0.\n${demo}\n`]);
  });

  test("the internet opens only for a command that asks for it, after one question per folder", async () => {
    allow(demo);
    const one = { argv: ["/bin/echo"], cwd: demo };
    const id = begin(one, { ...one, internet: true }, { ...one, internet: true }, one);
    expect(await press(id, "always")).toStrictEqual({ kind: "internet", folder: demo, lasting: true });
    await ended(id);
    expect(ran.map((r) => r.options.internet)).toStrictEqual([false, true, true, false]);
  });

  test("a no to the internet runs nothing", async () => {
    allow(demo);
    const id = begin({ argv: ["/bin/echo"], cwd: demo, internet: true });
    await press(id, "deny");
    await ended(id);
    expect(ran).toStrictEqual([]);
  });

  test("in Manual every command shows itself first", async () => {
    allow(demo);
    mode = "manual";
    const id = begin({ argv: ["/bin/echo", "hi"], cwd: demo, internet: true });
    expect(await press(id, "once")).toStrictEqual({ kind: "command", argv: ["/bin/echo", "hi"], folder: demo, cwd: demo, internet: true });
    await ended(id);
    expect(ran.map((r) => r.options.internet)).toStrictEqual([true]);
  });
});

describe("a command that does not end well", () => {
  test("a sandbox that did not pass its test refuses every command with the reason, asks nothing and runs nothing", async () => {
    door = { ok: false, problem: "reaches_engine" };
    const id = begin({ argv: ["/bin/echo"], cwd: demo });
    await ended(id);
    expect(outputs(id)).toStrictEqual([expect.stringContaining("Commands are off: the sandbox let a test command reach Engine.")]);
  });

  test("a sandbox that broke later is told apart from a command that failed with the same code", async () => {
    allow(demo);
    const id = begin({ argv: sh("exit 71"), cwd: demo });
    await ended(id);
    expect(outputs(id)).toStrictEqual(["Exit code 71.\nIt wrote nothing."]);
    door = { ok: true, sandbox: openDoor(ran, () => sh("exit 65")) };
    await tasks.stop();
    tasks = engine();
    const later = begin({ argv: ["/bin/echo", "x"], cwd: demo });
    await ended(later);
    expect(outputs(later)).toStrictEqual([expect.stringContaining("The sandbox does not work now")]);
  });

  test("Stop ends the command with its children, and Continue does not repeat it", async () => {
    allow(demo);
    const id = begin({ argv: sh("echo run >> runs; sleep 60 & echo $! > child; wait"), cwd: demo });
    const child = await until("the command's child", () => numberIn(join(demo, "child")));
    expect((await call("tasks.stop", id)).status).toBe(200);
    await until("the child to end", () => !alive(child));
    expect((await call("tasks.continue", id)).status).toBe(200);
    await ended(id);
    expect(store.step(id, 3)!.status).toBe("unknown");
    expect(readFileSync(join(demo, "runs"), "utf8")).toBe("run\n");
  });

  test.each(["auto", "bypass"])("Engine killed in the middle of a command in %s: the next start, in Auto, stops it, tells the model, and does not repeat it", async (was) => {
    allow(demo);
    const { id } = store.create({ threadId: "th", title: "T" }, { text: "work" }, 1);
    const input = JSON.stringify({ argv: sh("echo run >> runs; echo $$ > leader; sleep 60 & wait"), cwd: demo });
    store.addStep(id, { kind: "model", status: "done", output: "" }, 1);
    store.addStep(id, { kind: "tool", status: "queued", name: "run_command", callId: "c", input }, 1);
    const script = join(home, "child.ts");
    const from = (file: string): string => JSON.stringify(join(import.meta.dir, file));
    writeFileSync(
      script,
      `import { openDb } from ${JSON.stringify(Bun.resolveSync("@agentic/kernel", import.meta.dir))};
import { createTasks } from ${from("feature.ts")};
import { openDoor, unused } from ${from("command-fixtures.ts")};
const [home, dataDir] = process.argv.slice(-2);
createTasks({ ...unused, db: openDb(home + "/tasks.sqlite"), home, dataDir, mode: () => ${JSON.stringify(was)}, model: () => undefined, openSandbox: async () => ({ ok: true, sandbox: openDoor() }) }).start();
`,
    );
    const first = Bun.spawn([process.execPath, script, home, data], { stdout: "ignore", stderr: "inherit" });
    children.push(first);
    const mark = join(data, "task-work", id, "3", "run.json");
    const leader = await until("the command's number on disk", () => existsSync(mark) && numberIn(join(demo, "leader")));
    expect(JSON.parse(readFileSync(mark, "utf8"))).toStrictEqual({ leader, startedAt: expect.any(String) });
    expect(statSync(mark).mode & 0o777).toBe(0o600);
    first.kill("SIGKILL");
    await first.exited;
    expect(alive(leader)).toBe(true);

    tasks.start();
    await ended(id);
    expect(alive(leader)).toBe(false);
    expect(existsSync(join(data, "task-work"))).toBe(false);
    expect([store.step(id, 3)!.status, ran]).toStrictEqual(["unknown", []]);
    expect(readFileSync(join(demo, "runs"), "utf8")).toBe("run\n");
  }, 30_000);

  test("a saved number that cannot be read does not keep the folder or stop the start", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      mkdirSync(join(data, "task-work", "t", "1"), { recursive: true });
      writeFileSync(join(data, "task-work", "t", "1", "run.json"), '{"leader":"1"}');
      await new TaskWork(data, () => "").clean();
      expect(existsSync(join(data, "task-work"))).toBe(false);
    } finally {
      log.mockRestore();
    }
  });
});

describe("a server that keeps running", () => {
  test("in Manual its card says that it keeps running, and one yes does not cover the same command shown without it", async () => {
    mode = "manual";
    const id = begin({ argv: ["/bin/echo", "hi"], cwd: demo, keepRunning: true }, { argv: ["/bin/echo", "hi"], cwd: demo });
    expect(await press(id, "once")).toStrictEqual({ kind: "command", argv: ["/bin/echo", "hi"], folder: demo, cwd: demo, internet: false, keepRunning: true });
    await until("the second card", () => store.steps(id).filter((s) => s.kind === "tool").length === 2 && store.task(id)!.status === "waiting");
    expect(await press(id, "once")).toStrictEqual({ kind: "command", argv: ["/bin/echo", "hi"], folder: demo, cwd: demo, internet: false });
    await ended(id);
    expect(ran.length).toBe(2);
  });

  const page = 'require("node:http").createServer((_, r) => r.end("hello")).listen(process.env.PORT, "127.0.0.1")';
  const server = (before = ""): unknown => ({ argv: [process.execPath, "-e", `${before}${page}`], cwd: demo, keepRunning: true });
  beforeEach(() => {
    allow(demo);
  });

  test("the task goes on while it answers, later commands may reach its port, and it ends with the task", async () => {
    const id = begin(server('console.log("up");'), wait);
    await untilWaiting();
    const port = portIn(outputs(id)[0]!);
    expect(outputs(id)[0]).toBe(`Running on port ${port}.\nhttp://localhost:${port} answers.\nup\n`);
    expect(await answer(port)).toBe("hello");
    expect(ran.map((r) => [r.options.port, r.options.internet])).toStrictEqual([[port, false], [port, false]]);
    writeFileSync(join(demo, "go"), "");
    await ended(id);
    await until("its folder to go", () => !existsSync(join(data, "task-work", id, "3")));
    expect(await answer(port)).toBeUndefined();
    const { steps } = TaskViewReply.parse(await (await call("tasks.view", id)).json());
    expect(steps.map((s) => s.notDone)).not.toContain("refused");
  }, 15_000);

  test("Stop ends it, and so does closing Engine", async () => {
    const id = begin(server(), wait);
    await untilWaiting();
    expect((await call("tasks.stop", id)).status).toBe(200);
    await until("its folder to go", () => !existsSync(join(data, "task-work", id, "3")));
    expect(await answer(portIn(outputs(id)[0]!))).toBeUndefined();

    rmSync(join(demo, "waiting"));
    const later = begin(server(), wait);
    await untilWaiting();
    await tasks.stop();
    expect(await answer(portIn(outputs(later)[0]!))).toBeUndefined();
  }, 15_000);

  test("Stop before it answers ends it too", async () => {
    const id = begin({ argv: sh("echo $$ > pid; sleep 60"), cwd: demo, keepRunning: true });
    const pid = await until("the program", () => numberIn(join(demo, "pid")));
    await call("tasks.stop", id);
    await until("the program to end", () => !alive(pid));
  });

  test("a second one takes the place of the first, and a task has no port of another task", async () => {
    const id = begin(server(), server(), wait);
    await untilWaiting();
    const [first, second] = outputs(id).map(portIn) as [number, number];
    expect([await answer(first), await answer(second)]).toStrictEqual([undefined, "hello"]);
    const other = begin({ argv: ["/bin/echo"], cwd: demo });
    await ended(other);
    expect(ran.at(-1)!.options.port).toBeUndefined();
  }, 15_000);

  test("one that ends at once tells how, and leaves nothing", async () => {
    const id = begin({ argv: sh("echo no such script; exit 4"), cwd: demo, keepRunning: true }, { argv: ["/bin/echo"], cwd: demo });
    await ended(id);
    expect(outputs(id)[0]).toBe("Exit code 4.\nno such script\n");
    expect(ran[1]!.options.port).toBeUndefined();
    expect(existsSync(join(data, "task-work", id, "3"))).toBe(false);
  });

  test("one that ends while its number is being saved tells how it ended", async () => {
    const quiet = (): ReadableStream => new ReadableStream({ start: (c) => c.close() });
    const child = { pid: 1, exited: Promise.resolve(4), signalCode: null, stdout: quiet(), stderr: quiet() };
    door = { ok: true, sandbox: { runSandboxed: () => ({ ok: true, group: { process: child, stop: () => Promise.resolve(true) } as never }) } };
    class SlowToMark extends TaskWork {
      override make(taskId: string, n: number, identity: string): Job {
        const job = super.make(taskId, n, identity);
        const mark = async (): Promise<void> => {
          await new Promise((resolve) => setImmediate(resolve));
          writeFileSync(join(job.home, "..", "run.json"), "{}");
        };
        return { ...job, mark };
      }
    }
    const { id } = store.create({ threadId: "th", title: "T" }, { text: "work" }, 1);
    const n = store.addStep(id, { kind: "tool", status: "queued", name: "run_command", callId: "c", input: JSON.stringify({ argv: ["/bin/echo"], cwd: demo, keepRunning: true }) }, 1)!;
    const tool = commandTool(door, { store, home, work: new SlowToMark(data, () => ""), servers: new TaskServers(), ...byMode(), toolFolders: () => [] });
    const prepared = await tool.prepare(store.step(id, n)!);
    if ("refused" in prepared) throw new Error(prepared.refused);
    const { text } = await tool.run(store.step(id, n)!, { ...prepared, maxChars: 1_000, signal: new AbortController().signal });
    expect(text).toBe("Exit code 4.\nIt wrote nothing.");
    expect(existsSync(join(data, "task-work", id, String(n)))).toBe(false);
  });

  test("one that does not listen on the given port keeps running and says so, silent or not", async () => {
    const servers = new TaskServers();
    const { id } = store.create({ threadId: "th", title: "T" }, { text: "work" }, 1);
    const n = store.addStep(id, { kind: "tool", status: "queued", name: "run_command", callId: "c", input: JSON.stringify({ argv: sh("sleep 60"), cwd: demo, keepRunning: true }) }, 1)!;
    const tool = commandTool(door, { store, home, work: new TaskWork(data, () => ""), servers, ...byMode(), toolFolders: () => [], silentMs: 50, answerMs: 400 });
    const prepared = await tool.prepare(store.step(id, n)!);
    if ("refused" in prepared) throw new Error(prepared.refused);
    const { text } = await tool.run(store.step(id, n)!, { ...prepared, maxChars: 1_000, signal: new AbortController().signal });
    expect(text).toMatch(/^Running on port \d+\.\nNothing answers on this port yet\./);
    expect(servers.portOf(id)).toBe(portIn(text));
    await servers.stopAll();
    expect([servers.portOf(id), existsSync(join(data, "task-work", id, String(n)))]).toStrictEqual([undefined, false]);
  });
});

describe("Bypass", () => {
  test("a command runs as the person, without the sandbox and without a card, and gets no secret of Engine", async () => {
    process.env["AGENTIC_TEST_SECRET"] = "not for tasks";
    try {
      mode = "bypass";
      door = { ok: false, problem: "not_macos" };
      const id = begin({ argv: ["/usr/bin/env"], cwd: demo, internet: true });
      await ended(id);
      const names = outputs(id)[0]!.split("\n").slice(1, -1).map((line) => line.split("=")[0]);
      expect(names).toContain("HOME");
      expect(names.filter((name) => !["USER", "LOGNAME", "SHELL", "TMPDIR", "SSH_AUTH_SOCK", "LANG", "HOME", "PATH", "BUN_OPTIONS"].includes(name!))).toStrictEqual([]);
      expect(outputs(id)[0]).toContain(`\nHOME=${home}\n`);
      expect(ran).toStrictEqual([]);
    } finally {
      delete process.env["AGENTIC_TEST_SECRET"];
    }
  });

  test.each(["manual", "auto"] as const)("in %s a command goes through the sandbox only", async (now) => {
    mode = now;
    allow(demo);
    const id = begin({ argv: ["/bin/echo"], cwd: demo });
    if (now === "manual") await press(id, "once");
    await ended(id);
    expect(ran.length).toBe(1);
    expect(new BypassDoor({ mode: () => now, home, toolFolders: () => [] }).start(["/bin/echo"], demo)).toStrictEqual({ ok: false, why: "bypass_off" });
  });

  test("leaving it stops the command and the server that run without the sandbox, and the next command is asked about", async () => {
    mode = "bypass";
    const page = 'require("node:http").createServer((_, r) => r.end()).listen(process.env.PORT, "127.0.0.1")';
    const id = begin(
      { argv: [process.execPath, "-e", page], cwd: demo, keepRunning: true },
      { argv: sh("echo $$ > pid; sleep 60 & wait"), cwd: demo },
      { argv: ["/bin/echo"], cwd: demo },
    );
    const pid = await until("the command", () => numberIn(join(demo, "pid")));
    expect(readdirSync(join(data, "task-work", id)).sort()).toStrictEqual(["3", "5"]);
    mode = "auto";
    tasks.modeChanged();
    expect((await cardOf(id)).ask).toStrictEqual({ kind: "folder", path: demo, cloud: false });
    expect(alive(pid)).toBe(false);
    await until("the server to end", () => readdirSync(join(data, "task-work", id)).length === 0);
    expect(ran).toStrictEqual([]);
  }, 15_000);

  test("a no to a later message does not end the work of the message allowed before it, and the server ends with that work", async () => {
    mode = "bypass";
    const id = begin();
    await ended(id);
    const page = 'require("node:http").createServer((_, r) => r.end("hello")).listen(process.env.PORT, "127.0.0.1")';
    calls = [{ argv: [process.execPath, "-e", page], cwd: demo, keepRunning: true }, wait];
    const turn = { model: client, untrustedSeen: true, onlyOwnWords: false, said: "", used: new Set<string>(), threadId: "th" };
    const say = (text: string): unknown => tasks.tools.call("task_message", { task: id, text }, turn);
    await say("from a page");
    await press(id, "once");
    await untilWaiting();
    const port = portIn(outputs(id)[0]!);
    expect(await answer(port)).toBe("hello");
    await say("from another page");
    writeFileSync(join(demo, "go"), "");
    calls = [{ argv: ["/bin/echo", "still at work"], cwd: demo }];
    await press(id, "deny");
    await ended(id);
    expect(outputs(id).at(-1)).toBe("Exit code 0.\nstill at work\n");
    await until("the server to end", () => readdirSync(join(data, "task-work", id)).length === 0);
    expect(await answer(port)).toBeUndefined();
  }, 15_000);

  test("a command stopped while the person's git name is looked up never starts", async () => {
    mode = "bypass";
    const { id } = store.create({ threadId: "th", title: "T" }, { text: "work" }, 1);
    const n = store.addStep(id, { kind: "tool", status: "queued", name: "run_command", callId: "c", input: JSON.stringify({ argv: sh("echo x > ran"), cwd: demo }) }, 1)!;
    const stop = new AbortController();
    const slow = new TaskWork(data, async () => { stop.abort(); return ""; });
    const tool = commandTool(door, { store, home, work: slow, servers: new TaskServers(), ...byMode(), toolFolders: () => [] });
    const prepared = await tool.prepare(store.step(id, n)!);
    if ("refused" in prepared) throw new Error(prepared.refused);
    await tool.run(store.step(id, n)!, { ...prepared, maxChars: 1_000, signal: stop.signal });
    expect([ran, existsSync(join(demo, "ran"))]).toStrictEqual([[], false]);
  });

  test("a change between the decision and the start runs nothing, in either direction", async () => {
    allow(demo);
    const { id } = store.create({ threadId: "th", title: "T" }, { text: "work" }, 1);
    for (const [from, to] of [["bypass", "auto"], ["auto", "bypass"]] as const) {
      const n = store.addStep(id, { kind: "tool", status: "queued", name: "run_command", callId: from, input: JSON.stringify({ argv: sh("echo x > ran"), cwd: demo }) }, 1)!;
      const tool = commandTool(door, { store, home, work: new TaskWork(data, () => ""), servers: new TaskServers(), ...byMode(), toolFolders: () => [] });
      mode = from;
      const prepared = await tool.prepare(store.step(id, n)!);
      if ("refused" in prepared) throw new Error(prepared.refused);
      mode = to;
      const { text } = await tool.run(store.step(id, n)!, { ...prepared, maxChars: 1_000, signal: new AbortController().signal });
      expect(text).toStartWith("The person changed how tasks work just now");
    }
    expect([ran, existsSync(join(demo, "ran"))]).toStrictEqual([[], false]);
  });
});

test("a server gets a port where nothing answers, and still gets one when a proxy answers for every port", async () => {
  const other = serve({ port: 0, fetch: () => new Response("other") });
  try {
    const picks = [other.port!, 1];
    expect(await freePort(() => Promise.resolve(picks.shift()!))).toBe(1);
    expect(await freePort(() => Promise.resolve(other.port!))).toBe(other.port!);
  } finally {
    await other.stop(true);
  }
});

describe("the tool alone", () => {
  const use = async (argv: string[], silentMs = 60_000, maxChars = 10_000, now = Date.now): Promise<string> => {
    allow(demo);
    const { id } = store.create({ threadId: "th", title: "T" }, { text: "work" }, 1);
    const n = store.addStep(id, { kind: "tool", status: "queued", name: "run_command", callId: "c", input: JSON.stringify({ argv, cwd: demo }) }, 1)!;
    const step: TaskStep = store.step(id, n)!;
    const tool = commandTool(door, { store, home, work: new TaskWork(data, () => ""), servers: new TaskServers(), ...byMode(), toolFolders: () => [], silentMs, now });
    const prepared = await tool.prepare(step);
    if ("refused" in prepared) return prepared.refused;
    return (await tool.run(step, { ...prepared, maxChars, signal: new AbortController().signal })).text;
  };

  test("a silent command is stopped; one that keeps writing is not", async () => {
    expect(await use(sh("echo first; sleep 60"), 300)).toMatch(/^Stopped: it wrote nothing for \d+ minutes\.\nfirst\n$/);
    db.exec("DELETE FROM grants");
    expect(await use(sh("for i in 1 2 3 4 5; do echo $i; sleep 0.4; done"), 1_500)).toBe("Exit code 0.\n1\n2\n3\n4\n5\n");
  }, 15_000);

  test("the hours a Mac slept are no silence of the command; silence after it woke still stops it", async () => {
    const overnight = (): (() => number) => {
      const times = [0];
      return () => times.shift() ?? 8 * 3_600_000;
    };
    expect(await use(sh("sleep 1.5; echo built"), 1_000, 10_000, overnight())).toBe("Exit code 0.\nbuilt\n");
    db.exec("DELETE FROM grants");
    expect(await use(sh("sleep 60"), 300, 10_000, overnight())).toStartWith("Stopped: it wrote nothing for");
  }, 15_000);

  test("a command whose number cannot be saved is stopped and says so", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      door = { ok: true, sandbox: openDoor(ran, (argv) => (mkdirSync(join(ran.at(-1)!.options.home, "..", "run.json", "in the way"), { recursive: true }), argv)) };
      expect(await use(sh("sleep 60"))).toStartWith("Engine could not keep track of this command and stopped it");
      expect(existsSync(join(data, "task-work"))).toBe(true);
    } finally {
      log.mockRestore();
    }
  });

  test("a folder put in the place of the checked one gets no command", async () => {
    allow(demo);
    const { id } = store.create({ threadId: "th", title: "T" }, { text: "work" }, 1);
    const n = store.addStep(id, { kind: "tool", status: "queued", name: "run_command", callId: "c", input: JSON.stringify({ argv: ["/bin/echo"], cwd: demo }) }, 1)!;
    const tool = commandTool(door, { store, home, work: new TaskWork(data, () => ""), servers: new TaskServers(), ...byMode(), toolFolders: () => [] });
    const prepared = await tool.prepare(store.step(id, n)!);
    if ("refused" in prepared) throw new Error(prepared.refused);
    const how = { ...prepared, maxChars: 1_000, signal: new AbortController().signal };
    db.exec("DELETE FROM grants");
    expect((await tool.run(store.step(id, n)!, how)).text).toBe("This folder is not allowed for commands.");
    renameSync(demo, join(home, "old"));
    mkdirSync(demo);
    expect((await tool.run(store.step(id, n)!, how)).text).toStartWith("The folder changed after this step was prepared");
    expect(ran).toStrictEqual([]);
  });

  test("of a long output the beginning and the end stay", async () => {
    const said = await use(sh("i=0; while [ $i -lt 5000 ]; do echo line $i; i=$((i+1)); done"), 60_000, 1_300);
    expect(said.length).toBeLessThanOrEqual(1_300);
    expect(said).toStartWith("Exit code 0.\nline 0\nline 1\n");
    expect(said).toEndWith("line 4999\n");
    expect(said).toContain("characters in the middle were not kept");
  });

  test.if(Bun.which("setsid") !== null)("a child that left the group and holds the output does not hold the task", async () => {
    const pid = join(demo, "pid");
    try {
      expect(await use(sh(`setsid /bin/sh -c 'echo $$ > ${pid}; sleep 30' & while [ ! -s ${pid} ]; do sleep 0.01; done`))).toStartWith("Exit code 0.");
    } finally {
      process.kill(-Number(readFileSync(pid, "utf8")), "SIGKILL");
    }
  }, 15_000);

  test.each([[[]], [[""]], [["/bin/echo", "a\0b"]]])("a call that is no command is refused: %j", async (argv) => {
    expect(await use(argv)).toContain("does not fit this tool");
    expect(ran).toStrictEqual([]);
  });
});

test("tool folders are the bin folders in the person's home, never Engine's own, a link, or home itself", () => {
  for (const folder of [".tool/bin", ".engine/bin", "own/bin", "elsewhere"]) mkdirSync(join(home, folder), { recursive: true });
  mkdirSync(join(home, ".linked"));
  symlinkSync(join(home, "elsewhere"), join(home, ".linked", "bin"));
  const path = [join(home, "own/bin"), home, "relative/bin", "/usr/bin", join(home, "missing")].join(":");
  expect(toolFoldersOf(home, data, path)).toStrictEqual([join(home, "own/bin"), join(home, ".tool/bin")]);
});

test("the name for git comes from the person's settings, and a strange value is left out", async () => {
  expect(await gitIdentity(home)).toBe("");
  writeFileSync(join(home, ".gitconfig"), '[user "x"]\nname = Other\n[USER]\n  Name = Ann Example\n  email = "a\\"b"\n');
  expect(await gitIdentity(home)).toBe('[user]\n\tname = "Ann Example"\n');
  expect(await gitIdentity(home, () => new Promise(() => undefined), 1)).toBe("");
});

describe.if(process.platform === "darwin")("under the real sandbox of this Mac", () => {
  let engineItself: ReturnType<typeof serve>;
  beforeEach(async () => {
    engineItself = serve({ port: 0, fetch: () => new Response(null) });
    door = await openSandbox({ dataDir: data, enginePort: engineItself.port! });
    expect(door.ok).toBe(true);
    allow(demo);
  });
  afterEach(() => engineItself.stop(true));

  test("commands work in the folder and nowhere else, and git commits under the person's name", async () => {
    writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Test Person\n\temail = person@example.com\n");
    writeFileSync(join(home, "private.txt"), "private words");
    expect(await Bun.spawn(["git", "init", "-q", demo], { stdout: "ignore", stderr: "ignore" }).exited).toBe(0);
    const id = begin(
      { argv: sh("echo made > made && cat made"), cwd: demo },
      { argv: ["/bin/cat", join(home, "private.txt")], cwd: demo },
      { argv: ["/usr/bin/touch", join(home, "new.txt")], cwd: demo },
      { argv: ["git", "add", "made"], cwd: demo },
      { argv: ["git", "commit", "-qm", "first"], cwd: demo },
      { argv: ["git", "log", "--format=%an %s"], cwd: demo },
    );
    await ended(id);
    const [made, read, outside, add, commit, log] = outputs(id);
    expect(made).toBe("Exit code 0.\nmade\n");
    expect(read).toStartWith("Exit code 1.");
    expect(read).not.toContain("private words");
    expect([outside!.startsWith("Exit code 0."), existsSync(join(home, "new.txt"))]).toStrictEqual([false, false]);
    expect([add, commit, log]).toStrictEqual(["Exit code 0.\nIt wrote nothing.", "Exit code 0.\nIt wrote nothing.", "Exit code 0.\nTest Person first\n"]);
    expect(readdirSync(join(data, "task-work", id))).toStrictEqual([]);
  }, 30_000);

  test("Stop ends a command and what it started", async () => {
    const id = begin({ argv: sh("sleep 60 & echo $! > pid; wait"), cwd: demo });
    const pid = await until("the program", () => numberIn(join(demo, "pid")));
    expect((await call("tasks.stop", id)).status).toBe(200);
    await until("the program to end", () => !alive(pid));
  }, 30_000);

  test("a server that keeps running answers on its port, and Stop ends it", async () => {
    const page = `$s = IO::Socket::INET->new(LocalAddr => "127.0.0.1", LocalPort => $ENV{PORT}, Listen => 5, ReuseAddr => 1) or die "closed";
while ($c = $s->accept) { <$c>; print $c "HTTP/1.1 200 OK\\r\\nContent-Length: 5\\r\\nConnection: close\\r\\n\\r\\nhello"; close $c }`;
    const id = begin({ argv: ["/usr/bin/perl", "-MIO::Socket::INET", "-e", page], cwd: demo, keepRunning: true }, wait);
    await untilWaiting();
    const port = portIn(outputs(id)[0]!);
    expect(outputs(id)[0]).toContain(`http://localhost:${port} answers.`);
    expect(await answer(port)).toBe("hello");
    expect((await call("tasks.stop", id)).status).toBe(200);
    await until("its folder to go", () => !existsSync(join(data, "task-work", id, "3")));
    expect(await answer(port)).toBeUndefined();
  }, 30_000);
});

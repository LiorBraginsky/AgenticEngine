import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeClaudeBinary } from "../../../../test-setup/fixtures/fake-claude-bin.js";
import { childEnv, EXIT_DRAIN_MS, findClaudeBinary, HeadlessClaudeCode, parseClaudeLine, tooBroad, type ClaudeProcess, type RunOutcome, userLine, VOICE_SYSTEM_PROMPT } from "./headless.js";
import { MAX_BRIDGE_TEXT } from "./wire.js";

async function until<T>(get: () => T | undefined, what: string, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(5);
  }
}

function captureOutput(): { text(): string; restore(): void } {
  const spies = [
    ...(["log", "info", "warn", "error", "debug"] as const).map((m) => spyOn(console, m)),
    ...[process.stdout, process.stderr].map((s) => spyOn(s, "write")),
  ];
  return {
    text: () => spies.flatMap((s) => s.mock.calls.map((args: unknown[]) => args.map((a) => (typeof a === "string" ? a : Bun.inspect(a))).join(" "))).join("\n"),
    restore: () => spies.forEach((s) => s.mockRestore()),
  };
}

const runners: HeadlessClaudeCode[] = [];
const dirs: string[] = [];
function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const r of runners.splice(0)) r.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("parseClaudeLine", () => {
  test("init, result, error result; anything else is ignored", () => {
    expect(parseClaudeLine(JSON.stringify({ type: "system", subtype: "init", session_id: "s1" }))).toEqual({ kind: "init", sessionId: "s1" });
    expect(parseClaudeLine(JSON.stringify({ type: "result", result: "Hi.", is_error: false, session_id: "s1" }))).toEqual({
      kind: "result",
      text: "Hi.",
      error: false,
      sessionId: "s1",
    });
    expect(parseClaudeLine(JSON.stringify({ type: "result", is_error: true }))).toEqual({ kind: "result", text: "", error: true });
    expect(parseClaudeLine(JSON.stringify({ type: "assistant", message: {} }))).toBeUndefined();
    expect(parseClaudeLine(JSON.stringify({ type: "system", subtype: "init", session_id: 5 }))).toBeUndefined();
    expect(parseClaudeLine("not json")).toBeUndefined();
  });

  test("a huge result is cut before speech", () => {
    const p = parseClaudeLine(JSON.stringify({ type: "result", result: "a".repeat(50_000) }));
    expect(p?.kind === "result" && p.text.length).toBe(2000);
  });
});

test("userLine is one stream-json user message, capped like the channel", () => {
  const line = userLine("x".repeat(MAX_BRIDGE_TEXT + 50));
  expect(line.endsWith("\n")).toBe(true);
  const o = JSON.parse(line) as { type: string; message: { role: string; content: string } };
  expect(o.type).toBe("user");
  expect(o.message.role).toBe("user");
  expect(o.message.content.length).toBe(MAX_BRIDGE_TEXT);
});

test("childEnv passes no daemon secrets or ports, and adds the installer bin dirs", () => {
  const env = childEnv({
    HOME: "/Users/u",
    PATH: "/usr/bin:/bin",
    LANG: "uk_UA.UTF-8",
    LC_ALL: "C",
    AGENTIC_DATA_DIR: "/x",
    AGENTIC_DAEMON_PORT: "7777",
    ANTHROPIC_API_KEY: "sk-ant-test-fake",
    OPENAI_API_KEY: "sk-test-fake",
  });
  expect(Object.keys(env).sort()).toEqual(["HOME", "LANG", "LC_ALL", "PATH"]);
  expect(env.PATH!.split(":")[0]).toBe("/Users/u/.local/bin");
  expect(env.PATH).toContain("/usr/bin");
});

test("findClaudeBinary: an explicit AGENTIC_CLAUDE_BIN wins and is never searched around", () => {
  const dir = tempDir("find-claude-");
  const bin = fakeClaudeBinary(dir);
  expect(findClaudeBinary({ AGENTIC_CLAUDE_BIN: bin })).toBe(bin);
  expect(findClaudeBinary({ AGENTIC_CLAUDE_BIN: join(dir, "missing"), PATH: dir })).toBeUndefined();
  expect(findClaudeBinary({ AGENTIC_CLAUDE_BIN: "claude", PATH: dir })).toBeUndefined();
  expect(findClaudeBinary({ PATH: dir, HOME: dir })).toBe(bin);
});

describe("HeadlessClaudeCode with the fake claude", () => {
  function setup(folder: string | null = null, extra: Partial<ConstructorParameters<typeof HeadlessClaudeCode>[0]> = {}) {
    const dataDir = tempDir("headless-");
    const bin = fakeClaudeBinary(dataDir);
    const spoken: string[] = [];
    const runner = new HeadlessClaudeCode({
      folder: () => folder,
      dataDir,
      env: { AGENTIC_CLAUDE_BIN: bin, HOME: dataDir, PATH: "/usr/bin:/bin", AGENTIC_DAEMON_PORT: "7777" },
      speak: (t) => spoken.push(t),
      log: () => undefined,
      ...extra,
    });
    runners.push(runner);
    return { runner, spoken, dataDir };
  }

  test("a turn starts claude -p in the workspace, its result is spoken, the process stays for the next turn", async () => {
    const { runner, spoken, dataDir } = setup();
    expect(runner.state).toBe("stopped");
    expect(runner.forward("hello there")).toBe(true);
    expect(runner.state).toBe("working");
    await until(() => spoken[0], "first answer");
    expect(spoken[0]).toBe("Done. You said 11 characters.");
    expect(runner.state).toBe("idle");

    const ws = join(dataDir, "claude-workspace");
    expect(statSync(ws).mode & 0o777).toBe(0o700);
    const rec = JSON.parse(readFileSync(join(ws, "fake-claude-record.json"), "utf8")) as { argv: string[]; envKeys: string[] };
    expect(rec.argv.slice(0, 11)).toEqual([
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      "auto",
      "--permission-prompts",
      "none",
      "--append-system-prompt",
    ]);
    expect(rec.argv[11]).toBe(VOICE_SYSTEM_PROMPT);
    expect(rec.argv).not.toContain("--resume");
    expect(rec.envKeys.some((k) => k.startsWith("AGENTIC_"))).toBe(false);

    expect(runner.forward("again")).toBe(true);
    await until(() => spoken[1], "second answer");
    expect(spoken[1]).toBe("Done. You said 5 characters.");
  });

  test("the process dies mid-turn: the user hears it, and the next turn resumes the same session", async () => {
    const { runner, spoken, dataDir } = setup();
    runner.forward("first");
    await until(() => spoken[0], "first answer");
    runner.forward("please crash");
    await until(() => spoken.find((s) => s.includes("stopped before it answered")), "crash notice");
    expect(runner.state).toBe("stopped");
    runner.forward("after the restart");
    await until(() => spoken.find((s) => s.includes("17 characters")), "answer after restart");
    const rec = JSON.parse(readFileSync(join(dataDir, "claude-workspace", "fake-claude-record.json"), "utf8")) as { argv: string[] };
    expect(rec.argv.slice(-2)).toEqual(["--resume", "fake-session-1"]);
  });

  test("resume: the user's session is continued as a copy (--fork-session), the new id is reported and kept", async () => {
    const sessions: string[] = [];
    const { runner, spoken, dataDir } = setup(null, { resume: { sessionId: "users-session", fork: true }, onSession: (id) => sessions.push(id) });
    runner.forward("hi");
    await until(() => spoken[0], "answer");
    const record = () => JSON.parse(readFileSync(join(dataDir, "claude-workspace", "fake-claude-record.json"), "utf8")) as { argv: string[] };
    expect(record().argv.slice(-3)).toEqual(["--resume", "users-session", "--fork-session"]);
    expect(sessions).toEqual(["fork-of-users-session"]);
    expect(runner.session).toBe("fork-of-users-session");
    runner.forward("please crash");
    await until(() => spoken.find((t) => t.includes("stopped before")), "crash");
    runner.forward("again");
    await until(() => spoken.find((t) => t.includes("5 characters")), "after restart");
    expect(record().argv.slice(-2)).toEqual(["--resume", "fork-of-users-session"]);
    expect(sessions).toEqual(["fork-of-users-session"]);
  });

  test("resume: Engine's own session is continued as it is; a session that can't be resumed is dropped", async () => {
    const own = setup(null, { resume: { sessionId: "engine-1", fork: false } });
    own.runner.forward("hi");
    await until(() => own.spoken[0], "answer");
    const rec = JSON.parse(readFileSync(join(own.dataDir, "claude-workspace", "fake-claude-record.json"), "utf8")) as { argv: string[] };
    expect(rec.argv.slice(-2)).toEqual(["--resume", "engine-1"]);

    const sessions: string[] = [];
    let failed = 0;
    const gone = setup(null, { resume: { sessionId: "missing-1", fork: true }, onSession: (id) => sessions.push(id), onResumeFailed: () => failed++ });
    gone.runner.forward("first");
    await until(() => gone.spoken.find((t) => t.includes("5 characters")), "a new session answers the same turn");
    expect(gone.spoken.some((t) => t.includes("stopped before") || t.includes("error"))).toBe(false);
    expect(sessions).toEqual(["fake-session-1"]);
    expect(failed).toBe(1);
    const rec2 = JSON.parse(readFileSync(join(gone.dataDir, "claude-workspace", "fake-claude-record.json"), "utf8")) as { argv: string[] };
    expect(rec2.argv).not.toContain("--resume");
    const alive = setup(null, { resume: { sessionId: "missing-alive-1", fork: false } });
    alive.runner.forward("hello");
    await until(() => alive.spoken.find((t) => t.includes("5 characters")), "retry after the stuck process is killed");
    const task = setup(null, { resume: { sessionId: "missing-2", fork: false } });
    let outcome: { ok: boolean; text: string } | undefined;
    expect(task.runner.run("hello", (o) => (outcome = o))).toBeUndefined();
    expect(await until(() => outcome, "task result after retry")).toEqual({ ok: true, text: "Done. You said 5 characters." });
  });

  test("lastActivity moves when a turn is sent and when it is answered", async () => {
    let now = 1000;
    const { runner, spoken } = setup(null, { now: () => now });
    expect(runner.lastActivity).toBe(1000);
    now = 2000;
    runner.forward("x");
    expect(runner.lastActivity).toBe(2000);
    now = 3000;
    await until(() => spoken[0], "answer");
    expect(runner.lastActivity).toBe(3000);
  });

  test("a run that prints its error then exits at once: the error is still spoken", async () => {
    const { runner, spoken } = setup();
    runner.forward("please fail");
    await until(() => (runner.state === "stopped" && spoken.length > 0 ? true : undefined), "exit handled");
    expect(spoken).toEqual(["Claude Code reported an error. Not logged in."]);
  });

  function handDrivenProcess() {
    let stdout!: ReadableStreamDefaultController<Uint8Array>;
    let exit!: (code: number) => void;
    const proc: ClaudeProcess = {
      stdin: { write: () => undefined },
      stdout: new ReadableStream<Uint8Array>({ start: (c) => void (stdout = c) }),
      exited: new Promise<number>((r) => (exit = r)),
      kill: () => undefined,
    };
    return { proc, exit, print: (o: unknown) => stdout.enqueue(new TextEncoder().encode(`${JSON.stringify(o)}\n`)), closeStdout: () => stdout.close() };
  }

  test("the exit is seen before the last line is read: that line is still spoken, and nothing else", async () => {
    const child = handDrivenProcess();
    const { runner, spoken } = setup(null, { spawn: () => child.proc });
    runner.forward("hi");
    child.exit(1);
    for (let i = 0; i < 50; i++) await Promise.resolve();
    child.print({ type: "result", result: "Not logged in.", is_error: true });
    child.closeStdout();
    await until(() => (runner.state === "stopped" ? true : undefined), "exit handled");
    expect(spoken).toEqual(["Claude Code reported an error. Not logged in."]);
  });

  test("a grandchild that keeps stdout open does not hold the exit past the drain time", async () => {
    const child = handDrivenProcess();
    const settle = async () => {
      for (let i = 0; i < 50; i++) await Promise.resolve();
    };
    jest.useFakeTimers();
    try {
      const { runner, spoken } = setup(null, { spawn: () => child.proc });
      runner.forward("hi");
      child.exit(0);
      await settle();
      jest.advanceTimersByTime(EXIT_DRAIN_MS - 1);
      await settle();
      expect(runner.state).toBe("working");
      jest.advanceTimersByTime(1);
      await settle();
      expect(runner.state).toBe("stopped");
      expect(spoken[0]).toContain("stopped before it answered");
    } finally {
      jest.useRealTimers();
      child.closeStdout();
    }
  });

  test("run(): each task's result goes to its own caller, in order; nothing is spoken", async () => {
    const { runner, spoken } = setup();
    const got: { which: string; ok: boolean; text: string }[] = [];
    expect(runner.run("first task", (o) => got.push({ which: "a", ...o }))).toBeUndefined();
    expect(runner.run("second", (o) => got.push({ which: "b", ...o }))).toBeUndefined();
    expect(runner.state).toBe("working");
    await until(() => (got.length === 2 ? true : undefined), "both results");
    expect(got).toEqual([
      { which: "a", ok: true, text: "Done. You said 10 characters." },
      { which: "b", ok: true, text: "Done. You said 6 characters." },
    ]);
    expect(spoken).toEqual([]);
    expect(runner.state).toBe("idle");
  });

  test("run(): a crash or a stop tells the caller once; a start failure is returned, not spoken", async () => {
    const { runner, spoken } = setup();
    const got: string[] = [];
    runner.run("please crash", (o) => got.push(`${o.ok}:${o.text}`));
    await until(() => got[0], "crash outcome");
    expect(got).toEqual(["false:Claude Code stopped before it answered."]);
    runner.run("slow", (o) => got.push(`${o.ok}:${o.text}`));
    runner.stop();
    expect(got[1]).toBe("false:Claude Code stopped before it answered.");
    expect(spoken).toEqual([]);

    const missing = setup(join(tempDir("cc-folder-"), "nope"));
    expect(missing.runner.run("hi", () => undefined)).toContain("does not exist");
    expect(missing.spoken).toEqual([]);
  });

  test("a spoken Claude Code turn and a brain task never share the process at once", async () => {
    const { runner, spoken } = setup();
    const got: string[] = [];
    expect(runner.run("task one", (o) => got.push(o.text))).toBeUndefined();
    expect(runner.forward("spoken turn")).toBe(false);
    expect(spoken).toEqual(["Claude Code is busy with another task. Try again when it is done."]);
    await until(() => got[0], "task result");
    expect(runner.forward("spoken turn")).toBe(true);
    expect(runner.run("task two", () => undefined)).toContain("busy with another task");
    await until(() => spoken[1], "spoken result");
  });

  test("a configured folder is used as is (never created); a missing one is reported", async () => {
    const folder = tempDir("cc-folder-");
    const ok = setup(folder);
    ok.runner.forward("hi");
    await until(() => ok.spoken[0], "answer");
    expect(existsSync(join(folder, "fake-claude-record.json"))).toBe(true);

    const missing = setup(join(folder, "nope"));
    expect(missing.runner.forward("hi")).toBe(false);
    expect(missing.spoken[0]).toContain("does not exist");
    expect(existsSync(join(folder, "nope"))).toBe(false);
  });

  test("the home folder or / is refused as a workspace", () => {
    const { runner, spoken, dataDir } = setup();
    runners.pop();
    const home = new HeadlessClaudeCode({ folder: () => dataDir, dataDir, env: { AGENTIC_CLAUDE_BIN: join(dataDir, "claude"), HOME: dataDir }, speak: (t) => spoken.push(t), log: () => undefined });
    runners.push(runner, home);
    expect(home.forward("hi")).toBe(false);
    expect(spoken[0]).toContain("home folder");
  });

  test("no binary: not available, with a reason to tell the user", () => {
    const runner = new HeadlessClaudeCode({ folder: () => null, dataDir: tmpdir(), env: {}, speak: () => undefined, findBinary: () => undefined });
    expect(runner.available).toBe(false);
    expect(runner.unavailableReason).toContain("not installed");
    expect(runner.forward("hi")).toBe(false);
  });

  test("the log says what the process does, never what the user or Claude Code said", async () => {
    const output = captureOutput();
    const spawned = spyOn(Bun, "spawn");
    try {
      const { runner, spoken } = setup(null, { log: undefined, resume: { sessionId: "missing-1", fork: false } });
      runner.forward("marker-spoken");
      await until(() => spoken[0], "answer after the retry");
      let outcome: RunOutcome | undefined;
      runner.run("marker-task", (o) => (outcome = o));
      await until(() => outcome, "task result");
      runner.forward("marker please crash");
      await until(() => spoken.find((t) => t.includes("stopped before")), "crash notice");
      runner.forward("marker please fail");
      await until(() => spoken.find((t) => t.includes("Not logged in.")), "error result");
      await until(() => (runner.state === "stopped" ? true : undefined), "exit handled");
      const logged = output.text();
      expect(logged).toContain("[claude-code] started");
      expect(logged).toContain("[claude-code] exited with code 3");
      for (const words of ["marker", "thinking", "You said", "Not logged in"]) expect(logged).not.toContain(words);
      expect(spawned.mock.calls.length).toBeGreaterThan(1);
      for (const call of spawned.mock.calls as unknown[][]) expect(call[1]).toMatchObject({ stdout: "pipe", stderr: "ignore" });
    } finally {
      spawned.mockRestore();
      output.restore();
    }
  });

  test("a write to a child that already died (EPIPE on flush) is no unhandled rejection; its exit is told once", async () => {
    const child = handDrivenProcess();
    const flush = () => Promise.reject(new Error("EPIPE: broken pipe, write"));
    const { runner, spoken } = setup(null, { spawn: () => ({ ...child.proc, stdin: { write: () => undefined, flush } }) });
    expect(runner.forward("hi")).toBe(true);
    child.exit(1);
    child.closeStdout();
    await until(() => (runner.state === "stopped" ? true : undefined), "exit handled");
    expect(spoken).toEqual(["Claude Code stopped before it answered. Say it again to restart it."]);
  });

  test("stop kills the process and refuses later turns", async () => {
    const { runner, spoken } = setup();
    runner.forward("hi");
    await until(() => spoken[0], "answer");
    runner.stop();
    expect(runner.state).toBe("stopped");
    expect(runner.forward("hi")).toBe(false);
  });
});

test("a session id that could read as a flag is ignored; relative PATH entries never reach the child", () => {
  expect(parseClaudeLine(JSON.stringify({ type: "system", subtype: "init", session_id: "--dangerously-skip-permissions" }))).toBeUndefined();
  expect(parseClaudeLine(JSON.stringify({ type: "result", result: "x", session_id: "-x" }))).toEqual({ kind: "result", text: "x", error: false });
  expect(childEnv({ HOME: "/h", PATH: ".:bin:/usr/bin" }).PATH!.split(":")).not.toContain(".");
  expect(childEnv({ HOME: "/h", PATH: ".:bin:/usr/bin" }).PATH!.split(":")).not.toContain("bin");
});

test("tooBroad sees a link to home for what it is without opening anything", () => {
  const home = tempDir("broad-");
  const link = join(tempDir("broad-"), "link");
  symlinkSync(home, link);
  const child = `
    import { openSync } from "node:fs";
    import { tooBroad } from ${JSON.stringify(join(import.meta.dir, "headless.ts"))};
    const [link, home] = process.argv.slice(-2);
    try { for (;;) openSync("/dev/null", "r"); } catch (err) { if (err.code !== "EMFILE") throw err; }
    process.stdout.write(String(tooBroad(link, home)));`;
  const { stdout, stderr } = Bun.spawnSync(["sh", "-c", 'ulimit -n 256 && exec "$@"', "sh", process.execPath, "-e", child, link, home]);
  expect({ out: stdout.toString(), err: stderr.toString() }).toStrictEqual({ out: "true", err: "" });
});

test("tooBroad: root, home, folders above home and symlinks to them; a project folder is fine", () => {
  const base = tempDir("broad-");
  const home = join(base, "Users", "u");
  mkdirSync(join(home, "proj"), { recursive: true });
  symlinkSync(home, join(base, "link-to-home"));
  expect(tooBroad("/", home)).toBe(true);
  expect(tooBroad("/tmp/..", home)).toBe(true);
  expect(tooBroad(home, home)).toBe(true);
  expect(tooBroad(join(base, "Users"), home)).toBe(true);
  expect(tooBroad(join(base, "link-to-home"), home)).toBe(true);
  expect(tooBroad(join(home, "proj"), home)).toBe(false);
  expect(tooBroad(join(home, "proj"), join(home, "pro"))).toBe(false);
});

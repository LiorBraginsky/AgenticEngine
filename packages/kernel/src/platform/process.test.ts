import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProcess, startProcess, which, type ChildProcess } from "./process.js";

const BUN = process.execPath;
const children: ChildProcess[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const c of children.splice(0)) {
    c.kill();
    await c.exited;
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test("runProcess captures stdout and the exit code", async () => {
  expect(await runProcess([BUN, "-e", "process.stdout.write('hi'); process.exit(3)"], { stdout: "pipe" })).toEqual({ code: 3, stdout: "hi" });
});

test("runProcess without capture returns only the exit code", async () => {
  expect(await runProcess([BUN, "-e", "console.log('x')"], { stdout: "ignore" })).toEqual({ code: 0 });
});

test("runProcess passes argv as separate words, never through a shell", async () => {
  const out = await runProcess([BUN, "-e", "process.stdout.write(JSON.stringify(process.argv.slice(1)))", "a b", "$HOME;", "`x`"], { stdout: "pipe" });
  expect(JSON.parse(out.stdout ?? "")).toEqual(["a b", "$HOME;", "`x`"]);
});

test("runProcess kills a child that runs past timeoutMs", async () => {
  const started = Date.now();
  const { code } = await runProcess([BUN, "-e", "setInterval(() => {}, 1000)"], { stdout: "pipe", timeoutMs: 200 });
  expect(code).not.toBe(0);
  expect(Date.now() - started).toBeLessThan(20_000);
});

test("runProcess rejects with ENOENT for a missing binary", async () => {
  await expect(runProcess(["/nonexistent/agentic-no-such-binary"], { stdout: "ignore" })).rejects.toThrow(/ENOENT|No such file/);
});

test("startProcess throws at once for a missing binary", () => {
  expect(() => startProcess(["/nonexistent/agentic-no-such-binary"], { stdout: "ignore", stderr: "ignore" })).toThrow(/ENOENT|No such file/);
});

test("startProcess: a piped child echoes stdin back, with the given cwd and env only", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "kernel-proc-"));
  dirs.push(cwd);
  const script = "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{process.stdout.write(JSON.stringify({s,cwd:process.cwd(),v:process.env.ONLY_VAR??null}))})";
  const child = startProcess([BUN, "-e", script], { cwd, env: { ONLY_VAR: "1", PATH: process.env.PATH ?? "" }, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  children.push(child);
  child.stdin.write("ping\n");
  await child.stdin.end();
  const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  const got = JSON.parse(text) as { s: string; cwd: string; v: string | null };
  expect(code).toBe(0);
  expect(got.s).toBe("ping\n");
  expect(got.v).toBe("1");
  expect(got.cwd.endsWith(cwd.slice(cwd.lastIndexOf("/")))).toBe(true);
  expect(typeof child.pid).toBe("number");
});

test("startProcess: kill ends a long-lived piped child", async () => {
  const child = startProcess([BUN, "-e", "setInterval(() => {}, 1000)"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  children.push(child);
  child.kill();
  expect(await child.exited).not.toBe(0);
});

test("the doors look Bun.spawn up at call time, so a wrapper installed later sees every spawn", async () => {
  const bun = Bun as unknown as { spawn: (...args: unknown[]) => unknown };
  const real = bun.spawn;
  const seen: unknown[][] = [];
  bun.spawn = (...args: unknown[]) => {
    seen.push(args);
    throw new Error("refused by wrapper");
  };
  try {
    expect(() => startProcess(["/usr/bin/security", "list"], { stdout: "ignore", stderr: "ignore" })).toThrow("refused by wrapper");
    await expect(runProcess(["/usr/bin/security", "list"], { stdout: "pipe", timeoutMs: 5 })).rejects.toThrow("refused by wrapper");
  } finally {
    bun.spawn = real;
  }
  expect(seen).toEqual([
    [["/usr/bin/security", "list"], { stdout: "ignore", stderr: "ignore" }],
    [["/usr/bin/security", "list"], { stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: 5 }],
  ]);
});

test("under bun test the Keychain guard refuses security through the door", () => {
  expect(() => startProcess(["/usr/bin/security", "find-generic-password", "-s", "x"], { stdout: "ignore", stderr: "ignore" })).toThrow(/test-guard/);
});

test("which finds an executable on the given PATH, and null when absent", () => {
  const d = mkdtempSync(join(tmpdir(), "kernel-which-"));
  dirs.push(d);
  symlinkSync(BUN, join(d, "agentic-fake-exe"));
  expect(which("agentic-fake-exe", d)).toBe(join(d, "agentic-fake-exe"));
  expect(which("agentic-fake-exe", "/nonexistent")).toBeNull();
  expect(which("agentic-no-such-exe-anywhere")).toBeNull();
});

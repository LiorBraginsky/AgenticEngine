/**
 * The log guard in the real entry point, started the way the Mac app's shell starts it
 * (sidecar.rs): stdout and stderr are ONE append-mode file, <dataDir>/logs/daemon.log, and
 * AGENTIC_DAEMON_LOG_APPEND=1 says so. Proves the producer → consumer path: the daemon cuts the
 * file it is itself writing to, and what it writes next lands at the start of the file.
 */
import { afterEach, expect, test } from "bun:test";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ENTRY = join(import.meta.dir, "index.ts");
const procs: Bun.Subprocess[] = [];
const dirs: string[] = [];
const fds: number[] = [];

afterEach(async () => {
  for (const p of procs.splice(0)) {
    p.kill("SIGKILL");
    await p.exited;
  }
  for (const fd of fds.splice(0)) closeSync(fd);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The file's text, "" while it does not exist yet (one read, no check-then-read). */
function readOr(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

async function until(cond: () => boolean, what: string, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
}

function spawnDaemonLoggingToFile(extraEnv: Record<string, string>, existingLog: string) {
  const dataDir = mkdtempSync(join(tmpdir(), "daemon-log-guard-"));
  dirs.push(dataDir);
  mkdirSync(join(dataDir, "logs"));
  const log = join(dataDir, "logs", "daemon.log");
  writeFileSync(log, existingLog, { mode: 0o600 });
  const fd = openSync(log, "a"); // append mode, like sidecar.rs open_log
  fds.push(fd);
  const proc = Bun.spawn(["bun", ENTRY], {
    env: {
      ...process.env,
      AGENTIC_DATA_DIR: dataDir,
      AGENTIC_DAEMON_PORT: "0",
      EMBEDDING_PROVIDER: "none",
      LLM_PROVIDER: undefined,
      AGENTIC_ENV: undefined,
      AGENTIC_PARENT_PID: undefined,
      ...extraEnv,
    },
    stdout: fd,
    stderr: fd,
  });
  procs.push(proc);
  return { proc, log, dataDir };
}

test("a daemon.log past the cap is moved to daemon.log.1 and the daemon keeps writing from offset 0", async () => {
  const old = "old line\n".repeat(10_000); // 90 KB, over the 64 KB cap below
  const d = spawnDaemonLoggingToFile({ AGENTIC_DAEMON_LOG_APPEND: "1", AGENTIC_DAEMON_LOG_MAX_BYTES: "65536" }, old);
  await until(() => readOr(`${d.log}.1`) !== "" && readOr(d.log).includes("[daemon] listening on"), "the cut and the listening line");
  expect(readFileSync(`${d.log}.1`, "utf8")).toStartWith(old);
  expect(statSync(`${d.log}.1`).mode & 0o777).toBe(0o600);
  const live = readFileSync(d.log, "utf8");
  // In place, not sparse: no hole of NUL bytes in front of the new lines, and far below the cap.
  expect(live).not.toContain("\0");
  expect(live).not.toContain("old line");
  expect(Buffer.byteLength(live)).toBeLessThan(65536);
  // Every entry of the real entry point starts with its time (UTC, ISO).
  expect(live).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \[daemon\] listening on/m);
  d.proc.kill("SIGTERM");
  expect(await d.proc.exited).toBe(0);
  expect(readFileSync(d.log, "utf8")).toContain("shutting down (SIGTERM)");
}, 30_000);

test("without the append signal the daemon never cuts its log (a non-append handle would leave a hole)", async () => {
  const old = "old line\n".repeat(10_000);
  const d = spawnDaemonLoggingToFile({ AGENTIC_DAEMON_LOG_MAX_BYTES: "65536" }, old);
  await until(() => readOr(d.log).includes("[daemon] listening on"), "the listening line");
  expect(readOr(`${d.log}.1`)).toBe("");
  expect(readOr(d.log)).toStartWith(old);
}, 30_000);

test("the per-install token never reaches the log, even when a line quotes it", async () => {
  // A stand-in for any code path that would print the token: a separate process loads the real
  // token store and the real guard, then prints the token in a URL and in a header object.
  const dataDir = mkdtempSync(join(tmpdir(), "daemon-log-guard-token-"));
  dirs.push(dataDir);
  const token = "a1b2c3d4".repeat(8);
  writeFileSync(join(dataDir, "auth-token"), token, { mode: 0o600 });
  const proc = Bun.spawn(["bun", "-e", `
    const { installLogGuard } = await import(${JSON.stringify(join(import.meta.dir, "log-guard.ts"))});
    const { TokenStore } = await import(${JSON.stringify(join(import.meta.dir, "../../../packages/kernel/src/auth", "token-store.ts"))});
    installLogGuard();
    const t = new TokenStore(${JSON.stringify(dataDir)});
    console.log("upgrade url ws://127.0.0.1:7777/?token=" + t.token());
    console.error("header", { authorization: "Bearer " + t.token() });
  `], { stdout: "pipe", stderr: "pipe" });
  procs.push(proc);
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  expect(await proc.exited).toBe(0);
  expect(out + err).not.toContain(token);
  expect(out).toContain("?token=[redacted]");
  expect(err).toContain("[redacted]");
}, 30_000);

const GUARD = JSON.stringify(join(import.meta.dir, "log-guard.ts"));

async function runScript(script: string, stdio: { stdout: "pipe" | number; stderr: "pipe" | number }) {
  const proc = Bun.spawn(["bun", "-e", script], stdio);
  procs.push(proc);
  const out = stdio.stdout === "pipe" ? await new Response(proc.stdout as ReadableStream).text() : "";
  const err = stdio.stderr === "pipe" ? await new Response(proc.stderr as ReadableStream).text() : "";
  return { code: await proc.exited, out, err };
}

// Exit 1 is what Bun does by itself, and what the app shell needs: sidecar.rs restarts the daemon
// only after a non-zero exit (0 means "told to stop").
test("an uncaught error is printed redacted and the process exits 1, like without the handlers", async () => {
  const key = "sk-ant-test-" + "T".repeat(24);
  const body = `setTimeout(() => { throw new Error("401 from vendor, key ${key}"); }, 0); setTimeout(() => console.log("STILL RUNNING"), 2000);`;
  const bare = await runScript(body, { stdout: "pipe", stderr: "pipe" });
  const guarded = await runScript(`
    const { installLogGuard, installCrashHandlers } = await import(${GUARD});
    installLogGuard();
    installCrashHandlers();
    ${body}
  `, { stdout: "pipe", stderr: "pipe" });
  expect(bare.code).toBe(1); // the runtime's own behaviour
  expect(bare.err).toContain(key); // and its own, unredacted, output
  expect(guarded.code).toBe(1);
  expect(guarded.out).not.toContain("STILL RUNNING");
  expect(guarded.err).toContain("[daemon] uncaught error:");
  expect(guarded.out + guarded.err).not.toContain(key);
}, 30_000);

test("an unhandled rejection is printed redacted and the process exits 1", async () => {
  const r = await runScript(`
    const { installLogGuard, installCrashHandlers } = await import(${GUARD});
    installLogGuard();
    installCrashHandlers();
    void Promise.reject(new Error("fetch https://user:hunter2pw@mcp.example.test failed"));
    setTimeout(() => console.log("STILL RUNNING"), 2000);
  `, { stdout: "pipe", stderr: "pipe" });
  expect(r.code).toBe(1);
  expect(r.out).not.toContain("STILL RUNNING");
  expect(r.err).toContain("[daemon] unhandled rejection:");
  expect(r.out + r.err).not.toContain("hunter2pw");
}, 30_000);

test("the real daemon still exits non-zero when it cannot start (port taken), so the shell restarts it", async () => {
  const taken = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("taken") });
  try {
    const dataDir = mkdtempSync(join(tmpdir(), "daemon-log-guard-port-"));
    dirs.push(dataDir);
    const proc = Bun.spawn(["bun", ENTRY], {
      env: { ...process.env, AGENTIC_DATA_DIR: dataDir, AGENTIC_DAEMON_PORT: String(taken.port), EMBEDDING_PROVIDER: "none", LLM_PROVIDER: undefined, AGENTIC_ENV: undefined, AGENTIC_PARENT_PID: undefined },
      stdout: "ignore",
      stderr: "pipe",
    });
    procs.push(proc);
    const err = await new Response(proc.stderr).text();
    expect(await proc.exited).not.toBe(0);
    expect(err).toContain("[daemon] uncaught error:");
  } finally {
    await taken.stop(true);
  }
}, 30_000);

test("a log that cannot be written (full disk) does not take the process down", async () => {
  let full: number;
  try {
    full = openSync("/dev/full", "a");
  } catch {
    return; // no /dev/full on this OS (macOS); the sink-throws unit test covers the guard itself
  }
  fds.push(full);
  const r = await runScript(`
    const { installLogGuard } = await import(${GUARD});
    installLogGuard();
    for (let i = 0; i < 2000; i++) { console.log("line", i, "x".repeat(200)); console.error("err", i); }
    process.exit(7);
  `, { stdout: full, stderr: full });
  expect(r.code).toBe(7);
}, 30_000);

test("nothing is lost at exit when stdout is a pipe", async () => {
  const r = await runScript(`
    const { installLogGuard } = await import(${GUARD});
    installLogGuard();
    for (let i = 0; i < 20000; i++) console.log("line", i);
    console.log("LAST");
    process.exit(3);
  `, { stdout: "pipe", stderr: "pipe" });
  expect(r.code).toBe(3);
  const lines = r.out.trimEnd().split("\n");
  expect(lines).toHaveLength(20001);
  expect(lines.at(-1)).toBe("LAST");
}, 30_000);

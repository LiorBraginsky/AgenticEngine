/**
 * The log guard in the real entry point, started the way the Mac app's shell starts it
 * (sidecar.rs): stdout and stderr are ONE append-mode file, <dataDir>/logs/daemon.log, and
 * AGENTIC_DAEMON_LOG_APPEND=1 says so. Proves the producer → consumer path: the daemon cuts the
 * file it is itself writing to, and what it writes next lands at the start of the file.
 */
import { afterEach, expect, test } from "bun:test";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
  expect(statSync(d.log).size).toBeLessThan(65536);
  d.proc.kill("SIGTERM");
  expect(await d.proc.exited).toBe(0);
  expect(readFileSync(d.log, "utf8")).toContain("shutting down (SIGTERM)");
}, 30_000);

test("without the append signal the daemon never cuts its log (a non-append handle would leave a hole)", async () => {
  const old = "old line\n".repeat(10_000);
  const d = spawnDaemonLoggingToFile({ AGENTIC_DAEMON_LOG_MAX_BYTES: "65536" }, old);
  await until(() => readFileSync(d.log, "utf8").includes("[daemon] listening on"), "the listening line");
  expect(existsSync(`${d.log}.1`)).toBe(false);
  expect(readFileSync(d.log, "utf8")).toStartWith(old);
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
    const { TokenStore } = await import(${JSON.stringify(join(import.meta.dir, "memory", "token-store.ts"))});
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

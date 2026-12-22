/**
 * The real entry point as the Mac app runs it (bundled sidecar): a separate `bun src/index.ts`
 * process, stopped by SIGTERM or by losing its parent. Port 0 and a temp data dir, so it never
 * touches a dev daemon on 7777 or the real memory store.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ENTRY = join(import.meta.dir, "index.ts");
const procs: Bun.Subprocess[] = [];
const dirs: string[] = [];

afterEach(() => {
  for (const p of procs.splice(0)) p.kill("SIGKILL");
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function spawnDaemon(extraEnv: Record<string, string>, preload?: string) {
  const dataDir = mkdtempSync(join(tmpdir(), "daemon-lifecycle-"));
  dirs.push(dataDir);
  const env: Record<string, string | undefined> = {
    ...process.env,
    AGENTIC_DATA_DIR: dataDir,
    AGENTIC_DAEMON_PORT: "0",
    EMBEDDING_PROVIDER: "none",
    LLM_PROVIDER: undefined,
    AGENTIC_ENV: undefined,
    AGENTIC_PARENT_PID: undefined,
    ...extraEnv,
  };
  const preloadFile = join(dataDir, "preload.ts");
  if (preload !== undefined) writeFileSync(preloadFile, preload);
  const proc = Bun.spawn(["bun", ...(preload === undefined ? [] : ["--preload", preloadFile]), ENTRY], { env, stdout: "pipe", stderr: "ignore" });
  procs.push(proc);
  let out = "";
  const reader = proc.stdout.getReader();
  const pump = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      out += new TextDecoder().decode(value);
    }
  })();
  return { proc, output: () => out, pump };
}

async function until(cond: () => boolean, what: string, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
}

test("SIGTERM stops the real daemon cleanly (exit 0)", async () => {
  const d = spawnDaemon({});
  await until(() => d.output().includes("[daemon] listening on"), "the daemon to listen");
  d.proc.kill("SIGTERM");
  expect(await d.proc.exited).toBe(0);
  await d.pump;
  expect(d.output()).toContain("shutting down (SIGTERM)");
}, 30_000);

test("a SIGTERM sent the very moment the listening line is printed is already a clean shutdown", async () => {
  const d = spawnDaemon(
    {},
    `const print = console.log.bind(console);
    console.log = (...args) => {
      print(...args);
      if (args.join(" ").includes("[daemon] listening on")) process.kill(process.pid, "SIGTERM");
    };`,
  );
  expect(await d.proc.exited).toBe(0);
  await d.pump;
  expect(d.output()).toContain("shutting down (SIGTERM)");
}, 30_000);

test("the real daemon exits by itself when AGENTIC_PARENT_PID is not its parent (the app died)", async () => {
  // 2^22 + 1 is above macOS's and Linux's default pid_max, so it is never our real parent.
  const d = spawnDaemon({ AGENTIC_PARENT_PID: String(4_194_305) });
  expect(await d.proc.exited).toBe(0);
  await d.pump;
  expect(d.output()).toContain("shutting down (the app is gone)");
}, 30_000);

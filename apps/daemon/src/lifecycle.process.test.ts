import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { daemonEnv } from "../../../test-setup/daemon-env.js";
import { SqliteRitualStore } from "../domains/rituals/index.js";
import { seedTestToken } from "./test-token.js";
import { turnFactsOn } from "../../../test-setup/facts-on.js";

const ENTRY = join(import.meta.dir, "index.ts");
const procs: Bun.Subprocess[] = [];
const dirs: string[] = [];
const childPidFiles: string[] = [];

afterEach(() => {
  for (const p of procs.splice(0)) p.kill("SIGKILL");
  for (const f of childPidFiles.splice(0)) {
    const pid = pidIn(f);
    if (pid !== undefined && isAlive(pid)) process.kill(pid, "SIGKILL");
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function pidIn(file: string): number | undefined {
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8");
  return text.endsWith("\n") ? Number(text) : undefined;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function newDataDir(): string {
  const dataDir = mkdtempSync(join(tmpdir(), "daemon-lifecycle-"));
  dirs.push(dataDir);
  return dataDir;
}

function stubbornProgram(dataDir: string, name: string): { program: string; pidFile: string } {
  const program = join(dataDir, name);
  const pidFile = `${program}.pid`;
  writeFileSync(program, `#!/bin/sh\necho $$ > '${pidFile}'\nexec /bin/sleep 300\n`);
  chmodSync(program, 0o700);
  childPidFiles.push(pidFile);
  return { program, pidFile };
}

function spawnDaemon(extraEnv: Record<string, string>, preload?: string, dataDir: string = newDataDir()) {
  const env = daemonEnv({ home: homedir(), dataDir, port: 0 }, extraEnv);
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
  const port = async (): Promise<number> => {
    await until(() => /listening on ws:\/\/\S+:\d+\s/.test(out), "the daemon to listen");
    return Number(/listening on ws:\/\/\S+:(\d+)\s/.exec(out)?.[1]);
  };
  return { proc, output: () => out, pump, port, dataDir };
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
  const d = spawnDaemon({ AGENTIC_PARENT_PID: String(4_194_305) });
  expect(await d.proc.exited).toBe(0);
  await d.pump;
  expect(d.output()).toContain("shutting down (the app is gone)");
}, 30_000);

test("quitting stops Engine's own model server", async () => {
  const dataDir = newDataDir();
  const models = join(dataDir, "models", "engine");
  mkdirSync(models, { recursive: true });
  writeFileSync(join(models, "tiny.gguf"), "x");
  const { program, pidFile } = stubbornProgram(dataDir, "model-server");
  const d = spawnDaemon({ LLM_PROVIDER: "mock", AGENTIC_MODEL_SERVER: program }, undefined, dataDir);
  await d.port();
  await until(() => pidIn(pidFile) !== undefined, "the model server to start");
  const pid = pidIn(pidFile)!;
  expect(isAlive(pid)).toBe(true);
  d.proc.kill("SIGTERM");
  expect(await d.proc.exited).toBe(0);
  await until(() => !isAlive(pid), "the model server to stop", 5_000);
}, 30_000);

test("quitting stops the connector processes", async () => {
  const dataDir = newDataDir();
  const token = seedTestToken(dataDir);
  const { program, pidFile } = stubbornProgram(dataDir, "connector");
  const connector = { id: "stubborn", name: "Stubborn", enabled: true, source: "manual", transport: { type: "stdio", command: program, args: [], env: {} }, tools: {} };
  writeFileSync(join(dataDir, "connectors.json"), JSON.stringify({ version: 1, connectors: [connector] }));
  const d = spawnDaemon({ LLM_PROVIDER: "mock" }, undefined, dataDir);
  const port = await d.port();
  const headers = { authorization: `Bearer ${token}` };
  const check = fetch(`http://127.0.0.1:${port}/connectors/stubborn/check`, { method: "POST", headers }).catch(() => undefined);
  await until(() => pidIn(pidFile) !== undefined, "the connector to start");
  const pid = pidIn(pidFile)!;
  expect(isAlive(pid)).toBe(true);
  d.proc.kill("SIGTERM");
  expect(await d.proc.exited).toBe(0);
  await until(() => !isAlive(pid), "the connector to stop", 5_000);
  await check;
}, 30_000);

test("a second daemon that finds the port taken leaves the first one's running prep alone; a restart queues it again", async () => {
  const dataDir = newDataDir();
  const mock = { LLM_PROVIDER: "mock" };
  const first = spawnDaemon(mock, undefined, dataDir);
  const port = await first.port();
  const store = new SqliteRitualStore({ dataDir });
  try {
    const saved = store.addCommitment({ text: "write the report", dueAt: null, runId: null, prepare: true }, 1);
    if (!saved.ok) throw new Error(saved.error);
    const prepStatus = () => store.getCommitment(saved.value.id)?.prepStatus;
    store.setPrep(saved.value.id, "running", null, 2);

    const second = spawnDaemon({ ...mock, AGENTIC_DAEMON_PORT: String(port) }, undefined, dataDir);
    expect(await second.proc.exited).not.toBe(0);
    expect(prepStatus()).toBe("running");

    first.proc.kill("SIGTERM");
    expect(await first.proc.exited).toBe(0);
    expect(prepStatus()).toBe("running");
    await spawnDaemon(mock, undefined, dataDir).port();
    await until(() => prepStatus() !== "running", "the interrupted prep to leave the running state");
  } finally {
    store.close();
  }
}, 30_000);

test("a distill that fails when the window closes does not take the daemon down", async () => {
  const dataDir = newDataDir();
  turnFactsOn(dataDir);
  const token = seedTestToken(dataDir);
  const d = spawnDaemon({ LLM_PROVIDER: "mock", MEMORY_PROVIDER: "dumb-tail" }, undefined, dataDir);
  const port = await d.port();
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
  const db = new Database(join(d.dataDir, "memory.sqlite"));
  try {
    const ended = new Promise<void>((resolve, reject) => {
      ws.addEventListener("error", () => reject(new Error("ws error")));
      ws.addEventListener("message", (e: MessageEvent) => {
        const m = JSON.parse(String(e.data));
        if (m.type === "tool_call" && m.payload.tool === "show_color_picker") {
          const result = { picked: m.payload.args.picker.palette[0] };
          ws.send(JSON.stringify({ type: "tool_result", session_id: m.session_id, call_id: m.call_id, payload: { tool: "show_color_picker", result } }));
        }
        if (m.type === "session_end") resolve();
      });
    });
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "hello", client_session_id: crypto.randomUUID() })));
    await ended;
    db.run("ALTER TABLE messages RENAME TO messages_away");
    ws.close();
    await until(() => db.query("SELECT 1 FROM distillation_events WHERE trigger = 'distill-failed'").get() !== null, "the distill to fail");
    const res = await fetch(`http://127.0.0.1:${port}/connectors`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
  } finally {
    ws.close();
    db.close();
  }
  d.proc.kill("SIGTERM");
  expect(await d.proc.exited).toBe(0);
  await d.pump;
  expect(d.output()).toContain("shutting down (SIGTERM)");
}, 30_000);

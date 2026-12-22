import { join } from "node:path";
import { ensureDir, hostEnv, hostExecPath, hostPlatform, pathExists, removeFile, runProcess, tempDir, which, writeFileAtomic } from "@agentic/kernel";
import { z } from "zod";
import { closeBrowser, getBrowser } from "../harness.js";
import { Installation, localModelSettings, MainSocket, ALLOWED_ORIGIN } from "../safety-net/harness.js";
import { lastUserText, ScriptedModel } from "../safety-net/scripted-model.js";
import { FAKE_WORKER_CMD, instanceEnv } from "./instances.js";
import { commandOf, descendants, envOf, forbiddenDescendants, isRealVoiceWorkerOrUv, listeners, pause, processTable, stillOurs, stopPid, until } from "./proc.js";
import { LIVE_ENGINE_PORT, readAuthToken, readJson, REMOVABLE_PREFIXES, REPO_ROOT, Run, say, StartedPidSchema, writeJson } from "./run.js";

const BaseStateSchema = z.object({
  runId: z.string(),
  status: z.enum(["starting", "running", "stopped"]),
  port: z.number().int().min(1).max(65535),
  modelUrl: z.string(),
  home: z.string(),
  dataDir: z.string(),
  installationRoot: z.string(),
  daemon: StartedPidSchema,
  supervisor: StartedPidSchema,
  gitHead: z.string(),
  startedAt: z.string(),
});
export type BaseState = z.infer<typeof BaseStateSchema>;

const DAEMON_MARKER = "apps/daemon/src/index.ts";
const SUPERVISOR_MARKER = "verify.ts launch";
export const echo = (asked: string): string => `Engine heard: ${asked}`;

export async function gitHead(): Promise<string> {
  const r = await runProcess(["git", "-C", REPO_ROOT, "rev-parse", "--short", "HEAD"], { stdout: "pipe", timeoutMs: 10_000 });
  return (r.stdout ?? "").trim();
}

export async function launch(): Promise<void> {
  const run = Run.create();
  say(`run ${run.id}: evidence in ${run.dir}`);
  const ownHome = join(run.scratch, "home");
  ensureDir(ownHome, { mode: 0o700 });
  hostEnv()["HOME"] = ownHome;
  const model = new ScriptedModel((req) => ({ text: echo(lastUserText(req)) }));
  const inst = new Installation({ settings: localModelSettings(model.baseUrl), env: instanceEnv() });
  run.recordScratch(inst.root, "base instance throwaway HOME (safety-net)");
  let state: BaseState | undefined;
  try {
    const d = await inst.start();
    if (d.port === LIVE_ENGINE_PORT) throw new Error("the daemon got port 7777; refusing to go on");
    const [daemonPid] = await until("the daemon's pid on its port", async () => {
      const l = await listeners(d.port);
      return l.length > 0 ? l : undefined;
    });
    const [supervisorPid] = await listeners(Number(new URL(model.baseUrl).port));
    if (daemonPid === undefined || supervisorPid === undefined) throw new Error("could not see the started processes");
    state = {
      runId: run.id,
      status: "running",
      port: d.port,
      modelUrl: model.baseUrl,
      home: inst.home,
      dataDir: inst.dataDir,
      installationRoot: inst.root,
      daemon: { pid: daemonPid, what: "base daemon", marker: DAEMON_MARKER },
      supervisor: { pid: supervisorPid, what: "launch supervisor (scripted model)", marker: SUPERVISOR_MARKER },
      gitHead: await gitHead(),
      startedAt: new Date().toISOString(),
    };
    run.recordPid(state.daemon);
    run.recordPid(state.supervisor);
    writeJson(run.statePath, state);
    say(`READY daemon pid ${daemonPid} on 127.0.0.1:${d.port}, scripted model ${model.baseUrl}, HOME ${inst.home}`);
    say(`state: ${run.statePath}. Stop with: bun packages/e2e/src/verify/verify.ts cleanup`);
    const stopFile = join(run.dir, "stop");
    for (;;) {
      if (pathExists(stopFile)) break;
      if (!(await stillOurs(state.daemon))) {
        say("the base daemon is gone; stopping");
        break;
      }
      await pause(250);
    }
  } finally {
    await inst.dispose().catch((e: unknown) => say(`dispose: ${String(e)}`));
    await model.stop();
    if (state) writeJson(run.statePath, { ...state, status: "stopped" });
    say("base instance stopped (daemon, scripted model, throwaway HOME)");
  }
}

function baseState(): { run: Run; state: BaseState } {
  const run = Run.current();
  if (!run) throw new Error("no run yet: start one with `bun packages/e2e/src/verify/verify.ts launch`");
  const state = readJson(run.statePath, BaseStateSchema);
  if (!state) throw new Error(`run ${run.id} has no state.json: its launch did not get ready`);
  return { run, state };
}

export async function doctor(): Promise<boolean> {
  let ok = true;
  const line = (name: string, pass: boolean, detail = ""): void => {
    ok &&= pass;
    say(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  };
  const bunVersion = await runProcess([hostExecPath(), "--version"], { stdout: "pipe", timeoutMs: 10_000 });
  line("bun 1.4.x", /^1\.4\./.test((bunVersion.stdout ?? "").trim()), (bunVersion.stdout ?? "").trim());
  line("python3 on PATH (the fake voice worker)", which("python3") !== null, which("python3") ?? "missing");
  const browser = await getBrowser().then((b) => b.version(), (e: unknown) => `missing: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
  await closeBrowser();
  line("a Chromium for the overlay starts (E2E_CHROMIUM_PATH, else the installed one)", !browser.startsWith("missing"), browser);
  line("macOS (ps eww, lsof)", hostPlatform() === "darwin", hostPlatform());
  let base: { run: Run; state: BaseState };
  try {
    base = baseState();
  } catch (e) {
    line("a launched run", false, String(e));
    return false;
  }
  const { run, state } = base;
  line(`run ${run.id} launched`, state.status === "running", `status ${state.status}`);
  if (state.status !== "running") return false;
  line("the launch supervisor is up and ours", await stillOurs(state.supervisor), `pid ${state.supervisor.pid}`);
  line("the base daemon is up and ours", await stillOurs(state.daemon), `pid ${state.daemon.pid}: ${(await commandOf(state.daemon.pid)) ?? "gone"}`);
  line("its port is not the live Engine's 7777", state.port !== LIVE_ENGINE_PORT, String(state.port));
  const owners = await listeners(state.port);
  line("the port is owned by our daemon pid", owners.length === 1 && owners[0] === state.daemon.pid, `listeners ${owners.join(",") || "none"}`);
  const env = await envOf(state.daemon.pid, ["HOME", "AGENTIC_DATA_DIR", "BUN_OPTIONS", "AGENTIC_VOICE_WORKER_CMD", "AGENTIC_VOICE_PREWARM", "PATH"]);
  line("its HOME is the throwaway one", env.HOME === state.home && state.home.startsWith(tempDir()), env.HOME ?? "unknown");
  line("its data dir is the throwaway one", env.AGENTIC_DATA_DIR === state.dataDir, env.AGENTIC_DATA_DIR ?? "unknown");
  line("it preloads the Keychain guard and fake Keychain", (env.BUN_OPTIONS ?? "").includes("test-setup/child-isolation.ts"), env.BUN_OPTIONS ?? "unset");
  line("its voice worker is the fake one, no prewarm", env.AGENTIC_VOICE_WORKER_CMD === FAKE_WORKER_CMD && env.AGENTIC_VOICE_PREWARM === "0", `${env.AGENTIC_VOICE_WORKER_CMD ?? "unset"} prewarm=${env.AGENTIC_VOICE_PREWARM ?? "unset"}`);
  const uvOnPath = (env.PATH ?? "").split(":").filter((d) => d !== "" && pathExists(join(d, "uv")));
  line("no `uv` on its PATH (a voice model download cannot start)", env.PATH !== undefined && uvOnPath.length === 0, uvOnPath.join(":") || "none");
  const roots: number[] = [];
  for (const p of run.pids()) if (await stillOurs(p)) roots.push(p.pid);
  const forbidden = await forbiddenDescendants(roots);
  line("no real voice worker and no `uv run` under any process this run started", forbidden.length === 0, forbidden.map((p) => `${p.pid} ${p.command.slice(0, 120)}`).join(" | ") || `${roots.length} live pids walked`);
  const head = await gitHead();
  line("the checkout is the one it was launched from", head === state.gitHead, `launched ${state.gitHead}, now ${head}`);
  const base401 = await fetch(`http://127.0.0.1:${state.port}/settings`, { headers: { origin: ALLOWED_ORIGIN } });
  await base401.arrayBuffer();
  line("without the token the daemon refuses (401)", base401.status === 401, String(base401.status));
  const view = await api(state, "GET", "/settings");
  const brain = (view.body as { settings?: { models?: { brain?: string } } } | null)?.settings?.models?.brain ?? "";
  line("with the token GET /settings answers, brain on the scripted model", view.status === 200 && brain.endsWith("@scripted"), `${view.status} ${brain}`);
  return ok;
}

async function api(state: BaseState, method: string, path: string, json?: unknown): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = { authorization: `Bearer ${readAuthToken(state.dataDir)}`, origin: ALLOWED_ORIGIN };
  if (json !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`http://127.0.0.1:${state.port}${path}`, { method, headers, ...(json !== undefined ? { body: JSON.stringify(json) } : {}) });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text === "" ? null : JSON.parse(text);
  } catch {
  }
  return { status: res.status, body };
}

export async function apiCommand(method: string, path: string, json: string | undefined): Promise<void> {
  const { run, state } = baseState();
  const r = await api(state, method.toUpperCase(), path, json === undefined ? undefined : JSON.parse(json));
  const dir = run.flowDir("manual");
  const name = `api-${Date.now()}.json`;
  writeJson(join(dir, name), { method, path, request: json === undefined ? null : JSON.parse(json), status: r.status, body: r.body });
  say(`${method.toUpperCase()} ${path} -> ${r.status}  (saved ${join(dir, name)})`);
  console.log(JSON.stringify(r.body, null, 2));
}

export async function turnCommand(text: string): Promise<void> {
  const { run, state } = baseState();
  const main = await MainSocket.open(`ws://127.0.0.1:${state.port}/`, readAuthToken(state.dataDir));
  try {
    const r = await main.turn(text, { timeoutMs: 20_000 });
    const dir = run.flowDir("manual");
    const name = `turn-${Date.now()}.jsonl`;
    writeFileAtomic(join(dir, name), main.frames.map((f) => JSON.stringify(f)).join("\n") + "\n", { mode: 0o644, temp: "unique" });
    say(`frames: ${r.envelopes.map((f) => f.payload?.tool ?? f.type).join(" -> ")}  (saved ${join(dir, name)})`);
    say(`shown: ${r.text}`);
  } finally {
    await main.close();
  }
}

export async function cleanup(): Promise<boolean> {
  const run = Run.current();
  if (!run) {
    say("no run: nothing to clean");
    return true;
  }
  let clean = true;
  const live: number[] = [];
  for (const p of run.pids()) if (await stillOurs(p)) live.push(p.pid);
  const known = new Set(run.pids().map((p) => p.pid));
  for (const d of descendants(await processTable(), live)) {
    if (isRealVoiceWorkerOrUv(d.command)) {
      clean = false;
      say(`FAIL  the real voice worker or \`uv run\` runs under this run: ${d.pid} ${d.command.slice(0, 160)}`);
    }
    if (!known.has(d.pid)) run.recordPid({ pid: d.pid, what: `descendant (parent ${d.ppid})`, marker: d.command.slice(0, 80) });
  }
  let state: BaseState | undefined;
  try {
    state = readJson(run.statePath, BaseStateSchema);
  } catch {
    clean = false;
    say(`FAIL  ${run.statePath} is not a state file of this driver; stopping the recorded processes without it`);
  }
  const supervisor = state?.supervisor;
  if (state?.status === "running" && supervisor !== undefined) {
    writeFileAtomic(join(run.dir, "stop"), "stop\n", { mode: 0o644, temp: "unique" });
    say(`asked the launch supervisor (pid ${supervisor.pid}) to stop`);
    const gone = await until("the supervisor to stop", async () => !(await stillOurs(supervisor)), 30_000).catch(() => false);
    if (!gone) say("the supervisor did not stop in 30 s: stopping its processes by pid");
  }
  const stillLive: number[] = [];
  for (const p of run.pids()) if (await stillOurs(p)) stillLive.push(p.pid);
  for (const d of descendants(await processTable(), stillLive).reverse()) {
    say(`descendant ${d.pid} (parent ${d.ppid}): ${await stopPid({ pid: d.pid, what: "descendant", marker: d.command.slice(0, 80) }, 5_000)}`);
  }
  for (const p of run.pids().reverse()) {
    const r = await stopPid(p);
    if (r !== "gone") say(`${p.what} pid ${p.pid}: ${r}`);
  }
  if (pathExists(join(run.dir, "stop"))) removeFile(join(run.dir, "stop"));
  for (const p of run.pids()) {
    const alive = await stillOurs(p);
    clean &&= !alive;
    if (alive) say(`FAIL  ${p.what} pid ${p.pid} is STILL RUNNING`);
  }
  say(`${clean ? "PASS" : "FAIL"}  every recorded process (${run.pids().length}) is gone`);
  if (state) {
    const l = await listeners(state.port);
    clean &&= l.length === 0;
    say(`${l.length === 0 ? "PASS" : "FAIL"}  port ${state.port} is ${l.length === 0 ? "free" : `held by ${l.join(",")}`}`);
  }
  const tmp = tempDir().replace(/\/+$/, "");
  const scratch = [...new Set([...run.scratches().map((x) => x.path), ...(state ? [state.installationRoot] : [])])];
  for (const d of scratch) {
    const rel = d.startsWith(`${tmp}/`) ? d.slice(tmp.length + 1) : "";
    const top = rel.split("/")[0] ?? "";
    const ours = rel !== "" && !rel.split("/").includes("..") && REMOVABLE_PREFIXES.some((p) => top.startsWith(p) && top.length > p.length);
    if (!ours) {
      clean = false;
      say(`FAIL  not removing ${d}: not a scratch folder of this run`);
      continue;
    }
    if (pathExists(d)) {
      await runProcess(["rm", "-rf", "--", d], { stdout: "ignore", timeoutMs: 30_000 });
      say(`removed scratch ${d}`);
    }
    const left = pathExists(d);
    clean &&= !left;
    if (left) say(`FAIL  scratch ${d} is still there`);
  }
  say(`${clean ? "PASS" : "FAIL"}  every scratch folder of this run (${scratch.length}) is gone`);
  if (state && state.status === "running") writeJson(run.statePath, { ...state, status: "stopped" });
  say(`evidence kept: ${run.dir}`);
  return clean;
}

import { dirname, join } from "node:path";
import { which } from "@agentic/kernel";
import { pathWithoutUv } from "../../../../test-setup/daemon-env.js";
import { Engine, type EngineOptions } from "../harness.js";
import { Installation, localModelSettings, REPO_ROOT as HARNESS_ROOT, type Daemon, type InstallationOptions } from "../safety-net/harness.js";
import { ScriptedModel, type Script } from "../safety-net/scripted-model.js";
import { transcript, type FlowCtx } from "./flow.js";
import { commandOf, descendants, envOf, isRealVoiceWorkerOrUv, listeners, processTable, until } from "./proc.js";
import { LIVE_ENGINE_PORT, writeText, type Run } from "./run.js";

const DAEMON_MARKER = "apps/daemon/src/index.ts";

export const FAKE_WORKER = join(HARNESS_ROOT, "packages/voice-worker/voice_worker.py");
export const FAKE_WORKER_CMD = JSON.stringify([which("python3") ?? "python3", FAKE_WORKER, "--fake"]);

export const CLAUDE_STAND_IN = "/usr/bin/false";

export function instanceEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    AGENTIC_VOICE_PREWARM: "0",
    AGENTIC_CLAUDE_BIN: CLAUDE_STAND_IN,
    ...extra,
    AGENTIC_VOICE_WORKER_CMD: FAKE_WORKER_CMD,
    PATH: pathWithoutUv(),
    UV_OFFLINE: "1",
    HF_HUB_OFFLINE: "1",
  };
}

export async function recordDaemon(run: Run, ctx: FlowCtx, port: number, what: string, marker = DAEMON_MARKER): Promise<number> {
  if (port === LIVE_ENGINE_PORT) throw new Error("a daemon got port 7777; refusing to go on");
  const [pid] = await until(`the pid listening on ${port}`, async () => {
    const l = await listeners(port);
    return l.length > 0 ? l : undefined;
  });
  if (pid === undefined) throw new Error("no daemon pid");
  run.recordPid({ pid, what: `${ctx.flow} ${what}`, marker });
  ctx.note(`${what}: pid ${pid} on 127.0.0.1:${port}`);
  const env = await envOf(pid, ["AGENTIC_VOICE_WORKER_CMD", "AGENTIC_VOICE_PREWARM"]);
  const fake = env["AGENTIC_VOICE_WORKER_CMD"] === FAKE_WORKER_CMD;
  ctx.check(`${what}: its voice worker is the fake one`, fake, env);
  if (!fake) throw new Error(`${what} (pid ${pid}) would start the real voice worker; stopped before anything else`);
  return pid;
}

export async function guardDescendants(run: Run, ctx: FlowCtx, daemonPid: number, what: string): Promise<{ pid: number; marker: string }[]> {
  const under = descendants(await processTable(), [daemonPid]);
  for (const p of under) run.recordPid({ pid: p.pid, what: `${ctx.flow} child of ${what} (${daemonPid})`, marker: p.command.slice(0, 80) });
  const bad = under.filter((p) => isRealVoiceWorkerOrUv(p.command));
  ctx.check(`${what}: no real voice worker and no \`uv run\` under it`, bad.length === 0, { under: under.map((p) => `${p.pid} ${p.command.slice(0, 120)}`), bad: bad.map((p) => p.pid) });
  return under.map((p) => ({ pid: p.pid, marker: p.command.slice(0, 80) }));
}

export async function afterStop(ctx: FlowCtx, seen: { pid: number; marker: string }[], what: string): Promise<void> {
  const alive = async (): Promise<number[]> => {
    const out: number[] = [];
    for (const p of seen) if ((await commandOf(p.pid))?.includes(p.marker) === true) out.push(p.pid);
    return out;
  };
  const left = await until(`what ${what} started to exit`, async () => ((await alive()).length === 0 ? [] : undefined), 10_000).catch(alive);
  ctx.check(`${what}: nothing it started outlived it`, left.length === 0, left);
}

export interface DaemonSetup {
  script: Script;
  settings?: Record<string, unknown>;
  connectors?: InstallationOptions["connectors"];
  env?: Record<string, string>;
}

export interface DaemonHandle {
  inst: Installation;
  model: ScriptedModel;
  daemon: Daemon;
  restart(): Promise<Daemon>;
}

export async function withDaemon(run: Run, ctx: FlowCtx, setup: DaemonSetup, drive: (h: DaemonHandle) => Promise<void>): Promise<void> {
  const model = new ScriptedModel(setup.script);
  const inst = new Installation({
    settings: localModelSettings(model.baseUrl, setup.settings ?? {}),
    ...(setup.connectors !== undefined ? { connectors: setup.connectors } : {}),
    env: instanceEnv(setup.env),
  });
  run.recordScratch(inst.root, `${ctx.flow} throwaway HOME (safety-net)`);
  ctx.note(`throwaway HOME ${inst.home}`);
  let pid: number | undefined;
  let seen: { pid: number; marker: string }[] = [];
  try {
    const handle: DaemonHandle = {
      inst,
      model,
      daemon: await inst.start(),
      restart: async () => {
        ctx.note("restart: stop the daemon, start a new one on the same data dir");
        if (pid !== undefined) seen = await guardDescendants(run, ctx, pid, "daemon before restart");
        handle.daemon = await inst.restart();
        await afterStop(ctx, seen, "daemon before restart");
        pid = await recordDaemon(run, ctx, handle.daemon.port, "daemon after restart");
        return handle.daemon;
      },
    };
    pid = await recordDaemon(run, ctx, handle.daemon.port, "daemon");
    await drive(handle);
  } finally {
    ctx.json("model-requests.json", model.requests);
    ctx.keepDataFiles(inst.dataDir);
    try {
      if (pid !== undefined) seen = await guardDescendants(run, ctx, pid, "daemon");
    } finally {
      await inst.dispose();
      await model.stop();
    }
    await afterStop(ctx, seen, "daemon");
    ctx.note("stopped the daemon and the scripted model; removed the throwaway HOME");
  }
}

export interface OverlayHandle {
  engine: Engine;
  model: ScriptedModel | undefined;
  frames: { dir: "up" | "down"; path: string; data: string; at: number }[];
}

export interface OverlaySetup {
  script?: Script;
  settings?: Record<string, unknown>;
  env?: Record<string, string>;
  initScripts?: string[];
  onboarded?: boolean;
}

export async function withOverlay(run: Run, ctx: FlowCtx, setup: OverlaySetup, drive: (h: OverlayHandle) => Promise<void>): Promise<void> {
  const model = setup.script === undefined ? undefined : new ScriptedModel(setup.script);
  const frames: OverlayHandle["frames"] = [];
  const opts: EngineOptions = {
    onFrame: (f) => frames.push({ dir: f.dir, path: f.path, at: f.at, data: typeof f.data === "string" ? f.data : `<${f.data.byteLength} bytes of audio>` }),
    env: instanceEnv(setup.env),
    ...(setup.initScripts !== undefined ? { initScripts: setup.initScripts } : {}),
  };
  if (model !== undefined) {
    opts.llmProvider = null;
    opts.settings = localModelSettings(model.baseUrl, setup.settings ?? {});
  } else if (setup.settings !== undefined) {
    opts.settings = setup.settings;
  }
  let engine: Engine | undefined;
  let pid: number | undefined;
  try {
    engine = await Engine.start(opts);
    run.recordScratch(dirname(engine.dataDir), `${ctx.flow} throwaway HOME (overlay harness)`);
    ctx.note(`overlay in Chromium, daemon data dir ${engine.dataDir}`);
    pid = await recordDaemon(run, ctx, engine.port, "daemon (dev, for the overlay)");
    if (setup.onboarded !== false) {
      await engine.context.addInitScript(() => {
        const page = globalThis as unknown as { localStorage: Storage; top: unknown };
        if (page.top === globalThis) page.localStorage.setItem("engine.ui.onboarded", "1");
      });
    }
    await drive({ engine, model, frames });
    const errors = [...engine.pageErrors].flatMap(([w, errs]) => errs.map((x) => `${w}: ${x}`));
    ctx.check("no page threw an error", errors.length === 0, errors.join(" | "));
  } finally {
    ctx.text("ws-transcript.jsonl", transcript(frames));
    try {
      if (engine !== undefined) {
        ctx.json("shell-calls.json", engine.calls);
        writeText(join(ctx.dir, "daemon.log"), engine.log);
        ctx.keepDataFiles(engine.dataDir);
        let seen: { pid: number; marker: string }[] = [];
        try {
          if (pid !== undefined) seen = await guardDescendants(run, ctx, pid, "daemon");
        } finally {
          await engine.stop().catch((e: unknown) => ctx.check("the daemon stopped cleanly", false, String(e)));
        }
        await afterStop(ctx, seen, "daemon");
      }
    } finally {
      if (model !== undefined) {
        ctx.json("model-requests.json", model.requests);
        await model.stop();
      }
    }
    ctx.note("closed the pages, stopped the daemon, removed the throwaway HOME");
  }
}

export function mainFrames(h: OverlayHandle): { type?: string; reason?: string; payload?: { tool?: string } }[] {
  return h.frames.filter((f) => f.path === "/" && f.dir === "down").map((f) => JSON.parse(f.data) as { type?: string });
}

export function settingsOf(e: Engine): Record<string, unknown> {
  const raw = e.readData("settings.json");
  return raw === undefined ? {} : (JSON.parse(raw) as Record<string, unknown>);
}

export async function engineApi<T = unknown>(e: Engine, method: string, path: string, json?: unknown): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = { authorization: `Bearer ${e.token}`, origin: "tauri://localhost" };
  if (json !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`http://127.0.0.1:${e.port}${path}`, { method, headers, ...(json !== undefined ? { body: JSON.stringify(json) } : {}) });
  const text = await res.text();
  return { status: res.status, body: (text === "" ? null : JSON.parse(text)) as T };
}

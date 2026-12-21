/**
 * F12, the built Mac app, as far as it can be driven without touching the owner's live Engine:
 * the daemon executable the app bundles (Contents/MacOS/agentic-daemon) is started the way the
 * shell starts it (sidecar.rs: a data dir, AGENTIC_PARENT_PID-free here, stdout+stderr into a log),
 * but on a throwaway HOME and an ephemeral port, with the scripted model. A typed turn, Settings
 * and the token gate are driven through it, then it is stopped as Quit stops it (SIGTERM).
 *
 * The app's shell itself is NOT started: it always uses 127.0.0.1:7777 (sidecar.rs DAEMON_ADDR)
 * and would attach to a live Engine there. That part stays on the manual checklist.
 *
 * `--build` first rebuilds the sidecar from this checkout (`bun run --cwd apps/daemon build:sidecar`,
 * a few minutes; it refuses to fetch anything: the pinned archives must already be in target/).
 */
import { join } from "node:path";
import { ensureDir, hostEnv, hostExecPath, listFiles, pathExists, readText, runProcess, serve, startProcess, tempDir, writeFileAtomic } from "@agentic/kernel";
import { modelServerReleaseFor, parseRustHostTriple, UV_VERSION, uvReleaseFor } from "../../../../apps/daemon/scripts/build-sidecar-lib.js";
import { ALLOWED_ORIGIN, localModelSettings, MainSocket } from "../safety-net/harness.js";
import { lastUserText, ScriptedModel } from "../safety-net/scripted-model.js";
import { Blocked, transcript, type FlowCtx } from "./flow.js";
import { bunTest } from "./flows-daemon.js";
import { afterStop, guardDescendants, instanceEnv, recordDaemon } from "./instances.js";
import { listeners, stopPid, until } from "./proc.js";
import { REPO_ROOT, SCRATCH_PREFIX, type Run } from "./run.js";

const TAURI = join(REPO_ROOT, "apps/overlay/src-tauri");
const APP = join(TAURI, "target/release/bundle/macos/overlay.app");
const APP_DAEMON = join(APP, "Contents/MacOS/agentic-daemon");
const APP_ORT = join(APP, "Contents/Resources/ort-wasm");

/**
 * The build's Rust toolchain lives under the user's own HOME (rustup's proxies find it there), but
 * this process runs on a throwaway HOME. Only the toolchain folders are pointed back at it.
 */
let toolchainHome: string | undefined;
export function setToolchainHome(home: string | undefined): void {
  toolchainHome = home;
}
/** This process's environment plus the toolchain folders, without unset entries. */
function buildEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(hostEnv())) if (v !== undefined) env[k] = v;
  return { ...env, ...toolchainEnv() };
}
function toolchainEnv(): Record<string, string> {
  if (toolchainHome === undefined) return {};
  const env: Record<string, string> = {};
  if (pathExists(join(toolchainHome, ".rustup"))) env["RUSTUP_HOME"] = join(toolchainHome, ".rustup");
  if (pathExists(join(toolchainHome, ".cargo"))) env["CARGO_HOME"] = join(toolchainHome, ".cargo");
  return env;
}

async function freePort(): Promise<number> {
  const s = serve({ port: 0, fetch: () => new Response() });
  const p = s.port;
  await s.stop(true);
  if (p === undefined) throw new Error("no free port");
  return p;
}

/**
 * build:sidecar fetches a pinned archive unless target/ holds one with the pinned SHA-256. Refuse
 * unless every archive it will want is already there, by the same names and digests, so it never
 * reaches the network.
 */
async function archivesCached(ctx: FlowCtx): Promise<void> {
  const rustc = startProcess(["rustc", "-vV"], { env: buildEnv(), stdout: "pipe", stderr: "ignore" });
  const [rustcOut] = await Promise.all([new Response(rustc.stdout).text(), rustc.exited]);
  const triple = parseRustHostTriple(rustcOut);
  if (triple === null) throw new Blocked("rustc -vV gave no host triple (the build needs a Rust toolchain)");
  const uv = uvReleaseFor(triple);
  const server = modelServerReleaseFor(triple);
  const wanted = [
    ...(uv !== null ? [{ file: `${uv.dir}-${UV_VERSION}.tar.gz`, sha256: uv.sha256 }] : []),
    ...(server !== null ? [{ file: `${server.dir}-${triple}.tar.gz`, sha256: server.sha256 }] : []),
  ];
  for (const w of wanted) {
    const path = join(TAURI, "target", w.file);
    const sum = pathExists(path) ? await runProcess(["shasum", "-a", "256", path], { stdout: "pipe", timeoutMs: 30_000 }) : null;
    const got = (sum?.stdout ?? "").split(" ")[0] ?? "";
    ctx.note(`cached ${w.file}: ${got === w.sha256 ? "pinned digest" : got === "" ? "missing" : "digest differs"}`);
    if (got !== w.sha256) throw new Blocked(`target/${w.file} is missing or not the pinned one: build:sidecar would download it. Run \`bun run build:app\` yourself once`);
  }
}

async function buildSidecar(ctx: FlowCtx): Promise<string> {
  await archivesCached(ctx);
  ctx.note("bun run --cwd apps/daemon build:sidecar (a few minutes)");
  const proc = startProcess([hostExecPath(), "run", "--cwd", "apps/daemon", "build:sidecar"], { cwd: REPO_ROOT, env: buildEnv(), stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  ctx.text("build-sidecar.log", `${out}${err}`);
  if (code !== 0) throw new Error(`build:sidecar failed (${code}); see build-sidecar.log`);
  const built = listFiles(join(TAURI, "target/sidecar")).find((f) => f.name.startsWith("agentic-daemon-"));
  if (built === undefined) throw new Error("build:sidecar made no agentic-daemon-<triple>");
  return join(TAURI, "target/sidecar", built.name);
}

/** The binary's modification time and the HEAD commit's time, in seconds since the epoch. */
async function buildAndHeadTimes(binary: string): Promise<{ builtAt: number; head: string; headAt: number }> {
  const stat = await runProcess(["stat", "-f", "%m", binary], { stdout: "pipe", timeoutMs: 5_000 });
  const head = await runProcess(["git", "-C", REPO_ROOT, "log", "-1", "--format=%h %ct"], { stdout: "pipe", timeoutMs: 5_000 });
  const [sha = "", ct = ""] = (head.stdout ?? "").trim().split(" ");
  const builtAt = Number((stat.stdout ?? "").trim());
  const headAt = Number(ct);
  if (!Number.isFinite(builtAt) || !Number.isFinite(headAt) || builtAt === 0 || headAt === 0) throw new Error(`could not read the build or HEAD time (stat: ${stat.stdout ?? ""}, git: ${head.stdout ?? ""})`);
  return { builtAt, head: sha, headAt };
}

const iso = (secs: number): string => new Date(secs * 1000).toISOString();

export async function f12BuiltApp(run: Run, ctx: FlowCtx, build: boolean): Promise<void> {
  let binary = APP_DAEMON;
  if (build) {
    binary = await buildSidecar(ctx);
  } else if (!pathExists(APP_DAEMON)) {
    throw new Blocked(`no built app at ${APP}: run \`bun run build:app\` (reads your signing identities from the Keychain, so the owner runs it), or pass --build to rebuild only the daemon executable`);
  }
  const t = await buildAndHeadTimes(binary);
  ctx.json("binary.json", { binary, builtAt: iso(t.builtAt), checkoutHead: t.head, headCommittedAt: iso(t.headAt), stale: t.builtAt < t.headAt });
  ctx.note(`daemon executable ${binary}, built ${iso(t.builtAt)}; checkout ${t.head} committed ${iso(t.headAt)}`);
  // A binary older than the checkout's last commit does not run this checkout's code: driving it
  // would prove an older Engine. (The working tree's uncommitted changes are not compared.)
  if (t.builtAt < t.headAt) throw new Blocked(`stale build: ${iso(t.builtAt)} < HEAD ${iso(t.headAt)}; run drive F12 --build`);

  const model = new ScriptedModel((req) => ({ text: `Engine heard: ${lastUserText(req)}` }));
  const scratch = join(tempDir(), `${SCRATCH_PREFIX}${run.id}`, `f12-${crypto.randomUUID().slice(0, 8)}`);
  run.recordScratch(scratch, "F12 throwaway HOME (bundled daemon)");
  const home = join(scratch, "home");
  const dataDir = join(home, ".agentic-engine");
  ensureDir(dataDir, { mode: 0o700 });
  writeFileAtomic(join(dataDir, "settings.json"), JSON.stringify(localModelSettings(model.baseUrl)), { mode: 0o600, temp: "unique" });
  const port = await freePort();
  const env: Record<string, string> = {
    HOME: home,
    AGENTIC_DATA_DIR: dataDir,
    AGENTIC_DAEMON_PORT: String(port),
    TZ: Intl.DateTimeFormat().resolvedOptions().timeZone,
    EMBEDDING_PROVIDER: "none",
    ...instanceEnv(),
    AGENTIC_MODEL_TOOLS: "1",
    ...(pathExists(APP_ORT) ? { AGENTIC_ORT_WASM_DIR: APP_ORT } : {}),
  };
  const proc = startProcess([binary], { cwd: scratch, env, stdout: "pipe", stderr: "pipe" });
  const log = { text: "" };
  const drain = async (s: ReadableStream<Uint8Array>): Promise<void> => {
    const dec = new TextDecoder();
    for await (const c of s) log.text += dec.decode(c);
  };
  const drained = Promise.all([drain(proc.stdout), drain(proc.stderr)]).catch(() => undefined);
  try {
    const tokenFile = join(dataDir, "auth-token");
    await until("the bundled daemon to listen", async () => {
      if (proc.exitCode !== null) throw new Error(`the bundled daemon exited (${proc.exitCode}): ${log.text.slice(-2000)}`);
      return pathExists(tokenFile) && (await listeners(port)).length > 0 ? true : undefined;
    }, 30_000);
    const pid = await recordDaemon(run, ctx, port, "bundled daemon executable", binary);
    ctx.check("the bundled daemon starts and listens on 127.0.0.1 (its pid owns the port)", pid === proc.pid, { pid, started: proc.pid });
    const token = readText(tokenFile).trim();
    const noToken = await fetch(`http://127.0.0.1:${port}/settings`, { headers: { origin: ALLOWED_ORIGIN } });
    await noToken.arrayBuffer();
    ctx.check("without the token it refuses (401)", noToken.status === 401, noToken.status);
    const view = await fetch(`http://127.0.0.1:${port}/settings`, { headers: { origin: ALLOWED_ORIGIN, authorization: `Bearer ${token}` } });
    const body = (await view.json()) as { settings?: { models?: { brain?: string } }; status?: { keys?: { name: string; state: string }[] } };
    ctx.json("settings-view.json", { status: view.status, brain: body.settings?.models?.brain, keys: body.status?.keys?.map((k) => ({ name: k.name, state: k.state })) });
    ctx.check("GET /settings answers with the settings.json it was given", view.status === 200 && (body.settings?.models?.brain ?? "").endsWith("@scripted"), body.settings?.models?.brain);
    const main = await MainSocket.open(`ws://127.0.0.1:${port}/`, token);
    try {
      const r = await main.turn("hello from the built app", { timeoutMs: 30_000 });
      ctx.text("ws-transcript.jsonl", transcript(main.frames));
      ctx.check("F1 through it: a typed turn is answered by the model", r.text === "Engine heard: hello from the built app", r.text);
    } finally {
      await main.close();
    }
    const seen = await guardDescendants(run, ctx, pid, "bundled daemon");
    const stopped = await stopPid({ pid: proc.pid, what: "bundled daemon", marker: binary }, 12_000);
    await proc.exited;
    await afterStop(ctx, seen, "bundled daemon");
    ctx.check("Quit (SIGTERM) stops it, and its port is free", stopped !== "killed" && (await listeners(port)).length === 0, { stopped, exit: proc.exitCode, signal: proc.signalCode });
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
    await proc.exited;
    await drained;
    ctx.text("daemon.log", log.text);
    ctx.json("model-requests.json", model.requests);
    await model.stop();
    await runProcess(["rm", "-rf", "--", scratch], { stdout: "ignore", timeoutMs: 30_000 });
  }
  // The app's own build checks (signing settings, bundle config) are its unit tests.
  const r = await bunTest(["apps/daemon/scripts/build-app-signing.test.ts", "apps/daemon/scripts/build-sidecar-lib.test.ts"]);
  ctx.text("bun-test-build-scripts.txt", r.output);
  ctx.check("the build scripts' own tests pass", r.code === 0, r.output.split("\n").filter((l) => /\bpass\b|\bfail\b/.test(l)).slice(-3).join(" "));
}

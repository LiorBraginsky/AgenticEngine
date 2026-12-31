import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, extname, resolve, normalize, sep } from "node:path";
import { chromium, errors, type Browser, type BrowserContext, type Page, type WebSocketRoute } from "playwright-core";
import { DAEMON_HOST, DAEMON_PORT } from "@agentic/contracts";
import { daemonEnv } from "../../../test-setup/daemon-env.js";
import { tauriShim } from "./tauri-shim.js";
import { freePort } from "./free-port.js";

export const REPO_ROOT = resolve(import.meta.dir, "../../..");
const OVERLAY_DIR = join(REPO_ROOT, "apps/overlay");
const DAEMON_ENTRY = join(REPO_ROOT, "apps/daemon/src/index.ts");
const PAGE_ORIGIN = "http://localhost:1420";
const OVERLAY_DAEMON = `${DAEMON_HOST}:${DAEMON_PORT}`;
export const FAKE_ANTHROPIC_KEY = "sk-ant-test-e2e-not-a-real-key";

export const SCREENSHOT_DIR = process.env.E2E_SCREENSHOT_DIR ?? join(REPO_ROOT, "packages/e2e/artifacts");

const MIME: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2", ".wasm": "application/wasm",
};

let built: Promise<string> | undefined;
let builtDir: string | undefined;

export function buildOverlay(): Promise<string> {
  built ??= (async () => {
    const out = mkdtempSync(join(tmpdir(), "e2e-overlay-"));
    builtDir = out;
    const proc = Bun.spawn(["bun", "x", "vite", "build", "--outDir", out, "--emptyOutDir", "--bypass-lock", "--logLevel", "error"], {
      cwd: OVERLAY_DIR, stdout: "pipe", stderr: "pipe",
    });
    const code = await proc.exited;
    if (code !== 0) throw new Error(`overlay build failed (${code}): ${await new Response(proc.stderr).text()}`);
    return out;
  })();
  return built;
}

function chromiumLaunchOptions(): { executablePath?: string; channel?: string } {
  const fromEnv = process.env.E2E_CHROMIUM_PATH;
  if (fromEnv) return { executablePath: fromEnv };
  const base = "/opt/pw-browsers";
  if (existsSync(base)) {
    for (const d of readdirSync(base).filter((n) => /^chromium-\d+$/.test(n)).sort().reverse()) {
      for (const sub of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
        const p = join(base, d, sub);
        if (existsSync(p)) return { executablePath: p };
      }
    }
  }
  return { channel: "chrome" };
}

export function launchHint(e: unknown): string {
  return e instanceof errors.TimeoutError
    ? "It was found but did not answer within 60 s (e.g. on a locked or sleeping Mac): unlock the screen, or retry with E2E_HEADED=1."
    : "Install Google Chrome or set E2E_CHROMIUM_PATH.";
}

let browser: Promise<Browser> | undefined;
export function getBrowser(): Promise<Browser> {
  const opts = chromiumLaunchOptions();
  const headless = process.env.E2E_HEADED !== "1";
  browser ??= chromium.launch({ ...opts, headless, timeout: 60_000, args: ["--autoplay-policy=no-user-gesture-required", `--host-resolver-rules=MAP ${OVERLAY_DAEMON} ~NOTFOUND`] }).catch((e: unknown) => {
    browser = undefined;
    const which = opts.executablePath ?? `channel ${opts.channel}`;
    throw new Error(`could not start Chromium (${which}). ${launchHint(e)} ${String(e)}`);
  });
  return browser;
}
export async function closeBrowser(): Promise<void> {
  try {
    if (browser) await (await browser).close().catch(() => {});
  } finally {
    browser = undefined;
    if (builtDir !== undefined) rmSync(builtDir, { recursive: true, force: true });
    built = undefined;
    builtDir = undefined;
  }
}

export async function waitFor<T>(what: string, probe: () => T | undefined | Promise<T | undefined>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await probe();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}

export interface ShellCall { from: string; cmd: string; args: Record<string, unknown> }
export type ShellHandler = (call: ShellCall) => unknown;

export interface EngineOptions {
  savedAnthropicKey?: boolean;
  llmProvider?: string | null;
  settings?: Record<string, unknown>;
  realHome?: boolean;
  env?: Record<string, string>;
  onFrame?: FrameTap;
  initScripts?: string[];
  memoryQuestion?: boolean;
}

export const STOP_GRACE_MS = 10_000;
export const CLEANUP_LIMIT_MS = 30_000;

export type FrameTap = (f: { dir: "up" | "down"; path: string; data: string | Buffer; at: number }) => void;

export class Engine {
  readonly calls: ShellCall[] = [];
  readonly handlers = new Map<string, ShellHandler>();
  private readonly pages = new Map<string, Page>();

  private constructor(
    private readonly proc: Bun.Subprocess<"ignore", "pipe", "pipe">,
    private readonly scratch: string,
    readonly home: string,
    readonly dataDir: string,
    readonly port: number,
    readonly token: string,
    private readonly dist: string,
    readonly context: BrowserContext,
    private readonly daemonLog: { text: string },
    private readonly opts: EngineOptions,
  ) {
    this.handlers.set("read_auth_token", () => this.token);
    this.handlers.set("plugin:app|version", () => "0.0.0-e2e");
    this.handlers.set("voice_muted", () => false);
    this.handlers.set("apply_hotkeys", () => ({}));
    this.handlers.set("restart_daemon", () => ({ ok: true }));
  }

  static async start(opts: EngineOptions = {}): Promise<Engine> {
    const dist = await buildOverlay();
    const realHome = opts.realHome === true ? process.env.HOME : undefined;
    if (opts.realHome === true && (realHome === undefined || realHome === "")) throw new Error("realHome: HOME is not set");
    const scratch = mkdtempSync(join(tmpdir(), "e2e-home-"));
    const home = realHome ?? scratch;
    const dataDir = join(scratch, ".agentic-engine");
    mkdirSync(dataDir, { recursive: true });
    const port = await freePort();
    const llm = opts.llmProvider === undefined ? "mock" : opts.llmProvider;
    const env = daemonEnv({ home, dataDir, port, live: realHome !== undefined }, {
      AGENTIC_ENV: "dev",
      ...(realHome === undefined ? { MEMORY_PROVIDER: "dumb-tail" } : {}),
      ...opts.env,
      ...(llm !== null ? { LLM_PROVIDER: llm } : {}),
      ...(opts.savedAnthropicKey === true ? { AGENTIC_ENV: "dev", ANTHROPIC_API_KEY: FAKE_ANTHROPIC_KEY } : {}),
    });
    if (opts.settings !== undefined) writeFileSync(join(dataDir, "settings.json"), JSON.stringify(opts.settings));
    const proc = Bun.spawn(["bun", "--no-env-file", "run", DAEMON_ENTRY], { cwd: REPO_ROOT, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const log = { text: "" };
    void drain(proc.stdout, (s) => { log.text += s; });
    void drain(proc.stderr, (s) => { log.text += s; });
    const tokenFile = join(dataDir, "auth-token");
    let context: BrowserContext | undefined;
    try {
      await waitFor("the daemon to listen", async () => {
        if (proc.exitCode !== null) throw new Error(`daemon exited (${proc.exitCode}):\n${log.text}`);
        if (!existsSync(tokenFile)) return undefined;
        try { await fetch(`http://127.0.0.1:${port}/`); return true; } catch { return undefined; }
      }, 20_000);
      const token = readFileSync(tokenFile, "utf8").trim();
      context = await (await getBrowser()).newContext({ viewport: { width: 900, height: 640 } });
      context.setDefaultTimeout(10_000);
      const engine = new Engine(proc, scratch, home, dataDir, port, token, dist, context, log, opts);
      await engine.wire();
      if (opts.savedAnthropicKey === true) {
        await context.route((u) => u.host === OVERLAY_DAEMON && u.pathname === "/settings/remote-models" && u.searchParams.get("provider") === "anthropic", (route) =>
          route.fulfill({ json: { reachable: false, reason: "unreachable" }, headers: { "access-control-allow-origin": "*" } }));
      }
      return engine;
    } catch (e) {
      await context?.close().catch(() => {});
      await killAndWait(proc);
      rmSync(scratch, { recursive: true, force: true });
      throw e;
    }
  }

  get log(): string { return this.daemonLog.text; }

  private async wire(): Promise<void> {
    const ctx = this.context;
    await ctx.exposeBinding("__e2eInvoke", async (_src, call: ShellCall) => {
      this.calls.push(call);
      const h = this.handlers.get(call.cmd);
      return h ? await h(call) : null;
    });
    await ctx.exposeBinding("__e2eEmit", async (_src, e: { from: string; cmd: string; args: { event: string; payload: unknown; target?: { label?: string } } }) => {
      this.calls.push({ from: e.from, cmd: e.cmd, args: e.args as unknown as Record<string, unknown> });
      const only = e.cmd === "plugin:event|emit_to" ? e.args.target?.label : undefined;
      await Promise.all([...this.pages.values()].filter((page) => !page.isClosed()).map((page) =>
        page.evaluate(([ev, p, to]) => {
          (globalThis as unknown as { __e2eDeliver(e: unknown, p: unknown, only?: string): void }).__e2eDeliver(ev, p, to);
        }, [e.args.event, e.args.payload, only] as const).catch(() => {})));
    });
    await ctx.route((u) => u.origin === PAGE_ORIGIN, async (route) => {
      const path = normalize(decodeURIComponent(new URL(route.request().url()).pathname)).replace(/^\/+/, "");
      const file = join(this.dist, path === "" ? "index.html" : path);
      if (!file.startsWith(this.dist + sep) || !existsSync(file)) return route.fulfill({ status: 404, body: "not found" });
      return route.fulfill({ status: 200, body: readFileSync(file), contentType: MIME[extname(file)] ?? "application/octet-stream" });
    });
    await ctx.route((u) => u.host === OVERLAY_DAEMON && u.protocol === "http:", async (route) => {
      const url = route.request().url().replace(OVERLAY_DAEMON, `127.0.0.1:${this.port}`);
      try {
        const res = await route.fetch({ url });
        await route.fulfill({ response: res });
      } catch (err) {
        if (!this.stopping) throw err;
      }
    });
    await ctx.routeWebSocket((u) => u.host === OVERLAY_DAEMON, (ws) => this.proxySocket(ws));
  }

  private proxySocket(ws: WebSocketRoute): void {
    const target = ws.url().replace(OVERLAY_DAEMON, `127.0.0.1:${this.port}`);
    const up = new WebSocket(target, { protocols: [this.token], headers: { Origin: PAGE_ORIGIN } } as unknown as string[]);
    const queued: (string | Buffer)[] = [];
    const dbg = process.env.E2E_DEBUG ? (...a: unknown[]) => console.log("[e2e ws]", ...a) : () => {};
    dbg("open");
    up.onerror = () => { dbg("upstream error"); void ws.close({ code: 4000, reason: "e2e proxy: daemon unreachable" }).catch(() => {}); };
    up.onopen = () => { dbg("upstream open"); for (const m of queued.splice(0)) up.send(m); };
    const path = new URL(target).pathname;
    const tap = this.opts.onFrame;
    ws.onMessage((m) => { dbg("frame to daemon"); tap?.({ dir: "up", path, data: m, at: Date.now() }); if (up.readyState === WebSocket.OPEN) up.send(m); else queued.push(m); });
    up.onmessage = (e: MessageEvent) => {
      dbg("frame from daemon");
      const data = typeof e.data === "string" ? e.data : Buffer.from(e.data as ArrayBuffer);
      tap?.({ dir: "down", path, data, at: Date.now() });
      ws.send(data);
    };
    up.onclose = (e: CloseEvent) => { dbg("upstream closed"); void ws.close(closable(e.code) ? { code: e.code, reason: e.reason } : {}).catch(() => {}); };
    ws.onClose((code) => { up.close(code !== undefined && closable(code) ? code : 1000); });
  }

  async open(label: string, html: string): Promise<Page> {
    const page = await this.context.newPage();
    this.pages.set(label, page);
    this.pageErrors.set(label, []);
    page.on("pageerror", (err) => this.pageErrors.get(label)?.push(String(err)));
    await page.addInitScript(tauriShim(label));
    if (this.opts.memoryQuestion !== true) await page.addInitScript(`if (window.top === window) localStorage.setItem("engine.ui.memory-asked", "1")`);
    for (const script of this.opts.initScripts ?? []) await page.addInitScript(script);
    await page.goto(`${PAGE_ORIGIN}/${html}`);
    return page;
  }

  readonly pageErrors = new Map<string, string[]>();

  callsOf(cmd: string): ShellCall[] { return this.calls.filter((c) => c.cmd === cmd); }

  readData(name: string): string | undefined {
    const p = join(this.dataDir, name);
    return existsSync(p) ? readFileSync(p, "utf8") : undefined;
  }

  async shot(page: Page, name: string): Promise<void> {
    const dir = process.env.E2E_SCREENSHOT_DIR ?? SCREENSHOT_DIR;
    mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: join(dir, `${name}.png`) });
  }

  private stopping = false;

  async stop(): Promise<void> {
    this.stopping = true;
    await this.context.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
    await this.context.close().catch(() => {});
    const quit = await killAndWait(this.proc);
    rmSync(this.scratch, { recursive: true, force: true });
    if (quit !== "clean") throw new Error(`the daemon ${quit}. Its log ends with:\n${this.log.slice(-4_000)}`);
  }
}

export function settled(page: Page): Promise<void> {
  return page.evaluate(async (roundTrips) => {
    const { invoke } = (globalThis as unknown as { __TAURI_INTERNALS__: { invoke(cmd: string): Promise<unknown> } }).__TAURI_INTERNALS__;
    for (let i = 0; i < roundTrips; i += 1) await invoke("e2e_everything_asked_before_this_has_arrived");
  }, 10);
}

function closable(code: number): boolean {
  return code === 1000 || (code >= 3000 && code <= 4999);
}

async function killAndWait(proc: Bun.Subprocess): Promise<string> {
  if (proc.exitCode !== null || proc.signalCode !== null) return "clean";
  proc.kill("SIGTERM");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gone = await Promise.race([
    proc.exited.then(() => true),
    new Promise<boolean>((r) => { timer = setTimeout(() => r(false), STOP_GRACE_MS); }),
  ]);
  clearTimeout(timer);
  if (!gone) {
    proc.kill("SIGKILL");
    await proc.exited;
    return `did not quit within ${STOP_GRACE_MS} ms of SIGTERM and was killed`;
  }
  return proc.exitCode === null || proc.exitCode === 0 ? "clean" : `could not stop cleanly and exited with code ${proc.exitCode}`;
}

async function drain(stream: ReadableStream<Uint8Array>, onText: (s: string) => void): Promise<void> {
  const dec = new TextDecoder();
  try {
    for await (const chunk of stream) onText(dec.decode(chunk));
  } catch {}
}

export function runScript(main: (argv: readonly string[]) => number): void {
  process.exitCode = main(process.argv.slice(2));
}

export function readRepoText(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8");
}

function gitOut(args: readonly string[]): string {
  const proc = Bun.spawnSync(["git", ...args], { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString().trim()}`);
  return proc.stdout.toString();
}

export function gitShowAt(ref: string, path: string): string | null {
  if (gitOut(["ls-tree", "--name-only", "-z", ref, "--", path]) === "") return null;
  return gitOut(["show", `${ref}:${path}`]);
}

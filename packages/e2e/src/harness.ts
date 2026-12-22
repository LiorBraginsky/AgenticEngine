/**
 * L1 behavioural e2e harness (autonomous-testing plan, layer 1).
 *
 * Runs the REAL daemon (its own process, a throwaway data dir, the mock model) and the REAL
 * overlay frontend (a fresh `vite build`) in headless Chromium. Only the Tauri shell is stood in
 * for (tauri-shim.ts), and every app command the overlay sends it is recorded.
 *
 * No fixed ports are bound: the overlay's origin is http://localhost:1420 and it calls the daemon
 * address from @agentic/contracts (DAEMON_HOST:DAEMON_PORT), so the browser context routes both.
 * Pages are served from the build output, HTTP to the daemon address is forwarded to the daemon's
 * ephemeral port, and WebSockets to it are proxied there. So the suite runs next to a live Engine.
 * The proxy sends the daemon's own auth token and the dev Origin (http://localhost:1420), the same
 * two things the real webview sends in `tauri dev`; the daemon runs as a dev daemon (AGENTIC_ENV=dev),
 * the only kind that takes that Origin. Its token and Origin gates are not changed.
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, extname, resolve, normalize, sep } from "node:path";
import { chromium, errors, type Browser, type BrowserContext, type Page, type WebSocketRoute } from "playwright-core";
import { DAEMON_HOST, DAEMON_PORT } from "@agentic/contracts";
import { tauriShim } from "./tauri-shim.js";

export const REPO_ROOT = resolve(import.meta.dir, "../../..");
const OVERLAY_DIR = join(REPO_ROOT, "apps/overlay");
const DAEMON_ENTRY = join(REPO_ROOT, "apps/daemon/src/index.ts");
/** The overlay's dev origin; a dev daemon allows it (packages/kernel/src/http/origin.ts). */
const PAGE_ORIGIN = "http://localhost:1420";
/** Where the overlay thinks the daemon is (the daemon address contract). */
const OVERLAY_DAEMON = `${DAEMON_HOST}:${DAEMON_PORT}`;
/** An obvious fake (CLAUDE.md: fixtures use sk-ant-test-…). Never reaches a network. */
export const FAKE_ANTHROPIC_KEY = "sk-ant-test-e2e-not-a-real-key";

export const SCREENSHOT_DIR = process.env.E2E_SCREENSHOT_DIR ?? join(REPO_ROOT, "packages/e2e/artifacts");

const MIME: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2", ".wasm": "application/wasm",
};

// ── Overlay build (once per test process) ──────────────────────────────────────────────────────
let built: Promise<string> | undefined;
let builtDir: string | undefined;

/** `vite build` of the overlay into a temp dir; resolves with that dir. */
export function buildOverlay(): Promise<string> {
  built ??= (async () => {
    const out = mkdtempSync(join(tmpdir(), "e2e-overlay-"));
    builtDir = out;
    const proc = Bun.spawn(["bun", "x", "vite", "build", "--outDir", out, "--emptyOutDir", "--logLevel", "error"], {
      cwd: OVERLAY_DIR, stdout: "pipe", stderr: "pipe",
    });
    const code = await proc.exited;
    if (code !== 0) throw new Error(`overlay build failed (${code}): ${await new Response(proc.stderr).text()}`);
    return out;
  })();
  return built;
}

// ── Browser ─────────────────────────────────────────────────────────────────────────────────────
/** A Chromium to drive: E2E_CHROMIUM_PATH, else the image's Playwright Chromium, else Chrome. */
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
  return { channel: "chrome" }; // GitHub's ubuntu images and most Macs have Google Chrome
}

/** What to tell the developer when the browser does not start. */
export function launchHint(e: unknown): string {
  return e instanceof errors.TimeoutError
    ? "It was found but did not answer within 60 s (e.g. on a locked or sleeping Mac): unlock the screen, or retry with E2E_HEADED=1."
    : "Install Google Chrome or set E2E_CHROMIUM_PATH.";
}

let browser: Promise<Browser> | undefined;
export function getBrowser(): Promise<Browser> {
  const opts = chromiumLaunchOptions();
  // Autoplay without a gesture: the overlay's mic and speech AudioContexts start from a hotkey
  // event, not a click (in the app WKWebView allows it).
  // E2E_HEADED=1 opens a visible window (headless Chrome hung on a locked Mac, 2026-12-11).
  const headless = process.env.E2E_HEADED !== "1";
  browser ??= chromium.launch({ ...opts, headless, timeout: 60_000, args: ["--autoplay-policy=no-user-gesture-required"] }).catch((e: unknown) => {
    browser = undefined;
    const which = opts.executablePath ?? `channel ${opts.channel}`;
    throw new Error(`could not start Chromium (${which}). ${launchHint(e)} ${String(e)}`);
  });
  return browser;
}
/** Close the shared browser and remove the overlay build (call once, in afterAll). */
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

// ── Polling (no fixed sleeps; CLAUDE.md) ────────────────────────────────────────────────────────
export async function waitFor<T>(what: string, probe: () => T | undefined | Promise<T | undefined>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await probe();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}

// ── The shell stand-in ──────────────────────────────────────────────────────────────────────────
export interface ShellCall { from: string; cmd: string; args: Record<string, unknown> }
export type ShellHandler = (call: ShellCall) => unknown;
/** Return from a handler to make the overlay's invoke() reject with `error`. */
export const reject = (error: unknown): { __e2eError: unknown } => ({ __e2eError: error });

export interface EngineOptions {
  /** Put a (fake) Anthropic key where the daemon finds it, as if saved earlier. */
  savedAnthropicKey?: boolean;
  /**
   * LLM_PROVIDER for the daemon. Default "mock" (the offline test agent). null leaves it unset, as
   * in the packaged app, so the settings file decides which agent answers.
   */
  llmProvider?: string | null;
  /** A settings.json to put in the data dir before the daemon starts. */
  settings?: Record<string, unknown>;
  /**
   * Live suite only: run the daemon with the developer's real HOME (Keychain keys, Hugging Face
   * and uv caches are read from there) and the parent's environment. The data dir stays a
   * throwaway one, and stop() never removes HOME. Default false: a throwaway HOME.
   */
  realHome?: boolean;
  /** Extra environment for the daemon (e.g. AGENTIC_VOICE=1, AGENTIC_VOICE_WORKER_CMD). */
  env?: Record<string, string>;
  /** Sees every WebSocket frame the proxy forwards (`up` = page → daemon). Content stays in memory. */
  onFrame?: FrameTap;
  /** Init scripts added to every page before the overlay's own scripts (e.g. the mic stand-in). */
  initScripts?: string[];
}

/** A tap on the proxied sockets: `path` is the daemon path ("/" or "/voice"). */
export type FrameTap = (f: { dir: "up" | "down"; path: string; data: string | Buffer; at: number }) => void;

/** One Engine: a daemon process, a browser context, the windows opened in it. */
export class Engine {
  readonly calls: ShellCall[] = [];
  readonly handlers = new Map<string, ShellHandler>();
  private readonly pages = new Map<string, Page>();

  private constructor(
    private readonly proc: Bun.Subprocess<"ignore", "pipe", "pipe">,
    /** The throwaway dir this Engine owns (removed by stop()); holds the data dir. */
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
    const env: Record<string, string> = {
      // Live runs inherit the parent's environment (uv, caches) minus anything that would change
      // who answers behind settings.json's back; L1 gets only PATH.
      ...(realHome !== undefined ? inheritedEnv() : {}),
      // L1 never reaches uv: choosing a voice model runs `uv run ... snapshot_download`, and the
      // default voice worker is `uv run`, so with uv on PATH a plain `bun test` downloads from
      // the network. Live runs keep the parent's PATH.
      ...(realHome !== undefined ? { PATH: process.env.PATH ?? "" } : { PATH: pathWithoutUv(process.env.PATH ?? ""), UV_OFFLINE: "1", HF_HUB_OFFLINE: "1" }),
      // A throwaway HOME unless realHome: nothing the daemon does may touch the developer's files.
      HOME: home,
      AGENTIC_DATA_DIR: dataDir,
      AGENTIC_DAEMON_PORT: String(port),
      // The overlay page's dev Origin passes only a dev daemon, the one `tauri dev` runs with.
      AGENTIC_ENV: "dev",
      // L1 tests the UI, not distillation: the offline, deterministic distiller, chosen by name
      // (test-setup/test-isolation.ts does the same for in-process tests). Live runs use the app's.
      ...(realHome === undefined ? { MEMORY_PROVIDER: "dumb-tail" } : {}),
      ...opts.env,
    };
    const llm = opts.llmProvider === undefined ? "mock" : opts.llmProvider;
    if (llm !== null) env.LLM_PROVIDER = llm;
    if (opts.settings !== undefined) writeFileSync(join(dataDir, "settings.json"), JSON.stringify(opts.settings));
    if (opts.savedAnthropicKey === true) {
      // cloud-secrets.ts reads the env only in dev; the Keychain is never written.
      env.AGENTIC_ENV = "dev";
      env.ANTHROPIC_API_KEY = FAKE_ANTHROPIC_KEY;
    }
    // --no-env-file: a dev daemon reads keys from the env, so a .env in the repo root must not reach it.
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
      return engine;
    } catch (e) {
      // Nothing may outlive a failed start: no daemon, no context, no temp HOME.
      await context?.close().catch(() => {});
      await killAndWait(proc);
      rmSync(scratch, { recursive: true, force: true });
      throw e;
    }
  }

  /** The daemon's output so far (for a failure message). */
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
      for (const [label, page] of this.pages) {
        if (only !== undefined && label !== only) continue;
        if (page.isClosed()) continue;
        await page.evaluate(([ev, p]) => {
          (globalThis as unknown as { __e2eDeliver(e: unknown, p: unknown): void }).__e2eDeliver(ev, p);
        }, [e.args.event, e.args.payload] as const).catch(() => {/* a page mid-reload */});
      }
    });
    // Pages: the overlay's origin, served from the build output.
    await ctx.route((u) => u.origin === PAGE_ORIGIN, async (route) => {
      const path = normalize(decodeURIComponent(new URL(route.request().url()).pathname)).replace(/^\/+/, "");
      const file = join(this.dist, path === "" ? "index.html" : path);
      if (!file.startsWith(this.dist + sep) || !existsSync(file)) return route.fulfill({ status: 404, body: "not found" });
      return route.fulfill({ status: 200, body: readFileSync(file), contentType: MIME[extname(file)] ?? "application/octet-stream" });
    });
    // HTTP to the daemon: forwarded as is (Origin and Authorization included).
    await ctx.route((u) => u.host === OVERLAY_DAEMON && u.protocol === "http:", async (route) => {
      const url = route.request().url().replace(OVERLAY_DAEMON, `127.0.0.1:${this.port}`);
      try {
        const res = await route.fetch({ url });
        await route.fulfill({ response: res });
      } catch (err) {
        // Teardown race: the context closed while this request was in flight (seen once as
        // "Fetch response has been disposed"). Anything else is a real failure.
        if (!this.stopping) throw err;
      }
    });
    // WebSockets to the daemon: proxied, with the token and dev Origin the webview would send.
    await ctx.routeWebSocket((u) => u.host === OVERLAY_DAEMON, (ws) => this.proxySocket(ws));
  }

  private proxySocket(ws: WebSocketRoute): void {
    const target = ws.url().replace(OVERLAY_DAEMON, `127.0.0.1:${this.port}`);
    // Bun's WebSocket takes an options object with headers (a browser's cannot); lib.dom's
    // constructor type does not know it, hence the cast. Origin is what WKWebView sends in dev.
    // The route API does not expose the page's requested subprotocol, so the token is the one
    // read from the data dir; the overlay's own token handling is covered by its unit tests.
    const up = new WebSocket(target, { protocols: [this.token], headers: { Origin: PAGE_ORIGIN } } as unknown as string[]);
    const queued: (string | Buffer)[] = [];
    // E2E_DEBUG traces the socket's life only: no frame content, URL or code (frames carry the
    // user's prompt; CLAUDE.md: no prompts in logs).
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

  /**
   * Open an overlay window: `label` as Tauri names it (main, settings, widget), `html` the page.
   * Waits for the page to load; a page error fails the next `expectNoPageErrors()`.
   */
  async open(label: string, html: string): Promise<Page> {
    const page = await this.context.newPage();
    this.pages.set(label, page);
    this.pageErrors.set(label, []);
    page.on("pageerror", (err) => this.pageErrors.get(label)?.push(String(err)));
    await page.addInitScript(tauriShim(label));
    for (const script of this.opts.initScripts ?? []) await page.addInitScript(script);
    await page.goto(`${PAGE_ORIGIN}/${html}`);
    return page;
  }

  readonly pageErrors = new Map<string, string[]>();

  /** Calls of one shell command so far. */
  callsOf(cmd: string): ShellCall[] { return this.calls.filter((c) => c.cmd === cmd); }

  /** Read a file in the daemon's data dir (e.g. settings.json), or undefined. */
  readData(name: string): string | undefined {
    const p = join(this.dataDir, name);
    return existsSync(p) ? readFileSync(p, "utf8") : undefined;
  }

  async shot(page: Page, name: string): Promise<void> {
    const dir = process.env.E2E_SCREENSHOT_DIR ?? SCREENSHOT_DIR; // read now: the live runner sets it at start
    mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: join(dir, `${name}.png`) });
  }

  private stopping = false;

  async stop(): Promise<void> {
    this.stopping = true;
    await this.context.close().catch(() => {});
    await killAndWait(this.proc);
    // Only the scratch dir: with realHome, `home` is the developer's own HOME.
    rmSync(this.scratch, { recursive: true, force: true });
  }
}

/** `path` without any folder that holds `uv` or `uvx`. */
export function pathWithoutUv(path: string): string {
  return path.split(":").filter((d) => d !== "" && !existsSync(join(d, "uv")) && !existsSync(join(d, "uvx"))).join(":");
}

/** The parent's environment without engine overrides (LLM_PROVIDER, AGENTIC_*, *_API_KEY). */
function inheritedEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k === "LLM_PROVIDER" || k.startsWith("AGENTIC_") || k.endsWith("_API_KEY")) continue;
    out[k] = v;
  }
  return out;
}

/** Codes a WebSocket close frame may carry (1005/1006/1015 are reserved for "none"/abnormal). */
function closable(code: number): boolean {
  return code === 1000 || (code >= 3000 && code <= 4999);
}

/** SIGTERM, then SIGKILL after 5 s; resolves once the process is gone. No timer outlives it. */
async function killAndWait(proc: Bun.Subprocess): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  proc.kill("SIGTERM");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gone = await Promise.race([
    proc.exited.then(() => true),
    new Promise<boolean>((r) => { timer = setTimeout(() => r(false), 5_000); }),
  ]);
  clearTimeout(timer);
  if (!gone) { proc.kill("SIGKILL"); await proc.exited; }
}

/** An ephemeral port, released before it is returned (the daemon binds it right after). */
async function freePort(): Promise<number> {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const p = s.port;
  await s.stop(true);
  if (p === undefined) throw new Error("no free port");
  return p;
}

async function drain(stream: ReadableStream<Uint8Array>, onText: (s: string) => void): Promise<void> {
  const dec = new TextDecoder();
  try {
    for await (const chunk of stream) onText(dec.decode(chunk));
  } catch { /* stream already being read or closed */ }
}

/*
 * Repo scripts of this package (e.g. arch/baseline-guard.ts) reach git, files and the process only
 * through the helpers below, so no new file needs platform access. Commands are argument arrays.
 */

/** Runs a script's main with its command-line arguments and makes its result the exit code. */
export function runScript(main: (argv: readonly string[]) => number): void {
  process.exitCode = main(process.argv.slice(2));
}

/** A repo file's text in the working tree; `path` is repo-relative. */
export function readRepoText(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8");
}

function gitOut(args: readonly string[]): string {
  const proc = Bun.spawnSync(["git", ...args], { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString().trim()}`);
  return proc.stdout.toString();
}

/** A repo file's text at a git ref, or null when the ref has no such file. Throws on any other git failure. */
export function gitShowAt(ref: string, path: string): string | null {
  if (gitOut(["ls-tree", "--name-only", "-z", ref, "--", path]) === "") return null;
  return gitOut(["show", `${ref}:${path}`]);
}

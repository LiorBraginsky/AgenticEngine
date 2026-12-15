/**
 * Shared helper of the safety net (packages/e2e/src/safety-net/*.test.ts).
 *
 * An Installation is a throwaway HOME with an Engine data dir in it, as a user's Mac has one:
 * settings.json, connectors.json, Keychain items (in the fake store, see keychain-seed.ts). On it
 * runs the REAL daemon as its own process (`bun packages/daemon/src/index.ts`, as the app starts
 * it), with the voice worker in its deterministic `--fake` mode and the scripted model
 * (scripted-model.ts) on loopback. "After a restart" is stop() then start() on the same data dir.
 *
 * Under `bun test` every child process preloads test-setup/child-isolation.ts (BUN_OPTIONS), so
 * the daemon has the Keychain guard and its own in-memory fake Keychain; no real secret, no
 * network, no real model is reachable from here.
 *
 * Scenarios observe only what a user could: frames on the sockets, HTTP answers, files in the
 * data dir, processes. Every wait is event-driven with a deadline; everything opened is closed.
 */
import { expect } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseEnvelope } from "../../../protocol/src/index.js";
import { parseServerMessage, type ServerMessage } from "../../../voice-wire/src/index.js";
import type { SeedItem } from "./keychain-seed.js";

export const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const DAEMON_ENTRY = join(REPO_ROOT, "packages/daemon/src/index.ts");
const FAKE_WORKER = join(REPO_ROOT, "packages/voice-worker/voice_worker.py");
const SEED_PRELOAD = join(import.meta.dir, "keychain-seed.ts");
const SNAPSHOT_DIR = join(import.meta.dir, "snapshots-temp");

/** The overlay's production webview origin (allowlisted by the daemon). */
export const ALLOWED_ORIGIN = "tauri://localhost";
/** Any other web page. */
export const FOREIGN_ORIGIN = "https://foreign-site.example";
/** The Keychain service of a real installation. */
export const KEYCHAIN_SERVICE = "agentic-engine";
/** Name of the scripted model's endpoint in settings.json. */
export const ENDPOINT = "scripted";

// ── Waiting (no fixed sleeps) ─────────────────────────────────────────────────────────────────

/** Polls `probe` until it returns a value (not undefined/false), or throws after `timeoutMs`. */
export async function waitFor<T>(what: string, probe: () => T | undefined | false | Promise<T | undefined | false>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await probe();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(15);
  }
}

// ── Settings a user would have ────────────────────────────────────────────────────────────────

/** settings.json of a user whose brain is a local OpenAI-compatible model (the scripted one). */
export function localModelSettings(baseUrl: string, extra: Record<string, unknown> = {}, model = "scripted-brain"): Record<string, unknown> {
  return {
    agent: "llm",
    models: { brain: `openai-compat:${model}@${ENDPOINT}`, fast: null, memory: null },
    endpoints: { [ENDPOINT]: { baseUrl, profile: "generic" } },
    ...extra,
  };
}

// ── The installation ──────────────────────────────────────────────────────────────────────────

export interface InstallationOptions {
  /** settings.json: an object (written as JSON) or the file's exact text. Absent: no file. */
  settings?: Record<string, unknown> | string;
  /** connectors.json, as the app writes it. */
  connectors?: Record<string, unknown>;
  /** Items in the Keychain before the daemon starts (the fake store; seeded at every start). */
  keychain?: SeedItem[];
  /** Extra environment of the daemon process. */
  env?: Record<string, string>;
}

export class Installation {
  readonly root: string;
  readonly home: string;
  readonly dataDir: string;
  private daemon: Daemon | undefined;
  private readonly env: Record<string, string>;
  private readonly seedFile: string | undefined;

  constructor(opts: InstallationOptions = {}) {
    this.root = mkdtempSync(join(tmpdir(), "safety-net-"));
    this.home = join(this.root, "home");
    this.dataDir = join(this.home, ".agentic-engine");
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    if (opts.settings !== undefined) {
      this.writeData("settings.json", typeof opts.settings === "string" ? opts.settings : JSON.stringify(opts.settings, null, 2));
    }
    if (opts.connectors !== undefined) this.writeData("connectors.json", JSON.stringify(opts.connectors, null, 2));
    if (opts.keychain !== undefined) {
      this.seedFile = join(this.root, "keychain-seed.json");
      writeFileSync(this.seedFile, JSON.stringify(opts.keychain), { mode: 0o600 });
    }
    this.env = opts.env ?? {};
  }

  writeData(name: string, content: string): void {
    writeFileSync(join(this.dataDir, name), content, { mode: 0o600 });
  }

  /** A file in the throwaway root (outside the data dir), e.g. a stand-in program. */
  writeRoot(name: string, content: string, mode = 0o600): string {
    const p = join(this.root, name);
    writeFileSync(p, content, { mode });
    chmodSync(p, mode);
    return p;
  }

  async start(env: Record<string, string> = {}): Promise<Daemon> {
    if (this.daemon) throw new Error("already running");
    const seed: Record<string, string> = this.seedFile ? { SAFETY_NET_KEYCHAIN_SEED: this.seedFile, BUN_OPTIONS: `"--preload=${SEED_PRELOAD}"` } : {};
    this.daemon = await Daemon.spawn(this.home, this.dataDir, { ...this.env, ...seed, ...env });
    return this.daemon;
  }

  async stop(): Promise<void> {
    const d = this.daemon;
    this.daemon = undefined;
    if (d) await d.stop();
  }

  /** Stop the daemon and start a new one on the same data dir. */
  async restart(env: Record<string, string> = {}): Promise<Daemon> {
    await this.stop();
    return this.start(env);
  }

  async dispose(): Promise<void> {
    try {
      await this.stop();
    } finally {
      rmSync(this.root, { recursive: true, force: true });
    }
  }
}

// ── The daemon process ────────────────────────────────────────────────────────────────────────

export interface RequestOptions {
  /** The bearer token to send; null sends none. Default: the right one. */
  token?: string | null;
  /** The Origin header; null sends none. Default: the overlay's. */
  origin?: string | null;
  json?: unknown;
}

export class Daemon {
  private constructor(
    private readonly proc: Bun.Subprocess<"ignore", "pipe", "pipe">,
    readonly port: number,
    readonly token: string,
  ) {}

  static async spawn(home: string, dataDir: string, extra: Record<string, string>): Promise<Daemon> {
    const port = await freePort();
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "",
      HOME: home,
      AGENTIC_DATA_DIR: dataDir,
      AGENTIC_DAEMON_PORT: String(port),
      // Lexical memory only: the local embedding model is never loaded or fetched.
      EMBEDDING_PROVIDER: "none",
      // The voice worker in its deterministic, stdlib-only mode; started when a session needs it.
      AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", FAKE_WORKER, "--fake"]),
      AGENTIC_VOICE_PREWARM: "0",
      // The user's own switch: the local model calls tools.
      AGENTIC_MODEL_TOOLS: "1",
      ...extra,
    };
    const proc = Bun.spawn(["bun", DAEMON_ENTRY], { cwd: REPO_ROOT, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const output = { text: "" };
    void drain(proc.stdout, (s) => { output.text += s; });
    void drain(proc.stderr, (s) => { output.text += s; });
    const tokenFile = join(dataDir, "auth-token");
    try {
      await waitFor("the daemon to listen", async () => {
        if (proc.exitCode !== null) throw new Error(`daemon exited (${proc.exitCode}):\n${output.text}`);
        if (!existsSync(tokenFile)) return undefined;
        try {
          await (await fetch(`http://127.0.0.1:${port}/settings/turns`)).arrayBuffer();
          return true;
        } catch {
          return undefined;
        }
      }, 20_000);
      return new Daemon(proc, port, readFileSync(tokenFile, "utf8").trim());
    } catch (e) {
      await killAndWait(proc);
      throw e;
    }
  }

  url(path: string, scheme: "http" | "ws" = "http"): string {
    return `${scheme}://127.0.0.1:${this.port}${path}`;
  }

  request(method: string, path: string, o: RequestOptions = {}): Promise<Response> {
    const headers: Record<string, string> = {};
    const token = o.token === undefined ? this.token : o.token;
    const origin = o.origin === undefined ? ALLOWED_ORIGIN : o.origin;
    if (token !== null) headers.authorization = `Bearer ${token}`;
    if (origin !== null) headers.origin = origin;
    if (o.json !== undefined) headers["content-type"] = "application/json";
    return fetch(this.url(path), { method, headers, ...(o.json !== undefined ? { body: JSON.stringify(o.json) } : {}) });
  }

  /** An authorized JSON call as the overlay makes it. */
  async api<T = unknown>(method: string, path: string, json?: unknown): Promise<{ status: number; body: T }> {
    const res = await this.request(method, path, json === undefined ? {} : { json });
    const text = await res.text();
    return { status: res.status, body: (text === "" ? null : JSON.parse(text)) as T };
  }

  openMain(): Promise<MainSocket> {
    return MainSocket.open(this.url("/", "ws"), this.token);
  }

  openVoice(): Promise<VoiceSocket> {
    return VoiceSocket.open(this.url("/voice", "ws"), this.token);
  }

  /** The processes this daemon started that are still running (pids). */
  childPids(): number[] {
    const r = Bun.spawnSync(["pgrep", "-P", String(this.proc.pid)], { stdout: "pipe", stderr: "ignore" });
    return new TextDecoder().decode(r.stdout).split(/\s+/).filter((s) => s !== "").map(Number);
  }

  /**
   * A WebSocket upgrade to `path`: "101" when the socket opened, else the HTTP status the
   * upgrade request was answered with. `token` null offers no subprotocol; `origin` null sends none.
   */
  async upgrade(path: string, token: string | null, origin: string | null): Promise<string> {
    const headers: Record<string, string> = origin === null ? {} : { Origin: origin };
    const opened = await new Promise<boolean>((done) => {
      const ws = new WebSocket(this.url(path, "ws"), { headers, ...(token !== null ? { protocols: [token] } : {}) } as unknown as string[]);
      const timer = setTimeout(() => {
        ws.close();
        done(false);
      }, 5_000);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        ws.close();
        done(true);
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        done(false);
      });
    });
    if (opened) return "101";
    const res = await fetch(this.url(path), {
      headers: {
        ...headers,
        Upgrade: "websocket",
        Connection: "Upgrade",
        // A fresh random nonce (RFC 6455 §4.1).
        "Sec-WebSocket-Key": Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64"),
        "Sec-WebSocket-Version": "13",
        ...(token !== null ? { "Sec-WebSocket-Protocol": token } : {}),
      },
    });
    await res.arrayBuffer();
    return String(res.status);
  }

  async stop(): Promise<void> {
    await killAndWait(this.proc);
  }
}

/** SIGTERM (the app's quit), then SIGKILL after 10 s; resolves once the process is gone. */
async function killAndWait(proc: Bun.Subprocess): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  proc.kill("SIGTERM");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gone = await Promise.race([proc.exited.then(() => true), new Promise<boolean>((r) => { timer = setTimeout(() => r(false), 10_000); })]);
  clearTimeout(timer);
  if (!gone) {
    proc.kill("SIGKILL");
    await proc.exited;
  }
}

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
  } catch {
    /* closed */
  }
}

// ── Sockets ───────────────────────────────────────────────────────────────────────────────────

function openSocket(url: string, token: string): Promise<WebSocket> {
  return new Promise((res, rej) => {
    // Bun's WebSocket takes headers in an options object (lib.dom's type does not know it).
    const ws = new WebSocket(url, { headers: { Origin: ALLOWED_ORIGIN }, protocols: [token] } as unknown as string[]);
    ws.binaryType = "arraybuffer";
    const timer = setTimeout(() => {
      ws.close();
      rej(new Error(`socket ${url} did not open`));
    }, 5_000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      res(ws);
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      rej(new Error(`socket ${url} failed`));
    });
  });
}

function closeSocket(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((res) => {
    const timer = setTimeout(res, 5_000);
    ws.addEventListener("close", () => {
      clearTimeout(timer);
      res();
    });
    ws.close();
  });
}

/** A frame the daemon sent on "/" (the frozen protocol). */
export type Envelope = { type: string; session_id?: string; client_session_id?: string; reason?: string; payload?: { tool?: string; args?: Record<string, unknown> } };

export interface TurnResult {
  sessionId: string;
  envelopes: Envelope[];
  /** Everything shown as text in this turn (show_text), joined. */
  text: string;
  /** show_app payloads (apps and the approval card). */
  apps: { connector_id: string; tool_name: string; tool_input: Record<string, unknown> }[];
}

/** The main socket ("/"), as the overlay uses it for typed and spoken turns. */
export class MainSocket {
  readonly frames: Envelope[] = [];
  /** Frames outside the frozen contract the overlay parses (a turn fails on any). */
  readonly invalid: unknown[] = [];
  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", (e: MessageEvent) => {
      const raw = JSON.parse(String(e.data)) as unknown;
      if (parseEnvelope(raw).kind === "ok") this.frames.push(raw as Envelope);
      else this.invalid.push(raw);
    });
  }

  static async open(url: string, token: string): Promise<MainSocket> {
    return new MainSocket(await openSocket(url, token));
  }

  /** One user turn: session_start, then every frame until its session_end. */
  async turn(text: string, o: { threadId?: string; clientSessionId?: string; timeoutMs?: number } = {}): Promise<TurnResult> {
    const csid = o.clientSessionId ?? crypto.randomUUID();
    const from = this.frames.length;
    this.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: csid, ...(o.threadId ? { thread_id: o.threadId } : {}) }));
    const ack = await waitFor("session_ack", () => this.frames.slice(from).find((f) => f.type === "session_ack" && f.client_session_id === csid), o.timeoutMs ?? 10_000);
    const sid = ack.session_id ?? "";
    await waitFor("session_end", () => this.frames.slice(from).find((f) => f.type === "session_end" && f.session_id === sid), o.timeoutMs ?? 10_000);
    if (this.invalid.length > 0) throw new Error(`frames outside the protocol: ${JSON.stringify(this.invalid)}`);
    const envelopes = this.frames.slice(from).filter((f) => f.session_id === sid);
    const shown = envelopes.filter((f) => f.type === "tool_call" && f.payload?.tool === "show_text");
    const apps = envelopes
      .filter((f) => f.type === "tool_call" && f.payload?.tool === "show_app")
      .map((f) => (f.payload!.args as { app: TurnResult["apps"][number] }).app);
    const shownText = shown.map((f) => String(((f.payload!.args as { text?: { content?: unknown } }).text?.content) ?? "")).join("\n");
    return { sessionId: sid, envelopes, text: shownText, apps };
  }

  close(): Promise<void> {
    return closeSocket(this.ws);
  }
}

/** The voice socket ("/voice"), in the voice-wire contract. */
export class VoiceSocket {
  readonly frames: ServerMessage[] = [];
  /** Text frames outside the voice-wire contract. */
  readonly invalid: string[] = [];
  /** Speech samples received (PCM16, 24 kHz). */
  speechSamples = 0;
  private readonly listeners = new Set<(m: ServerMessage) => void>();

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", (e: MessageEvent) => {
      if (typeof e.data !== "string") {
        this.speechSamples += (e.data as ArrayBuffer).byteLength >> 1;
        return;
      }
      const m = parseServerMessage(e.data);
      if (!m) {
        this.invalid.push(e.data);
        return;
      }
      this.frames.push(m);
      for (const l of this.listeners) l(m);
    });
  }

  static async open(url: string, token: string): Promise<VoiceSocket> {
    return new VoiceSocket(await openSocket(url, token));
  }

  onMessage(l: (m: ServerMessage) => void): void {
    this.listeners.add(l);
  }

  send(msg: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(msg));
  }

  sendAudio(pcm: Int16Array): void {
    this.ws.send(pcm);
  }

  of<T extends ServerMessage["type"]>(type: T, from = 0): Extract<ServerMessage, { type: T }>[] {
    return this.frames.slice(from).filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type);
  }

  next<T extends ServerMessage["type"]>(type: T, pred: (m: Extract<ServerMessage, { type: T }>) => boolean = () => true, from = 0, timeoutMs = 10_000): Promise<Extract<ServerMessage, { type: T }>> {
    return waitFor(`voice frame ${type}`, () => this.of(type, from).find(pred), timeoutMs);
  }

  close(): Promise<void> {
    return closeSocket(this.ws);
  }
}

// ── The microphone ────────────────────────────────────────────────────────────────────────────

/** One stretch of the user's voice: loud = speech (the fake worker's VAD hears it), else silence. */
export type MicPart = { speech: boolean; secs: number };

const MIC_RATE = 16_000;
const FRAME_SAMPLES = 1_600; // 100 ms

/**
 * Plays `parts` into the voice socket at the pace a microphone delivers them (one 100 ms frame per
 * 100 ms of the clock): pauses take real time, as when a person pauses. The pace is the mic's own
 * clock, not a wait for the daemon.
 */
export async function speak(voice: VoiceSocket, parts: MicPart[]): Promise<void> {
  const frames: Int16Array[] = [];
  for (const p of parts) {
    const n = Math.round((p.secs * MIC_RATE) / FRAME_SAMPLES);
    for (let i = 0; i < n; i++) frames.push(new Int16Array(FRAME_SAMPLES).fill(p.speech ? 5_000 : 0));
  }
  const t0 = Date.now();
  for (let i = 0; i < frames.length; i++) {
    const due = t0 + (i * FRAME_SAMPLES * 1000) / MIC_RATE;
    const wait = due - Date.now();
    if (wait > 0) await Bun.sleep(wait);
    voice.sendAudio(frames[i]!);
  }
}

/** Samples of speech in `parts` (what a transcript of all of it covers). */
export function speechSamples(parts: MicPart[]): number {
  return parts.filter((p) => p.speech).reduce((n, p) => n + Math.round((p.secs * MIC_RATE) / FRAME_SAMPLES) * FRAME_SAMPLES, 0);
}

/** The sample count the fake worker's STT reports ("fake transcript N samples"). */
export function heardSamples(text: string): number {
  return Number(/fake transcript (\d+) samples/.exec(text)?.[1] ?? Number.NaN);
}

// ── The overlay's side of a spoken conversation ──────────────────────────────────────────────

/**
 * What the overlay does with the voice socket, by the voice-wire contract (packages/voice-wire):
 * a finished `user_turn` goes to the brain as an ordinary session_start on "/" (one at a time,
 * the latest waiting turn next), its reply is linked with `turn_link` and spoken with `speak`;
 * a `turn_retracted` turn's reply is never spoken. The hotkey's part is `voice_start`.
 */
export class SpokenConversation {
  readonly threadId = crypto.randomUUID();
  readonly answered: { turnId: string; text: string }[] = [];
  private busy = false;
  private pending: { turnId: string; text: string } | undefined;
  private readonly retracted = new Set<string>();
  private running: Promise<void> = Promise.resolve();

  constructor(private readonly main: MainSocket, private readonly voice: VoiceSocket) {
    voice.onMessage((m) => {
      if (m.type === "user_turn") {
        if (this.busy) this.pending = { turnId: m.turn_id, text: m.text };
        else this.running = this.run(m.turn_id, m.text);
      } else if (m.type === "turn_retracted") {
        this.retracted.add(m.turn_id);
        if (this.pending?.turnId === m.turn_id) this.pending = undefined;
      }
    });
  }

  /** The hotkey: open voice with the reply language from Settings. */
  async pressHotkey(daemon: Daemon): Promise<void> {
    const s = await daemon.api<{ settings: { voice: { replyLanguage: string } } }>("GET", "/settings");
    this.voice.send({ type: "voice_start", reply_lang: s.body.settings.voice.replyLanguage });
    await this.voice.next("voice_state", (m) => m.state === "listening", 0, 15_000);
  }

  private async run(turnId: string, text: string): Promise<void> {
    this.busy = true;
    const csid = crypto.randomUUID();
    if (!this.retracted.has(turnId)) this.voice.send({ type: "turn_link", turn_id: turnId, client_session_id: csid });
    const r = await this.main.turn(text, { threadId: this.threadId, clientSessionId: csid, timeoutMs: 20_000 });
    this.busy = false;
    if (!this.retracted.has(turnId)) {
      this.answered.push({ turnId, text: r.text });
      this.voice.send({ type: "speak", turn_id: turnId, text: r.text });
    }
    const next = this.pending;
    this.pending = undefined;
    if (next) await this.run(next.turnId, next.text);
  }

  /** Resolves when no brain turn is running or waiting. */
  async settled(): Promise<void> {
    await waitFor("the spoken turns to settle", async () => {
      await this.running;
      return !this.busy && this.pending === undefined;
    }, 20_000);
  }
}

// ── Temporary snapshots ───────────────────────────────────────────────────────────────────────

/**
 * Compares `value` with packages/e2e/src/safety-net/snapshots-temp/<name>.json. A missing file is
 * written (outside CI); SAFETY_NET_UPDATE_SNAPSHOTS=1 rewrites it. In CI a missing file fails.
 */
export function expectSnapshot(name: string, value: unknown): void {
  const file = join(SNAPSHOT_DIR, `${name}.json`);
  const text = JSON.stringify(value, null, 2) + "\n";
  if (process.env.SAFETY_NET_UPDATE_SNAPSHOTS === "1" || (!existsSync(file) && !process.env.CI)) {
    mkdirSync(SNAPSHOT_DIR, { recursive: true });
    writeFileSync(file, text);
    return;
  }
  if (!existsSync(file)) throw new Error(`snapshot ${name}.json is missing (run the safety net locally to write it)`);
  expect(JSON.parse(text)).toEqual(JSON.parse(readFileSync(file, "utf8")));
}

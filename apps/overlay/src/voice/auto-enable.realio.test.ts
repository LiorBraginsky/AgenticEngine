/**
 * Producer → consumer across the daemon/overlay boundary (CLAUDE.md gate 2): the real daemon with
 * voice off has no `/voice` socket; the overlay's own pieces (VoiceController, auto-enable,
 * enableEngineVoice), wired as voice/mount.ts wires them, turn voice on through PUT /settings
 * before they connect, and the one session runs. A session the daemon ends because voice was
 * switched off in Settings ends quietly and does not turn voice back on. The worker is the real
 * Python one in --fake mode, as in the daemon's own voice tests. No sleeps: every wait is
 * event-driven with a deadline.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { enableEngineVoice } from "../onboarding/usage.js";
import { loadSettings, updateSettings, type SettingsApiDeps } from "../settings/api.js";
import type { EngineSettings } from "../settings/types.js";
import { createVoiceAutoEnable, type VoiceAutoEnable } from "./auto-enable.js";
import type { VoiceSocketFactory } from "./voice-client.js";
import { VoiceController, type VoiceIndicatorState } from "./voice-controller.js";

/** Loaded by a computed path, so the overlay's DOM-typed typecheck does not follow it into the daemon. */
interface RunningDaemon { port: number; stop(force: boolean): Promise<void> }
interface DaemonModule {
  startDaemon(port: number, a: undefined, b: undefined, c: null, opts: { env: Record<string, string | undefined>; keyStatus: () => "missing" }): RunningDaemon;
}
interface TokenModule { TokenStore: new (dataDir: string) => { token(): string } }
const DAEMON_SRC = ["..", "..", "..", "..", "packages", "daemon", "src"].join("/");
const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const ORIGIN = "tauri://localhost";

let dataDir: string;
let prevDataDir: string | undefined;
let daemon: RunningDaemon;
let token: string;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "voice-auto-enable-"));
  prevDataDir = process.env.AGENTIC_DATA_DIR;
  process.env.AGENTIC_DATA_DIR = dataDir;
  const { startDaemon } = (await import(`${DAEMON_SRC}/index.js`)) as DaemonModule;
  const { TokenStore } = (await import(`${DAEMON_SRC}/memory/token-store.js`)) as TokenModule;
  const env: Record<string, string | undefined> = {
    ...process.env,
    LLM_PROVIDER: "mock",
    EMBEDDING_PROVIDER: "none",
    AGENTIC_VOICE_PREWARM: "0",
    AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", FAKE_WORKER, "--fake"]),
    AGENTIC_VOICE_IDLE_MS: "0",
  };
  delete env["AGENTIC_VOICE"]; // voice off, as on a fresh install
  daemon = startDaemon(0, undefined, undefined, null, { env, keyStatus: () => "missing" });
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await daemon.stop(true);
  if (prevDataDir === undefined) delete process.env.AGENTIC_DATA_DIR;
  else process.env.AGENTIC_DATA_DIR = prevDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

interface Wired {
  auto: VoiceAutoEnable;
  controller: VoiceController;
  sockets: WebSocket[];
  shown: { state: VoiceIndicatorState; detail: string | undefined }[];
  /** How many times the Engine was asked to make sure voice is on. */
  ensured(): number;
  /** Resolves on the first shown state that matches, rejects on a deadline. */
  until(what: string, pred: (s: { state: VoiceIndicatorState; detail: string | undefined }) => boolean, ms?: number): Promise<void>;
  close(): void;
}

function api(): SettingsApiDeps {
  return {
    fetchFn: (u, i) => fetch(u, { ...i, headers: { ...(i?.headers as Record<string, string>), origin: ORIGIN } }),
    baseUrl: `http://127.0.0.1:${daemon.port}`,
    token,
  };
}

/** The overlay's voice pieces, wired as voice/mount.ts wires them. */
function wire(): Wired {
  const sockets: WebSocket[] = [];
  const socketFactory: VoiceSocketFactory = (url, protocols) => {
    // Bun's WebSocket takes headers (a browser sets Origin itself); the DOM type does not know that.
    const s = new (WebSocket as unknown as new (url: string, init: { headers: Record<string, string>; protocols: string[] }) => WebSocket)(
      url,
      { headers: { Origin: ORIGIN }, protocols },
    );
    sockets.push(s);
    return {
      get binaryType() { return s.binaryType; },
      set binaryType(v: string) { s.binaryType = v === "blob" ? "blob" : "arraybuffer"; },
      // The controller sends voice_start right after connect(): hold frames until the socket is open.
      send: (d) => { if (s.readyState === WebSocket.OPEN) s.send(d); else s.addEventListener("open", () => s.send(d), { once: true }); },
      close: () => s.close(),
      // As mount.ts's browser factory: the close code on "close", the data on the others.
      addEventListener: (t, cb) => s.addEventListener(t, (e) => cb(t === "close" ? { code: (e as CloseEvent).code } : { data: (e as MessageEvent).data })),
    };
  };
  const shown: { state: VoiceIndicatorState; detail: string | undefined }[] = [];
  const waiters = new Set<{ pred: (s: { state: VoiceIndicatorState; detail: string | undefined }) => boolean; hit: () => void }>();
  let ensured = 0;
  const settings = api();
  const auto = createVoiceAutoEnable({
    ensureOn: async () => { ensured += 1; return (await enableEngineVoice(settings)) !== "failed"; },
    connect: () => controller.start("auto"),
    failed: () => controller.stop(),
  });
  const controller: VoiceController = new VoiceController({
    socketFactory,
    token,
    url: `ws://127.0.0.1:${daemon.port}/voice`,
    createCapture: () => ({ start: () => Promise.resolve(), stop: () => {} }),
    createPlayer: () => ({ enqueue: () => {}, flush: () => {}, close: () => {} }),
    askBrain: () => Promise.resolve(undefined),
    onState: (state, detail) => {
      const s = { state, detail };
      shown.push(s);
      for (const w of [...waiters]) if (w.pred(s)) w.hit();
    },
  });
  return {
    auto,
    controller,
    sockets,
    shown,
    ensured: () => ensured,
    until: (what, pred, ms = 15_000) => new Promise<void>((res, rej) => {
      const timer = setTimeout(() => { waiters.delete(w); rej(new Error(`${what} not shown in time; saw ${JSON.stringify(shown)}`)); }, ms);
      const w = { pred, hit: () => { clearTimeout(timer); waiters.delete(w); res(); } };
      waiters.add(w);
    }),
    close: () => {
      controller.stop();
      for (const s of sockets) s.close();
    },
  };
}

const storedVoice = (): boolean => (JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as EngineSettings).voice.enabled;

test("voice off in the daemon: a start turns it on first, then ONE socket connects and listens", async () => {
  const w = wire();
  try {
    const listening = w.until("listening", (s) => s.state === "listening");
    w.auto.userStarted();
    await listening;
  } finally {
    w.close();
  }
  expect(w.ensured()).toBe(1);
  expect(storedVoice()).toBe(true);
  expect(w.sockets.length).toBe(1); // voice was on before the socket opened: nothing was refused
  expect(w.shown.some((s) => s.state === "error")).toBe(false);
}, 20_000);

test("switched off in Settings during a session: the session ends quietly, once, and voice stays off", async () => {
  const w = wire();
  try {
    const listening = w.until("listening", (s) => s.state === "listening");
    w.auto.userStarted(); // voice is on already (or turned on here): one socket either way
    await listening;
    expect(w.sockets.length).toBe(1);
    const ended = w.until("the session to end", (s) => s.state === "idle" || s.state === "error");
    // The Settings window's switch: a whole-settings write through the same API.
    const off = await updateSettings(api(), ({ settings }) => ({ ...settings, voice: { ...settings.voice, enabled: false } }));
    expect(off.kind).toBe("ok");
    await ended;
    expect(w.controller.active).toBe(false);
    expect(w.auto.pending).toBe(false);
  } finally {
    w.close();
  }
  expect(w.shown.at(-1)).toEqual({ state: "idle", detail: undefined });
  expect(w.shown.some((s) => s.state === "error")).toBe(false);
  expect(w.ensured()).toBe(1); // only the user's start asked for voice
  expect(w.sockets.length).toBe(1); // no second session
  expect(storedVoice()).toBe(false);
  const view = await loadSettings(api());
  expect(view.kind === "ok" && view.view.settings.voice.enabled).toBe(false);
}, 20_000);

/**
 * Producer → consumer across the daemon/overlay boundary (CLAUDE.md gate 2): the real daemon with
 * voice off has no `/voice` socket; the overlay's own pieces (VoiceController, the start check,
 * engineVoiceOn), wired as voice/mount.ts wires them, read the voice state (GET /settings/turns)
 * before they connect.
 * With voice off a start shows "voice is off", writes nothing and opens no socket; with voice on
 * (the Settings switch) the one session runs. A session the daemon ends because voice was
 * switched off in Settings ends quietly and nothing turns voice back on. The worker is the real
 * Python one in --fake mode, as in the daemon's own voice tests. No sleeps: every wait is
 * event-driven with a deadline.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadSettings, updateSettings, type SettingsApiDeps } from "../settings/api.js";
import type { EngineSettings } from "../settings/types.js";
import { createVoiceStartCheck, engineVoiceOn, VOICE_DISABLED, type VoiceStartCheck } from "./auto-enable.js";
import type { VoiceSocketFactory } from "./voice-client.js";
import { VoiceController, type VoiceIndicatorState } from "./voice-controller.js";

/** Loaded by a computed path, so the overlay's DOM-typed typecheck does not follow it into the daemon. */
interface RunningDaemon { port: number; stop(force: boolean): Promise<void> }
interface DaemonModule {
  startDaemon(port: number, a: undefined, b: undefined, c: null, opts: { env: Record<string, string | undefined>; keyStatus: () => "missing" }): RunningDaemon;
}
interface TokenModule { TokenStore: new (dataDir: string) => { token(): string } }
const DAEMON_SRC = ["..", "..", "..", "..", "apps", "daemon", "src"].join("/");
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
  const { TokenStore } = (await import(`${DAEMON_SRC}/../../../packages/kernel/src/auth/token-store.js`)) as TokenModule;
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
  check: VoiceStartCheck;
  controller: VoiceController;
  sockets: WebSocket[];
  shown: { state: VoiceIndicatorState; detail: string | undefined }[];
  /** The overlay's settings calls, by method and path (a start may only read). */
  settingsCalls: string[];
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
  const settingsCalls: string[] = [];
  const base = api();
  const settings: SettingsApiDeps = { ...base, fetchFn: (u, i) => { settingsCalls.push(`${i?.method ?? "GET"} ${new URL(u).pathname}`); return base.fetchFn(u, i); } };
  const show = (state: VoiceIndicatorState, detail: string | undefined): void => {
    const s = { state, detail };
    shown.push(s);
    for (const w of [...waiters]) if (w.pred(s)) w.hit();
  };
  const check = createVoiceStartCheck({
    voiceOn: () => engineVoiceOn(settings),
    connect: () => controller.start("auto"),
    off: () => show("error", VOICE_DISABLED), // mount.ts: render("error", VOICE_DISABLED)
  });
  const controller: VoiceController = new VoiceController({
    socketFactory,
    token,
    url: `ws://127.0.0.1:${daemon.port}/voice`,
    createCapture: () => ({ start: () => Promise.resolve(), stop: () => {} }),
    createPlayer: () => ({ enqueue: () => {}, flush: () => {}, close: () => {} }),
    askBrain: () => Promise.resolve(undefined),
    onState: show,
  });
  return {
    check,
    controller,
    sockets,
    shown,
    settingsCalls,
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

/** voice.enabled as stored in settings.json (absent file: the default, off). */
const storedVoice = (): boolean => {
  const file = join(dataDir, "settings.json");
  return existsSync(file) && (JSON.parse(readFileSync(file, "utf8")) as EngineSettings).voice.enabled;
};

/** The Settings window's voice switch: a whole-settings write through the same API. */
async function switchVoice(enabled: boolean): Promise<void> {
  const r = await updateSettings(api(), ({ settings }) => (settings.voice.enabled === enabled ? null : { ...settings, voice: { ...settings.voice, enabled } }));
  expect(r.kind === "ok" || r.kind === "unchanged").toBe(true);
}

test("voice off in the daemon: a start shows that voice is off, writes nothing and opens no socket", async () => {
  const w = wire();
  try {
    const off = w.until("voice is off", (s) => s.state === "error");
    w.check.userStarted();
    await off;
    expect(w.shown).toEqual([{ state: "error", detail: VOICE_DISABLED }]); // before close() adds its idle
  } finally {
    w.close();
  }
  expect(w.check.pending).toBe(false);
  expect(w.settingsCalls).toEqual(["GET /settings/turns"]); // read once, never written
  expect(w.sockets.length).toBe(0);
  expect(storedVoice()).toBe(false);
  const view = await loadSettings(api());
  expect(view.kind === "ok" && view.view.settings.voice.enabled).toBe(false);
}, 20_000);

test("voice on (the Settings switch): a start reads it, then ONE socket connects and listens", async () => {
  await switchVoice(true);
  const w = wire();
  try {
    const listening = w.until("listening", (s) => s.state === "listening");
    w.check.userStarted();
    await listening;
  } finally {
    w.close();
  }
  expect(w.settingsCalls).toEqual(["GET /settings/turns"]);
  expect(w.sockets.length).toBe(1);
  expect(w.shown.some((s) => s.state === "error")).toBe(false);
}, 20_000);

test("switched off in Settings during a session: the session ends quietly, once, and voice stays off", async () => {
  await switchVoice(true);
  const w = wire();
  try {
    const listening = w.until("listening", (s) => s.state === "listening");
    w.check.userStarted();
    await listening;
    expect(w.sockets.length).toBe(1);
    const ended = w.until("the session to end", (s) => s.state === "idle" || s.state === "error");
    await switchVoice(false);
    await ended;
    expect(w.controller.active).toBe(false);
    expect(w.check.pending).toBe(false);
  } finally {
    w.close();
  }
  expect(w.shown.at(-1)).toEqual({ state: "idle", detail: undefined });
  expect(w.shown.some((s) => s.state === "error")).toBe(false);
  expect(w.settingsCalls).toEqual(["GET /settings/turns"]); // the overlay only read, before it connected
  expect(w.sockets.length).toBe(1); // no second session
  expect(storedVoice()).toBe(false);
  const view = await loadSettings(api());
  expect(view.kind === "ok" && view.view.settings.voice.enabled).toBe(false);
}, 20_000);

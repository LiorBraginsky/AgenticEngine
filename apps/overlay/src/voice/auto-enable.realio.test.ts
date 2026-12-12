/**
 * Producer → consumer across the daemon/overlay boundary (CLAUDE.md gate 2): the real daemon with
 * voice off refuses a voice session; the overlay's own pieces (VoiceController, auto-enable,
 * enableEngineVoice), wired as voice/mount.ts wires them, turn voice on through PUT /settings and
 * the second session runs. The worker is the real Python one in --fake mode, as in the daemon's
 * own voice tests. No sleeps: every wait is event-driven with a deadline.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { enableEngineVoice } from "../onboarding/usage.js";
import type { SettingsApiDeps } from "../settings/api.js";
import type { EngineSettings } from "../settings/types.js";
import { createVoiceAutoEnable } from "./auto-enable.js";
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

test("voice off in the daemon: the first use turns it on and the session starts", async () => {
  const api: SettingsApiDeps = {
    fetchFn: (u, i) => fetch(u, { ...i, headers: { ...(i?.headers as Record<string, string>), origin: ORIGIN } }),
    baseUrl: `http://127.0.0.1:${daemon.port}`,
    token,
  };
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
      addEventListener: (t, cb) => s.addEventListener(t, (e) => cb({ data: (e as MessageEvent).data })),
    };
  };

  const shown: { state: VoiceIndicatorState; detail: string | undefined }[] = [];
  let listening: () => void = () => {};
  let gaveUp: (why: Error) => void = () => {};
  const done = new Promise<void>((res, rej) => { listening = res; gaveUp = rej; });
  let enabled = 0;
  // Wired as voice/mount.ts does it.
  const auto = createVoiceAutoEnable({
    enable: () => { enabled += 1; return enableEngineVoice(api); },
    restart: () => controller.start("auto"),
    failed: () => gaveUp(new Error("voice was not turned on")),
  });
  const controller: VoiceController = new VoiceController({
    socketFactory,
    token,
    url: `ws://127.0.0.1:${daemon.port}/voice`,
    createCapture: () => ({ start: () => Promise.resolve(), stop: () => {} }),
    createPlayer: () => ({ enqueue: () => {}, flush: () => {}, close: () => {} }),
    askBrain: () => Promise.resolve(undefined),
    onState: (state, detail) => {
      if (state === "error" && !controller.active && auto.sessionFailed(detail)) return;
      shown.push({ state, detail });
      if (state === "listening") listening();
      if (state === "error" && !controller.active) gaveUp(new Error(`voice error: ${detail ?? ""}`));
    },
  });

  const deadline = setTimeout(() => gaveUp(new Error(`no listening state in time; saw ${JSON.stringify(shown)}`)), 15_000);
  try {
    auto.userStarted();
    controller.start("auto");
    await done;
  } finally {
    clearTimeout(deadline);
    controller.stop();
    for (const s of sockets) s.close();
  }
  expect(enabled).toBe(1);
  expect(sockets.length).toBe(2); // the refused session, then the one that runs
  const stored = JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as EngineSettings;
  expect(stored.voice.enabled).toBe(true);
}, 20_000);

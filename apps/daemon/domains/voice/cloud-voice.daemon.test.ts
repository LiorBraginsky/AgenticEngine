import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import { checkReply } from "@agentic/contracts";
import type { AgentProvider } from "../providers/index.js";
import { startSettingsDaemon, type TestDaemon } from "../../src/test-daemon.test-util.js";

const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const paths: string[] = [];
let service: ReturnType<typeof Bun.serve>;
let daemon: TestDaemon;
let dir: string;
const saved: [string, string][] = [];
const asked: { text: string; input: string | undefined }[] = [];
const brain: AgentProvider = {
  id: "test-brain",
  advance: async (_state, inbound, hooks) => {
    const input = await hooks?.input?.();
    asked.push({ text: "text" in inbound ? (inbound.text ?? "") : "", input });
    const session_id = `s${asked.length}`;
    return { ok: true, nextState: { phase: "done", session_id, messages: [] }, outbound: [{ type: "session_end", session_id, reason: "complete" }] };
  },
};
const dataDirBefore = process.env["AGENTIC_DATA_DIR"];

beforeAll(async () => {
  service = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const { pathname } = new URL(req.url);
      paths.push(pathname);
      if (pathname === "/v1/audio/transcriptions") return Response.json({ text: "hello from the service" });
      return new Response(new Uint8Array(4800), { headers: { "content-type": "audio/pcm" } });
    },
  });
  dir = mkdtempSync(join(tmpdir(), "cloud-voice-"));
  const { defaultSettings } = await import("../settings/index.js");
  const settings = defaultSettings();
  const cloud = {
    services: ["custom"],
    hear: { service: "custom" },
    speak: { service: "custom", voice: "anna", name: "Anna" },
    custom: { baseUrl: `http://127.0.0.1:${service.port}/v1` },
  };
  const env = { AGENTIC_DATA_DIR: dir, LLM_PROVIDER: "mock", EMBEDDING_PROVIDER: "none", AGENTIC_VOICE: "1", AGENTIC_VOICE_PREWARM: "0", AGENTIC_VOICE_IDLE_MS: "0", AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", FAKE_WORKER, "--fake"]) };
  process.env["AGENTIC_DATA_DIR"] = dir;
  daemon = await startSettingsDaemon(dir, { ...settings, voice: { ...settings.voice, enabled: true, mode: "cloud", cloud } }, env, {
    keyStatus: () => "missing",
    setKey: (name, value) => (saved.push([name, value]), Promise.resolve({ ok: true })),
  }, brain);
});

afterAll(async () => {
  await daemon.server.stop(true);
  await service.stop(true);
  if (dataDirBefore === undefined) delete process.env["AGENTIC_DATA_DIR"];
  else process.env["AGENTIC_DATA_DIR"] = dataDirBefore;
  rmSync(dir, { recursive: true, force: true });
});

const api = (path: string, init: RequestInit = {}): Promise<Response> =>
  fetch(`http://127.0.0.1:${daemon.port}${path}`, { ...init, headers: { authorization: `Bearer ${daemon.token}`, "content-type": "application/json" } });

async function ask(text: string, client_session_id: string): Promise<void> {
  const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}`, { headers: { Origin: "tauri://localhost" }, protocols: [daemon.token] });
  await new Promise((r) => ws.addEventListener("open", r));
  const ended = new Promise((r) => ws.addEventListener("message", (e: MessageEvent) => String(e.data).includes("session_end") && r(undefined)));
  ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id }));
  await ended;
  ws.close();
}

test("in Cloud a phrase goes to the service once, the brain learns it was spoken, and the reply comes back in the service's voice", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}/voice`, { headers: { Origin: "tauri://localhost" }, protocols: [daemon.token] });
  ws.binaryType = "arraybuffer";
  let bytes = 0;
  let done: (m: ServerMessage) => void = () => undefined;
  let wanted = "";
  const next = (type: ServerMessage["type"]): Promise<ServerMessage> => new Promise((r) => ([wanted, done] = [type, r]));
  ws.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data !== "string") return void (bytes += (e.data as ArrayBuffer).byteLength);
    const m = parseServerMessage(e.data);
    if (m?.type === wanted && (m.type !== "voice_state" || m.state === "listening")) done(m);
  });
  await new Promise((r) => ws.addEventListener("open", r));
  try {
    const ready = next("voice_state");
    ws.send(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await ready;
    const heard = next("user_turn");
    for (const loud of [3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 0, 0, 0, 0, 0, 0]) ws.send(new Int16Array(1600).fill(loud));
    const turn = await heard;
    expect(turn).toMatchObject({ text: "hello from the service", lang: "en" });
    expect(paths).toEqual(["/v1/audio/transcriptions"]);
    const { turn_id } = turn as { turn_id: string };
    ws.send(JSON.stringify({ type: "turn_link", turn_id, client_session_id: "spoken" }));
    await ask("yes", "spoken");
    await ask("yes", "typed");
    expect(asked).toEqual([
      { text: "yes", input: "voice" },
      { text: "yes", input: "text" },
    ]);
    const spoken = next("speak_done");
    ws.send(JSON.stringify({ type: "speak", turn_id, text: "Good morning." }));
    await spoken;
    expect(paths).toEqual(["/v1/audio/transcriptions", "/v1/audio/speech"]);
    expect(bytes).toBe(4800);
  } finally {
    ws.close();
  }
});

test("the services are listed, and a key is stored only under a service's own name", async () => {
  const res = await api("/settings/voice-services");
  const body = (await res.json()) as { services: unknown[] };
  expect(checkReply("settings.voice-services", res.status, body)).toMatchObject({ ok: true });
  expect(body.services).toMatchObject([
    { id: "elevenlabs", hears: true, speaks: true, listsVoices: true, key: "missing" },
    { id: "soniox", hears: true, speaks: true, listsVoices: true, key: "missing" },
    { id: "deepgram", hears: true, speaks: true, listsVoices: true, key: "missing" },
    { id: "openai", hears: true, speaks: false, key: "missing", connected: false },
    { id: "xai", hears: true, speaks: true, listsVoices: true, key: "missing", connected: false },
    { id: "google", hears: true, speaks: true, listsVoices: true, key: "missing", connected: false },
    { id: "custom", hears: true, speaks: true, custom: true, key: "present", connected: true },
  ]);
  const typed = "fake".repeat(4);
  const store = (provider: string) => api("/settings/key", { method: "POST", body: JSON.stringify({ provider, value: typed }) }).then((r) => r.status);
  expect(await store("speech:openai")).toBe(200);
  expect(await store("speech:nobody")).toBe(400);
  expect(await store("speech:custom")).toBe(400);
  expect(saved).toEqual([["OPENAI_API_KEY", typed]]);
});

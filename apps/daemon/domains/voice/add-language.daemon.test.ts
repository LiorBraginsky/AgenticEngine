import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { RulesReply, VOICE_HELPERS, VOICE_MODELS } from "@agentic/contracts";
import { TokenStore } from "@agentic/kernel";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/index.js";
import { VoiceModelLibrary } from "../settings/index.js";
import { liveVoiceHubs, type VoiceHub } from "./hub.js";

const ORIGIN = "tauri://localhost";
const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const HEAR_REQUESTS = 'while IFS= read -r line; do printf "%s\\n" "$line" >> "$0"; printf "%s\\n" "$line"; done | python3 "$1" --fake';
const DONE = (stopReason: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });
const SHA = "0123456789abcdef0123456789abcdef01234567";
const ASKED = "Press Add in the window.";

function brainThatAddsPolish(requests: ModelRequest[]): ModelClient {
  return {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone(req));
      if (requests.length === 1) {
        yield { type: "tool_call", call: { id: "a1", name: "add_language", input: { language: "pl" } } };
        yield DONE("tool_use");
      } else {
        yield { type: "text", delta: ASKED };
        yield DONE("end");
      }
    },
  };
}

const requests: ModelRequest[] = [];

let dataDir: string;
let requestLog: string;
let prevDataDir: string | undefined;
let daemon: ReturnType<typeof import("../../src/index.js").startDaemon>;
let token: string;
let hub: VoiceHub;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "add-language-"));
  requestLog = join(dataDir, "worker-requests.jsonl");
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, voice: { enabled: true, stt: "whisper-large-v3-turbo", tts: { languages: { en: "kokoro-en" } } } }));
  prevDataDir = process.env.AGENTIC_DATA_DIR;
  process.env.AGENTIC_DATA_DIR = dataDir;
  const env: Record<string, string | undefined> = {
    ...process.env,
    EMBEDDING_PROVIDER: "none",
    AGENTIC_VOICE_PREWARM: "0",
    AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["sh", "-c", HEAR_REQUESTS, requestLog, FAKE_WORKER]),
  };
  env["AGENTIC_VOICE"] = "1";
  const before = new Set(liveVoiceHubs);
  const { startDaemon } = await import("../../src/index.js");
  daemon = startDaemon(0, undefined, undefined, null, { env, brainModel: brainThatAddsPolish(requests), keyStatus: () => "missing" });
  token = new TokenStore(dataDir).token();
  const mine = [...liveVoiceHubs].find((h) => !before.has(h));
  if (!mine) throw new Error("the daemon's voice hub was not found");
  hub = mine;
});

afterAll(async () => {
  await daemon.stop(true);
  if (prevDataDir === undefined) delete process.env.AGENTIC_DATA_DIR;
  else process.env.AGENTIC_DATA_DIR = prevDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

async function waitFor(what: string, cond: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise<void>((r) => setImmediate(r));
  }
}

async function open(path: string, port = daemon.port, as = token): Promise<{ ws: WebSocket; frames: string[] }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { Origin: ORIGIN }, protocols: [as] });
  const frames: string[] = [];
  ws.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data === "string") frames.push(e.data);
  });
  await waitFor(`the socket ${path}`, () => ws.readyState === WebSocket.OPEN);
  return { ws, frames };
}

async function setVoice(change: Record<string, unknown>): Promise<void> {
  const url = `http://127.0.0.1:${daemon.port}/settings`;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json", origin: ORIGIN };
  const view = (await (await fetch(url, { headers })).json()) as { settings: { voice: Record<string, unknown> } };
  const res = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ ...view.settings, voice: { ...view.settings.voice, ...change } }) });
  await res.arrayBuffer();
  expect(res.status).toBe(200);
}

async function settingsCall(path: string, body?: unknown, port = daemon.port, as = token): Promise<RulesReply> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${as}`, "content-type": "application/json", origin: ORIGIN },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  expect(res.status).toBe(200);
  return RulesReply.parse(await res.json());
}

async function press(answer: "save" | "remove", port = daemon.port, as = token) {
  const [card] = (await settingsCall("/settings/rules", undefined, port, as)).notices;
  expect(await settingsCall("/settings/rules/answer", { id: card!.id, answer }, port, as)).toMatchObject({ notices: [] });
  return card;
}

interface Asked { op: string; added?: string[]; speakers?: Record<string, string>; tts?: Record<string, string> }

const asked = (log = requestLog): Asked[] => (existsSync(log) ? readFileSync(log, "utf8").split("\n").slice(0, -1).map((l) => JSON.parse(l) as Asked) : []).filter((r) => r.op === "load" || r.op === "stt");
const saved = (): { mode?: string; tts: { languages: Record<string, string> } } => (JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as { voice: { mode?: string; tts: { languages: Record<string, string> } } }).voice;

async function talk(port = daemon.port, as = token) {
  const voice = await open("/voice", port, as);
  const messages = (): ServerMessage[] => voice.frames.flatMap((f) => parseServerMessage(f) ?? []);
  const turns = () => messages().filter((m) => m.type === "user_turn");
  const phrase = async () => {
    const before = turns().length;
    for (const [amplitude, frames] of [[5000, 10], [0, 5]] as const) for (let i = 0; i < frames; i++) voice.ws.send(new Int16Array(1600).fill(amplitude));
    await waitFor("the phrase to be heard", () => turns().length > before);
    return turns().at(-1)!.turn_id;
  };
  const speak = async (turnId: string, text: string) => {
    voice.ws.send(JSON.stringify({ type: "speak", turn_id: turnId, text }));
    await waitFor("the reply to be spoken", () => messages().some((m) => m.type === "speak_done" && m.turn_id === turnId));
  };
  const askForPolish = async () => {
    const session = await open("/", port, as);
    const turnId = await phrase();
    voice.ws.send(JSON.stringify({ type: "turn_link", turn_id: turnId, client_session_id: "spoken" }));
    session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "Add Polish, please", client_session_id: "spoken" }));
    await waitFor("the reply", () => session.frames.some((f) => f.includes(ASKED)));
    await speak(turnId, ASKED);
    session.ws.close();
    return turnId;
  };
  voice.ws.send(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
  await waitFor("listening", () => messages().some((m) => m.type === "voice_state" && m.state === "listening"));
  return { messages, phrase, speak, askForPolish, close: () => voice.ws.close() };
}

test("asked to add Polish, nothing changes until the button in the window; then the open conversation hears it from the next phrase; other settings load nothing, and removing it acts at once too", async () => {
  const { messages, phrase, askForPolish, close } = await talk();
  const { workerPid } = hub.stats();
  const turnId = await askForPolish();

  expect(requests[0]!.tools?.map((t) => t.name)).toContain("add_language");
  expect(JSON.stringify(requests[1]!.messages)).toContain("NOT added yet");
  await phrase();
  expect(saved().tts.languages).toEqual({ en: "kokoro-en" });
  expect(asked().filter((r) => r.op === "load").map((r) => r.added)).toEqual([["en"]]);

  expect(await press("save")).toMatchObject({ kind: "change", text: "Add Polish to your languages", done: "Polish added" });
  expect(saved()).toMatchObject({ mode: "easy", tts: { languages: { en: "kokoro-en", pl: "pokka" } } });
  expect(messages()).toContainEqual({ type: "activity", turn_id: turnId, label: "Asking to add a language…" });
  expect(messages().flatMap((m) => (m.type === "working" ? [`${m.turn_id} ${m.on}`] : m.type === "speak_started" ? ["speaks"] : [])).slice(0, 3)).toEqual([`${turnId} true`, `${turnId} false`, "speaks"]);

  await phrase();
  const inOrder = asked();
  const next = inOrder.findLastIndex((r) => r.op === "stt");
  expect(inOrder.slice(0, next).findLast((r) => r.op === "load")?.added).toEqual(["en", "pl"]);
  const loads = () => asked().filter((r) => r.op === "load").map((r) => r.added);
  expect(loads()).toEqual([["en"], ["en", "pl"]]);

  await setVoice({ speed: "fast", replyLanguage: "en", silenceMinutes: 5, speakers: { pokka: "en-gb-m" } });
  await phrase();
  expect(loads()).toHaveLength(2);

  await setVoice({ tts: { languages: { en: "kokoro-en" } } });
  await phrase();
  expect(loads()).toEqual([["en"], ["en", "pl"], ["en"]]);

  const states = messages().flatMap((m) => (m.type === "voice_state" ? [m.state] : []));
  expect(states.slice(states.indexOf("listening"))).not.toContain("loading");
  expect(messages().filter((m) => m.type === "voice_error" || m.type === "voice_end")).toEqual([]);
  expect(hub.stats().workerPid).toBe(workerPid);
  close();
}, 30_000);

test("a language added in Settings takes its waiting window back", async () => {
  await setVoice({ tts: { languages: { en: "kokoro-en" } } });
  requests.length = 0;
  const { askForPolish, close } = await talk();
  await askForPolish();
  const waiting = async () => (await settingsCall("/settings/rules")).notices.length;
  expect(await waiting()).toBe(1);
  await setVoice({ tts: { languages: { en: "kokoro-en", pl: "pokka" } } });
  expect(await waiting()).toBe(0);
  close();
}, 30_000);

test("the speaker stays the same to the end of the talk in which a language was added", async () => {
  await setVoice({ tts: { languages: { en: "pokka" } }, speakers: {} });
  const speakers = () => asked().findLast((r) => r.op === "load")?.speakers;
  const first = await talk();
  const before = speakers();
  await setVoice({ tts: { languages: { en: "pokka", pl: "pokka" } } });
  await first.phrase();
  expect(asked().findLast((r) => r.op === "load")?.added).toEqual(["en", "pl"]);
  expect(speakers()).toEqual(before!);
  first.close();
  await waitFor("the talk to end", () => hub.stats().sessions === 0);

  const next = await talk();
  expect(Object.keys(speakers()!)).toEqual(Object.keys(before!));
  expect(speakers()).not.toEqual(before!);
  next.close();
}, 30_000);

function onDisk(cache: string, { repo, required, include }: { repo: string; required?: readonly string[]; include?: readonly string[] }): void {
  const dir = join(cache, `models--${repo.replaceAll("/", "--")}`);
  mkdirSync(join(dir, "refs"), { recursive: true });
  writeFileSync(join(dir, "refs", "main"), SHA);
  for (const file of required ?? include ?? []) {
    const path = join(dir, "snapshots", SHA, file.replaceAll("*", "safetensors"));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "x");
  }
}

test("a voice that is not here: the window says how much will download, only its button starts that, and Engine speaks with it once it is here", async () => {
  const dir = mkdtempSync(join(tmpdir(), "add-language-fetch-"));
  const cache = join(dir, "hub");
  const log = join(dir, "worker-requests.jsonl");
  const sourceOf = (id: string) => VOICE_MODELS.find((m) => m.id === id)!.source!;
  for (const source of [sourceOf("whisper-large-v3-turbo"), ...VOICE_HELPERS.map((h) => h.source)]) onDisk(cache, source);
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ version: 1, voice: { enabled: true, stt: "whisper-large-v3-turbo", tts: { languages: { en: "macos-say" } } } }));
  const fetched: string[] = [];
  const arrives = Promise.withResolvers<void>();
  const voiceModels = new VoiceModelLibrary({
    env: { HF_HUB_CACHE: cache },
    downloader: { download: async (source) => {
      fetched.push(source.repo);
      await arrives.promise;
      onDisk(cache, source);
    } },
  });
  const spoken: ModelRequest[] = [];
  process.env.AGENTIC_DATA_DIR = dir;
  const { startDaemon } = await import("../../src/index.js");
  const env = { ...process.env, EMBEDDING_PROVIDER: "none", AGENTIC_VOICE: "1", AGENTIC_VOICE_PREWARM: "0", AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["sh", "-c", HEAR_REQUESTS, log, FAKE_WORKER]) };
  const other = startDaemon(0, undefined, undefined, null, { env, brainModel: brainThatAddsPolish(spoken), keyStatus: () => "missing", voiceModels });
  try {
    const { messages, phrase, speak, askForPolish, close } = await talk(other.port, new TokenStore(dir).token());
    expect(fetched).toEqual([]);
    await askForPolish();
    expect(fetched).toEqual([]);
    expect(await press("save", other.port, new TokenStore(dir).token())).toMatchObject({ detail: expect.stringMatching(/^Its voice will download, \d+ MB\.$/) });
    expect(fetched).toEqual([sourceOf("pokka").repo]);
    await speak(await phrase(), "Dzień dobry, od teraz mówię też po polsku.");
    expect(messages().filter((m) => m.type === "voice_fallback")).toEqual([]);
    const standsIn = () => asked(log).findLast((r) => r.op === "load")?.tts?.["pl"] === "macos-say";
    expect(standsIn()).toBe(true);
    arrives.resolve();
    await waitFor("the Mac's voice to step back from Polish", () => !standsIn());
    close();
  } finally {
    arrives.resolve();
    await other.stop(true);
    process.env.AGENTIC_DATA_DIR = dataDir;
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test("with voice off the model is not offered to add a language", async () => {
  const dir = mkdtempSync(join(tmpdir(), "add-language-off-"));
  const typed: ModelRequest[] = [];
  process.env.AGENTIC_DATA_DIR = dir;
  const { startDaemon } = await import("../../src/index.js");
  const other = startDaemon(0, undefined, undefined, null, { env: { ...process.env, EMBEDDING_PROVIDER: "none", AGENTIC_VOICE: "0" }, brainModel: brainThatAddsPolish(typed), keyStatus: () => "missing" });
  try {
    const session = await open("/", other.port, new TokenStore(dir).token());
    session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "Add Polish, please", client_session_id: "typed" }));
    await waitFor("the reply", () => session.frames.some((f) => f.includes(ASKED)));
    const offered = typed[0]!.tools?.map((t) => t.name) ?? [];
    expect(offered.length).toBeGreaterThan(0);
    expect(offered).not.toContain("add_language");
    session.ws.close();
  } finally {
    await other.stop(true);
    process.env.AGENTIC_DATA_DIR = dataDir;
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

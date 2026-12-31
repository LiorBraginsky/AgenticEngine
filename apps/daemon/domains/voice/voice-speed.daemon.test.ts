import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TokenStore } from "@agentic/kernel";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import { liveVoiceHubs, type VoiceHub } from "./hub.js";

const ORIGIN = "tauri://localhost";
const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const HEAR_REQUESTS = 'while IFS= read -r line; do printf "%s\\n" "$line" >> "$0"; printf "%s\\n" "$line"; done | python3 "$1" --fake';

let dataDir: string;
let prevDataDir: string | undefined;
let requestLog: string;
let daemon: ReturnType<typeof import("../../src/index.js").startDaemon>;
let token: string;
let hub: VoiceHub;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "voice-speed-"));
  requestLog = join(dataDir, "worker-requests.jsonl");
  prevDataDir = process.env.AGENTIC_DATA_DIR;
  process.env.AGENTIC_DATA_DIR = dataDir;
  const env: Record<string, string | undefined> = {
    ...process.env,
    LLM_PROVIDER: "mock",
    EMBEDDING_PROVIDER: "none",
    AGENTIC_VOICE_PREWARM: "0",
    AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["sh", "-c", HEAR_REQUESTS, requestLog, FAKE_WORKER]),
  };
  delete env["AGENTIC_VOICE"];
  const before = new Set(liveVoiceHubs);
  const { startDaemon } = await import("../../src/index.js");
  daemon = startDaemon(0, undefined, undefined, null, { env, keyStatus: () => "missing" });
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

async function setVoice(change: Record<string, unknown>): Promise<number> {
  const url = `http://127.0.0.1:${daemon.port}/settings`;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json", origin: ORIGIN };
  const view = (await (await fetch(url, { headers })).json()) as { settings: { voice: Record<string, unknown> } };
  const res = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ ...view.settings, voice: { ...view.settings.voice, ...change } }) });
  await res.arrayBuffer();
  return res.status;
}

async function openVoice() {
  const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}/voice`, { headers: { Origin: ORIGIN }, protocols: [token] });
  ws.binaryType = "arraybuffer";
  const said: ServerMessage[] = [];
  let samples = 0;
  ws.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data !== "string") samples += (e.data as ArrayBuffer).byteLength / 2;
    else {
      const m = parseServerMessage(e.data);
      if (m) said.push(m);
    }
  });
  const closed = new Promise<void>((r) => ws.addEventListener("close", () => r()));
  await waitFor("the voice socket", () => ws.readyState === WebSocket.OPEN);
  ws.send(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
  await waitFor("listening", () => said.some((m) => m.type === "voice_state" && m.state === "listening"));
  const lengthOf = async (sentence: string): Promise<number> => {
    const [from, done] = [samples, said.filter((m) => m.type === "speak_done").length];
    expect(hub.announce(sentence)).toEqual({ spoken: true });
    await waitFor("the sentence to end", () => said.filter((m) => m.type === "speak_done").length > done);
    return samples - from;
  };
  return { lengthOf, close: () => { ws.close(); return closed; } };
}

const requests = (op: string) =>
  readFileSync(requestLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>).filter((r) => r["op"] === op);

test("a speed saved while voice is on is heard from the next sentence, and no model is loaded again", async () => {
  expect(await setVoice({ enabled: true })).toBe(200);
  const v = await openVoice();
  const sentence = "One sentence that is always the same.";
  const normal = await v.lengthOf(sentence);
  expect(normal).toBeGreaterThan(0);

  expect(await setVoice({ speed: "fast" })).toBe(200);
  expect((await v.lengthOf(sentence)) / normal).toBeCloseTo(1 / 1.2, 2);
  expect(await setVoice({ speed: "slow" })).toBe(200);
  expect((await v.lengthOf(sentence)) / normal).toBeCloseTo(1 / 0.85, 2);
  expect(await setVoice({ speed: "very fast" })).toBe(400);
  expect((await v.lengthOf(sentence)) / normal).toBeCloseTo(1 / 0.85, 2);

  expect(requests("tts").map((r) => r["speed"])).toEqual(["normal", "fast", "slow", "slow"]);
  expect(requests("load")).toHaveLength(1);
  await v.close();
}, 30_000);

import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openDb, TokenStore } from "@agentic/kernel";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import { ConnectorManager, ConnectorStore, createMemoryConnectorSecrets } from "../connectors/index.js";
import type { ModelClient } from "../models/index.js";
import { DONE, waitFor } from "../../src/test-daemon.test-util.js";
import { liveVoiceHubs } from "./hub.js";
import { ProcessVoiceWorker } from "./worker-host.js";

const RATE = 16_000;
const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const FROM_TV = "Yes, zatmarena film.";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function talk() {
  const dataDir = mkdtempSync(join(tmpdir(), "television-"));
  const env = {
    AGENTIC_DATA_DIR: dataDir, LLM_PROVIDER: "llm", EMBEDDING_PROVIDER: "none", AGENTIC_VOICE: "1", AGENTIC_VOICE_PREWARM: "0", AGENTIC_VOICE_IDLE_MS: "0",
    AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", FAKE_WORKER, "--fake"]),
  };
  const before = Object.keys(env).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  let words = "What is the time?";
  let verdict = "engine";
  const asked: string[] = [];
  const answered: string[] = [];
  const brainModel: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      const text = JSON.stringify(req.messages.at(-1));
      const question = text.includes("heard");
      (question ? asked : answered).push(text);
      yield { type: "text", delta: question ? verdict : "Fine." };
      yield DONE("end");
    },
  };
  const stt = spyOn(ProcessVoiceWorker.prototype, "stt").mockImplementation(async () => ({ text: words, lang: "en" }));
  const store = new ConnectorStore({ dataDir, secrets: createMemoryConnectorSecrets(), claudeDesktopConfigPath: join(dataDir, "none.json") });
  const manager = new ConnectorManager({ store, port: () => 0, now: () => Date.now() - 1_000 });
  const { startDaemon } = await import("../../src/index.js");
  const daemon = startDaemon(0, undefined, undefined, null, { brainModel, connectors: { store, manager } });
  const token = new TokenStore(dataDir).token();
  cleanups.push(async () => {
    stt.mockRestore();
    await daemon.stop(true);
    for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(dataDir, { recursive: true, force: true });
  });
  const open = async (path: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}${path}`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
    cleanups.push(() => ws.close());
    await new Promise((r) => ws.addEventListener("open", r));
    return ws;
  };
  const voice = await open("/voice");
  const heard: ServerMessage[] = [];
  voice.addEventListener("message", (e) => {
    const m = typeof e.data === "string" ? parseServerMessage(e.data) : undefined;
    if (m) heard.push(m);
  });
  const send = (msg: object) => voice.send(JSON.stringify(msg));
  const until = <T extends ServerMessage["type"]>(type: T, count: number) =>
    waitFor(async () => heard.filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type)[count - 1]);
  const says = (sample: number, seconds = 1.5) => {
    for (let left = seconds; left > 0; left -= 0.1) voice.send(new Int16Array(RATE * 0.1).fill(sample));
    voice.send(new Int16Array(RATE * 0.5));
  };
  const app = async (turn: { turn_id: string; text: string }, threadId: string): Promise<void> => {
    send({ type: "turn_link", turn_id: turn.turn_id, client_session_id: turn.turn_id });
    const main = await open("/");
    const ended = new Promise<void>((done) => main.addEventListener("message", (e) => {
      if ((JSON.parse(e.data as string) as { type: string }).type === "session_end") done();
    }));
    main.send(JSON.stringify({ type: "session_start", trigger: "user", text: turn.text, client_session_id: turn.turn_id, thread_id: threadId }));
    await ended;
    send({ type: "speak", turn_id: turn.turn_id, text: "Fine." });
    await waitFor(async () => heard.find((m) => m.type === "speak_done" && m.turn_id === turn.turn_id));
    send({ type: "playback_stopped" });
  };
  const threadId = crypto.randomUUID();
  send({ type: "voice_start", reply_lang: "en" });
  await waitFor(async () => heard.find((m) => m.type === "voice_state" && m.state === "listening"));
  for (let i = 1; i <= 2; i++) {
    says(5_000);
    await app(await until("user_turn", i), threadId);
  }
  await waitFor(async () => asked[1]);
  return {
    dataDir, daemon, token, manager, heard, asked, answered, threadId, send, until, says, app,
    television: (seconds = 1.5) => {
      words = FROM_TV;
      verdict = "others";
      says(-5_000, seconds);
    },
    me: (text: string) => {
      words = text;
      says(5_000);
    },
  };
}

const filesIn = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? filesIn(join(dir, f)) : [join(dir, f)]));

test("the television is not answered and leaves no trace on disk; a window that never presses Answer talks on as before", async () => {
  const t = await talk();
  const answered = t.answered.length;
  t.television();
  const skipped = await t.until("turn_skipped", 1);
  expect(skipped.text).toBe(FROM_TV);
  t.me("And tomorrow?");
  const turn = await t.until("user_turn", 3);
  expect(turn.text).toBe("And tomorrow?");
  await t.app(turn, t.threadId);
  expect(t.heard.filter((m) => m.type === "user_turn")).toHaveLength(3);
  expect(t.asked).toHaveLength(3);
  expect(t.answered).toHaveLength(answered + 1);
  expect(t.answered.join()).not.toContain("zatmarena");
  const db = openDb(join(t.dataDir, "memory.sqlite"));
  cleanups.push(() => db.close());
  expect(db.query("SELECT activity, state, COUNT(*) AS n FROM model_calls GROUP BY activity, state").all()).toEqual([{ activity: "conversation", state: "done", n: t.asked.length + t.answered.length }]);
  const files = filesIn(t.dataDir);
  expect(files.length).toBeGreaterThan(0);
  expect(files.filter((f) => readFileSync(f).includes("zatmarena"))).toEqual([]);
}, 30_000);

test("the television talks over Engine's answer: the answer goes on, only its volume drops for a moment; the user's voice ends it", async () => {
  const t = await talk();
  t.me("Tell me a long story.");
  const turn = await t.until("user_turn", 3);
  t.send({ type: "turn_link", turn_id: turn.turn_id, client_session_id: turn.turn_id });
  t.send({ type: "speak", turn_id: turn.turn_id, text: "Once upon a time there was a house at the edge of a forest. ".repeat(12) });
  await Promise.all([...liveVoiceHubs].map((h) => h.turnKept(turn.turn_id)));
  const from = t.heard.length;
  const since = () => t.heard.slice(from).filter((m) => m.type === "duck" || m.type === "barge_in");
  t.television(3);
  await t.until("turn_skipped", 1);
  expect(since()).toEqual([{ type: "duck", on: true }, { type: "duck", on: false }]);
  t.me("Stop, please.");
  await t.until("user_turn", 4);
  expect(since().map((m) => m.type)).toEqual(["duck", "duck", "duck", "barge_in", "duck"]);
  expect(since().at(-1)).toEqual({ type: "duck", on: false });
}, 30_000);

test("a \"yes\" from the television, answered through the button, reaches Engine but does not approve the waiting card", async () => {
  const t = await talk();
  const { approvals } = t.manager;
  const run = spyOn(approvals, "run").mockImplementation(async () => ({ ok: true, result: { content: [] } }));
  approvals.pending.markShown(approvals.pending.create({ threadId: t.threadId, connectorId: "mail", connectorName: "Mail", toolName: "send", arguments: {} }).id);
  t.television();
  const { turn_id } = await t.until("turn_skipped", 1);
  expect(run).toHaveBeenCalledTimes(0);
  t.send({ type: "answer_skipped", turn_id });
  const turn = await t.until("user_turn", 3);
  expect(turn.turn_id).toBe(turn_id);
  await t.app({ turn_id, text: "yes" }, t.threadId);
  expect([...liveVoiceHubs].map((h) => h.spokenFrom(turn_id))).toEqual([0]);
  expect(run).toHaveBeenCalledTimes(0);
  expect(approvals.pending.forThread(t.threadId)).toHaveLength(1);
}, 30_000);

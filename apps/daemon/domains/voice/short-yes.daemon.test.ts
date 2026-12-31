import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import { DONE, startConnectorDaemon, waitFor } from "../../src/test-daemon.test-util.js";
import { ConnectorManager, ConnectorStore, createMemoryConnectorSecrets } from "../connectors/index.js";
import { liveVoiceHubs } from "./hub.js";
import { ProcessVoiceWorker } from "./worker-host.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function say(port: number, token: string, text: string, threadId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: "c", thread_id: threadId })));
    ws.addEventListener("message", (e) => {
      if ((JSON.parse(e.data as string) as { type: string }).type !== "session_end") return;
      ws.close();
      resolve();
    });
    ws.addEventListener("error", () => reject(new Error("ws error")));
  });
}

test("a \"yes\" too short for ordinary speech answers a waiting card; a noise of the same length does not touch it", async () => {
  const env: Record<string, string> = {
    AGENTIC_VOICE: "1",
    AGENTIC_VOICE_PREWARM: "0",
    AGENTIC_VOICE_IDLE_MS: "0",
    AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py"), "--fake"]),
  };
  const before = Object.keys(env).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  cleanups.push(() => {
    for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });
  const dataDir = mkdtempSync(join(tmpdir(), "spoken-approval-"));
  const d = await startConnectorDaemon(dataDir, (port) => {
    const store = new ConnectorStore({ dataDir, secrets: createMemoryConnectorSecrets(), claudeDesktopConfigPath: join(dataDir, "none.json") });
    return { store, manager: new ConnectorManager({ store, port, now: () => Date.now() - 1_000 }) };
  }, [[{ type: "text", delta: "Hello." }, DONE("end")], [{ type: "text", delta: "yes" }, DONE("end")], [{ type: "text", delta: "Sent." }, DONE("end")]]);
  cleanups.push(async () => {
    await d.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const { approvals } = d.manager;
  const run = spyOn(approvals, "run").mockImplementation(async () => ({ ok: true, result: { content: [] } }));
  let words = "Thank you.";
  const stt = spyOn(ProcessVoiceWorker.prototype, "stt").mockImplementation(async () => ({ text: words, lang: "en" }));
  cleanups.push(() => stt.mockRestore());
  const plainVad = ProcessVoiceWorker.prototype.vad;
  const vad = spyOn(ProcessVoiceWorker.prototype, "vad").mockImplementation(async function (this: ProcessVoiceWorker, pcm) {
    return (await plainVad.call(this, pcm)).map((p) => (p > 0.5 ? 0.99 : p));
  });
  cleanups.push(() => vad.mockRestore());

  const threadId = crypto.randomUUID();
  await say(d.port, d.token, "hello", threadId);

  const voice = new WebSocket(`ws://127.0.0.1:${d.port}/voice`, { headers: { Origin: "tauri://localhost" }, protocols: [d.token] });
  cleanups.push(() => voice.close());
  const heard: ServerMessage[] = [];
  voice.addEventListener("message", (e) => {
    const m = typeof e.data === "string" ? parseServerMessage(e.data) : undefined;
    if (m) heard.push(m);
  });
  await new Promise((r) => voice.addEventListener("open", r));
  voice.send(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
  const states = (state: string): number => heard.filter((m) => m.type === "voice_state" && m.state === state).length;
  await waitFor(async () => states("listening") || undefined);
  const sound = (): void => {
    voice.send(new Int16Array(512 * 5).fill(5_000));
    voice.send(new Int16Array(512 * 20));
  };
  const turn = () => heard.find((m) => m.type === "user_turn");

  sound();
  await waitFor(async () => (states("listening") >= 2 ? true : undefined));
  expect(stt).toHaveBeenCalledTimes(0);

  approvals.pending.markShown(approvals.pending.create({ threadId, connectorId: "mail", connectorName: "Mail", toolName: "send", arguments: {} }).id);
  sound();
  await waitFor(async () => (states("listening") >= 3 ? true : undefined));
  expect(stt).toHaveBeenCalledTimes(1);
  expect(turn()).toBeUndefined();
  expect(approvals.pending.forThread(threadId)[0]?.cardShownAt).toBeDefined();

  words = "Yes.";
  sound();
  const { turn_id, text } = (await waitFor(async () => turn())) as Extract<ServerMessage, { type: "user_turn" }>;
  voice.send(JSON.stringify({ type: "turn_link", turn_id, client_session_id: "c" }));
  await waitFor(async () => ([...liveVoiceHubs].some((h) => h.spoken("c")) ? true : undefined));
  await say(d.port, d.token, text, threadId);
  expect(run).toHaveBeenCalledTimes(1);
  expect(approvals.pending.forThread(threadId)).toEqual([]);
});

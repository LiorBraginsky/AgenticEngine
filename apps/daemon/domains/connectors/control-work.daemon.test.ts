import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TokenStore } from "@agentic/kernel";
import type { ModelClient, ModelEvent } from "../models/index.js";
import { CatalogEntry, macControlEntry } from "./catalog.js";
import { ConnectorManager } from "./manager.js";
import { createMemoryConnectorSecrets } from "./secrets.js";
import { ConnectorStore } from "./store.js";

const ORIGIN = "tauri://localhost";
const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const DONE = (stop: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason: stop, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });
const rounds: ModelEvent[][] = [
  [{ type: "tool_call", call: { id: "o1", name: "turn_on_connector", input: { connector: "mac-control" } } }, DONE("tool_use")],
  [{ type: "text", delta: "Press Turn on." }, DONE("end")],
];
let round = 0;
const brainModel: ModelClient = {
  ref: { provider: "fake", model: "m" },
  capabilities: { tools: true, streaming: true, promptCaching: false },
  async *stream() {
    for (const e of rounds[Math.min(round++, rounds.length - 1)]!) yield e;
  },
};

let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let token: string;
let dataDir: string;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "control-work-"));
  const program = join(dataDir, "mac-control");
  writeFileSync(
    program,
    `#!${process.execPath}
for await (const line of console) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const result = method === "initialize" ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } : { tools: [] };
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
}
`,
    { mode: 0o755 },
  );
  const env: Record<string, string> = {
    AGENTIC_DATA_DIR: dataDir,
    LLM_PROVIDER: "llm",
    EMBEDDING_PROVIDER: "none",
    AGENTIC_VOICE: "1",
    AGENTIC_VOICE_PREWARM: "0",
    AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", FAKE_WORKER, "--fake"]),
    AGENTIC_VOICE_IDLE_MS: "0",
  };
  for (const [k, v] of Object.entries(env)) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
  const { startDaemon } = await import("../../src/index.js");
  const store = new ConnectorStore({ dataDir, secrets: createMemoryConnectorSecrets() });
  const manager = new ConnectorManager({ store, port: () => server.port!, catalog: macControlEntry(program).map((e) => CatalogEntry.parse(e)) });
  server = startDaemon(0, undefined, undefined, null, { brainModel, connectors: { store, manager } });
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await server.stop(true);
  rmSync(dataDir, { recursive: true, force: true });
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

async function until<T>(get: () => Promise<T | undefined> | T | undefined, what: string): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const v = await get();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise<void>((r) => setTimeout(r, 5));
  }
}

async function open(path: string): Promise<{ ws: WebSocket; frames: string[] }> {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port!}${path}`, { headers: { Origin: ORIGIN }, protocols: [token] });
  const frames: string[] = [];
  ws.addEventListener("message", (e: MessageEvent) => typeof e.data === "string" && void frames.push(e.data));
  await new Promise<void>((res, rej) => {
    ws.addEventListener("open", () => res());
    ws.addEventListener("error", () => rej(new Error(`ws error on ${path}`)));
  });
  return { ws, frames };
}

const engineCall = async (tool: string, args: object = {}): Promise<string> =>
  (
    await fetch(`http://127.0.0.1:${server.port!}/connectors/apps/call`, {
      method: "POST",
      headers: { Origin: ORIGIN, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ connector_id: "engine", tool_name: tool, arguments: args }),
    })
  ).text();

test("permission for a piece of work outlives a voice talk that closes, and ends with the conversation", async () => {
  const session = await open("/");
  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "open Notes", client_session_id: "s" }));
  const id = await until(() => /"approval_id":"([^"]+)"/.exec(session.frames.join())?.[1], "the card");
  await until(() => session.frames.some((f) => f.includes("Press Turn on.")) || undefined, "the words beside the card");
  await engineCall("approve", { approval_id: id });
  expect(await engineCall("work_state")).toContain('"on"');

  const voice = await open("/voice");
  voice.ws.send(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
  await until(() => voice.frames.some((f) => f.includes('"listening"')) || undefined, "listening");
  voice.ws.send(JSON.stringify({ type: "voice_stop" }));
  await until(() => voice.frames.some((f) => f.includes('"idle"')) || undefined, "the talk is over");
  expect(await engineCall("work_state")).toContain('"on"');

  session.ws.close();
  await until(async () => (await engineCall("work_state")).includes('"off"') || undefined, "the conversation is over");
  voice.ws.close();
});

import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { daemonEnv } from "../../../test-setup/daemon-env.js";
import { ConnectorManager, ConnectorStore, createMemoryConnectorSecrets } from "../domains/connectors/index.js";
import type { ModelClient, ModelEvent } from "../domains/models/index.js";
import { VoiceHub } from "../domains/voice/index.js";
import { startDaemon } from "./index.js";
import { seedTestToken } from "./test-token.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const done = (stopReason: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });

test("the daemon runs a reading tool of its own while it still waits to hear if the phrase goes on", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "read-at-once-"));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const dataDirBefore = process.env["AGENTIC_DATA_DIR"];
  process.env["AGENTIC_DATA_DIR"] = dataDir;
  cleanups.push(() => {
    if (dataDirBefore === undefined) delete process.env["AGENTIC_DATA_DIR"];
    else process.env["AGENTIC_DATA_DIR"] = dataDirBefore;
  });
  const token = seedTestToken(dataDir);
  let keep: (kept: boolean) => void = () => undefined;
  const window = new Promise<boolean>((r) => (keep = r));
  const kept = spyOn(VoiceHub.prototype, "turnKept").mockImplementation(() => window);
  cleanups.push(() => kept.mockRestore());

  let answer: (content: string) => void = () => undefined;
  const found = new Promise<string>((r) => (answer = r));
  const brainModel: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      const result = req.messages.find((m) => m.role === "tool");
      if (!result) {
        yield { type: "tool_call", call: { id: "t", name: "task_find", input: { query: "prices" } } };
        yield done("tool_use");
        return;
      }
      answer(JSON.stringify(result));
      yield { type: "text", delta: "ok" };
      yield done("end");
    },
  };
  const env = daemonEnv({ home: homedir(), dataDir, port: 0 }, { LLM_PROVIDER: "llm", AGENTIC_VOICE: "1", AGENTIC_VOICE_PREWARM: "0" });
  const store = new ConnectorStore({ dataDir, secrets: createMemoryConnectorSecrets(), claudeDesktopConfigPath: join(dataDir, "none.json") });
  const manager = new ConnectorManager({ store, port: () => server.port! });
  cleanups.push(() => manager.closeAll());
  const server = startDaemon(0, undefined, undefined, null, { brainModel, env, connectors: { store, manager } });
  cleanups.push(() => server.stop(true));

  const ws = new WebSocket(`ws://127.0.0.1:${server.port}`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
  cleanups.push(() => ws.close());
  const ended = new Promise<void>((resolve, reject) => {
    ws.addEventListener("message", (e) => {
      if ((JSON.parse(e.data as string) as { type: string }).type === "session_end") resolve();
    });
    ws.addEventListener("error", () => reject(new Error("ws error")));
  });
  ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "What about the prices?", client_session_id: "c" })));
  expect(await found).toContain("task_find");
  keep(true);
  await ended;
});

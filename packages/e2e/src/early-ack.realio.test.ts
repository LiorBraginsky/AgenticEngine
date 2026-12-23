import { test, expect, afterAll } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ConnectionManager } from "../../../apps/overlay/src/ws/connection-manager.js";
import type { WebSocketLike } from "../../../apps/overlay/src/ws/types.js";
import { TokenStore } from "@agentic/kernel";
import { createLlmAgentProvider } from "../../../apps/daemon/domains/providers/index.js";
import type { ModelClient } from "../../../apps/daemon/domains/models/index.js";

function realFactory(url: string, token: string, onOpen: () => void): WebSocketLike {
  const s = new WebSocket(url, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
  s.addEventListener("open", onOpen);
  return {
    send: (d) => s.send(d),
    close: () => s.close(),
    addEventListener: (t, cb) => s.addEventListener(t, (e: unknown) => cb({ data: (e as MessageEvent)?.data })),
  };
}

const stops: Array<() => void> = [];
const prevEnv = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER };
afterAll(() => {
  for (const stop of stops) stop();
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

test("real daemon acks before the model answers; the overlay then runs on the turn timer", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "early-ack-realio-"));
  stops.push(() => rmSync(dataDir, { recursive: true, force: true }));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";

  let release!: () => void;
  const released = new Promise<void>((r) => { release = r; });
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const model: ModelClient = {
    ref: { provider: "test", model: "held" },
    capabilities: { tools: false, streaming: true, promptCaching: false },
    async *stream() {
      await released;
      yield { type: "text", delta: "done thinking" };
      yield { type: "done", stopReason: "end", usage };
    },
  };
  const { startDaemon } = await import("../../../apps/daemon/src/index.js");
  const daemon = startDaemon(0, createLlmAgentProvider({ id: "llm", model }));
  stops.push(() => daemon.stop(true));
  const token = new TokenStore(dataDir).token();

  const armed = new Map<number, number>();
  let nextId = 1;
  let opened!: () => void;
  const open = new Promise<void>((r) => { opened = r; });
  const mgr = new ConnectionManager((url) => realFactory(url.replace(/:\d+$/, `:${daemon.port}`), token, opened), token, {
    setTimeoutFn: (_cb, ms) => { const id = nextId++; armed.set(id, ms); return id as unknown as ReturnType<typeof setTimeout>; },
    clearTimeoutFn: (h) => { armed.delete(h as unknown as number); },
  });
  stops.push(() => mgr.dismiss());
  mgr.connect();
  await open;

  let shown = "";
  let armedAtAck: number[] = [];
  const turn = mgr.runSession("think long", {
    handshakeTimeoutMs: 30_000,
    turnTimeoutMs: 660_000,
    onAck: () => {
      armedAtAck = [...armed.values()];
      release();
    },
    onShowText: (c) => { shown = c; },
  });
  const result = await turn;
  expect(result.reason).toBe("completed");
  expect(shown).toBe("done thinking");
  expect(armedAtAck).toEqual([660_000]);
}, 10_000);

/**
 * Packaged app: Quit closes the overlay's socket and SIGTERMs the daemon at once. The socket's
 * close starts the thread's dismiss (persist + distill, ADR-0012); server.stop() must not resolve
 * (and the process must not exit) until that distill has settled. Real daemon, real socket.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenStore } from "../domains/memory/token-store.js";
import type { MemoryProvider } from "../domains/memory/memory-provider.js";

let dataDir: string;

beforeAll(() => {
  dataDir = mkdtempSync(join(tmpdir(), "stop-waits-dismiss-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.MEMORY_PROVIDER = "dumb-tail";
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";
});
afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

async function until(cond: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

test("server.stop(true) waits for the dismiss/distill that the socket close started", async () => {
  const { startDaemon } = await import("./index.js");
  const { buildMemoryProvider } = await import("../domains/memory/memory-provider-selector.js");
  const real = buildMemoryProvider();
  let distillStarted = false;
  let release!: () => void;
  const latch = new Promise<void>((r) => (release = r));
  const slow: MemoryProvider = {
    id: real.id,
    retrieve: (store, threadId) => real.retrieve(store, threadId),
    distill: async (store, threadId) => {
      distillStarted = true;
      await latch;
      return real.distill(store, threadId);
    },
  };
  const server = startDaemon(0, undefined, slow);
  let stopped = false;
  try {
    const token = new TokenStore(dataDir).token();
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("ws error")));
    });
    // One mock turn, so the socket has touched a thread that close(ws) will dismiss.
    await new Promise<void>((resolve) => {
      const cid = crypto.randomUUID();
      let sid: string | undefined;
      ws.addEventListener("message", (e) => {
        const m = JSON.parse(e.data as string);
        if (m.type === "session_ack" && m.client_session_id === cid) sid = m.session_id;
        else if (m.type === "tool_call" && m.session_id === sid) {
          const pick = m.payload.args.picker.palette[0];
          ws.send(JSON.stringify({ type: "tool_result", session_id: sid, call_id: m.call_id, payload: { tool: "show_color_picker", result: { picked: pick } } }));
        } else if (m.type === "session_end" && m.session_id === sid) resolve();
      });
      ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "remember: I like teal", client_session_id: cid }));
    });

    const stopping = server.stop(true).then(() => void (stopped = true));
    await until(() => distillStarted, "the close to start the distill");
    await Bun.sleep(50); // a window in which an early-resolving stop() would show
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
  } finally {
    release();
    if (!stopped) await server.stop(true);
  }
}, 15_000);

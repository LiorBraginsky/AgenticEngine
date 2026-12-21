/**
 * A turn whose start fails (the memory store cannot resolve the conversation) ends with
 * session_end {reason:"error"} at once, instead of leaving the overlay waiting with no frame. The
 * same socket then carries the next turn.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { TokenStore } from "@agentic/kernel";

let dataDir: string;
let server: ReturnType<typeof import("./index.js").startDaemon>;
let token: string;
const ORIGIN = "tauri://localhost";

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "turn-start-failure-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";
  const { startDaemon } = await import("./index.js");
  server = startDaemon(0);
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await server.stop(true);
  rmSync(dataDir, { recursive: true, force: true });
});

type Frame = { type: string; session_id?: string; client_session_id?: string; reason?: string };

function openSocket(): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    ws.addEventListener("open", () => resolve(ws));
    ws.addEventListener("error", () => reject(new Error("ws error")));
  });
}

/** Starts a turn and resolves with its first frame after the ack (or rejects after `ms`). */
function afterAck(ws: WebSocket, text: string, ms: number): Promise<Frame> {
  return new Promise((resolve, reject) => {
    const cid = crypto.randomUUID();
    let sid: string | undefined;
    const timer = setTimeout(() => { ws.removeEventListener("message", onMsg); reject(new Error("no frame after the ack")); }, ms);
    const onMsg = (e: MessageEvent) => {
      const m = JSON.parse(e.data as string) as Frame;
      if (m.type === "session_ack" && m.client_session_id === cid) { sid = m.session_id; return; }
      if (sid !== undefined && m.session_id === sid) {
        clearTimeout(timer);
        ws.removeEventListener("message", onMsg);
        resolve(m);
      }
    };
    ws.addEventListener("message", onMsg);
    ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: cid }));
  });
}

test("a failed turn start ends the turn with an error, and the socket keeps working", async () => {
  const ws = await openSocket();
  try {
    const db = new Database(join(dataDir, "memory.sqlite"));
    try {
      db.run("ALTER TABLE threads RENAME TO threads_away");
      const failed = await afterAck(ws, "hello", 3000);
      expect(failed).toMatchObject({ type: "session_end", reason: "error" });
      db.run("ALTER TABLE threads_away RENAME TO threads");
    } finally {
      db.close();
    }
    // The mock agent answers with a tool call: the next turn runs.
    const next = await afterAck(ws, "hello again", 3000);
    expect(next.type).toBe("tool_call");
  } finally {
    ws.close();
  }
}, 15_000);

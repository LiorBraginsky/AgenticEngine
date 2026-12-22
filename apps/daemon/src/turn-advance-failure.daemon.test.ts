/**
 * A provider that throws (instead of returning its typed error) ends the turn with
 * session_end {reason:"error"} at once, whether or not it had already acked the turn, and the
 * socket carries the next turn. Before, the error escaped the socket's message handler and the
 * overlay got no end for the turn.
 */
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenStore } from "@agentic/kernel";
import type { AgentProvider } from "../domains/providers/index.js";

let dataDir: string;
let server: ReturnType<typeof import("./index.js").startDaemon>;
let token: string;
const ORIGIN = "tauri://localhost";

/** Throws on "boom" (before any frame), on "late boom" (after its early ack); answers otherwise. */
const provider: AgentProvider = {
  id: "throwing",
  async advance(_state, inbound, hooks) {
    if (inbound.type !== "session_start") throw new Error("only turns are expected here");
    const session_id = crypto.randomUUID();
    if (inbound.text === "boom") throw new Error("provider blew up");
    if (inbound.text === "late boom") {
      hooks?.emitEarly?.({ type: "session_ack", session_id, client_session_id: inbound.client_session_id });
      throw Object.assign(new Error("provider blew up after its ack"), { turn: inbound });
    }
    return {
      ok: true,
      nextState: { phase: "done", session_id, messages: [] },
      outbound: [
        { type: "session_ack", session_id, client_session_id: inbound.client_session_id },
        { type: "session_end", session_id, reason: "completed" },
      ],
    };
  },
};

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "turn-advance-failure-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";
  const { startDaemon } = await import("./index.js");
  server = startDaemon(0, provider);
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

/** Starts a turn; resolves with every frame of it up to its session_end (or rejects after `ms`). */
function turn(ws: WebSocket, text: string, ms: number): Promise<Frame[]> {
  return new Promise((resolve, reject) => {
    const cid = crypto.randomUUID();
    const seen: Frame[] = [];
    let sid: string | undefined;
    const timer = setTimeout(() => { ws.removeEventListener("message", onMsg); reject(new Error(`no session_end for "${text}"`)); }, ms);
    const onMsg = (e: MessageEvent) => {
      const m = JSON.parse(e.data as string) as Frame;
      if (m.type === "session_ack" && m.client_session_id === cid) sid = m.session_id;
      if (sid === undefined || m.session_id !== sid) return;
      seen.push(m);
      if (m.type === "session_end") {
        clearTimeout(timer);
        ws.removeEventListener("message", onMsg);
        resolve(seen);
      }
    };
    ws.addEventListener("message", onMsg);
    ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: cid }));
  });
}

test("a provider that throws ends its turn with an error, before or after its ack, and the socket keeps working", async () => {
  const ws = await openSocket();
  try {
    const early = await turn(ws, "boom", 3000);
    expect(early.map((f) => f.type)).toEqual(["session_ack", "session_end"]);
    expect(early.at(-1)?.reason).toBe("error");
    const late = await turn(ws, "late boom", 3000);
    expect(late.map((f) => f.type)).toEqual(["session_ack", "session_end"]); // one ack: its own
    expect(late.at(-1)?.reason).toBe("error");
    const next = await turn(ws, "hello", 3000);
    expect(next.at(-1)?.reason).toBe("completed");
  } finally {
    ws.close();
  }
}, 15_000);

test("the log names the failure of a throwing provider and holds nothing the user said", async () => {
  const logged: string[] = [];
  const spies = (["log", "info", "debug", "warn", "error"] as const).map((m) =>
    spyOn(console, m).mockImplementation((...args: unknown[]) => void logged.push(Bun.inspect(args, { depth: 6 }))),
  );
  const ws = await openSocket();
  try {
    for (const text of ["boom", "late boom"]) expect((await turn(ws, text, 3000)).at(-1)?.reason).toBe("error");
  } finally {
    ws.close();
    for (const s of spies) s.mockRestore();
  }
  const log = logged.join("\n");
  expect(log).toContain("provider blew up after its ack");
  expect(log).not.toContain("boom");
}, 15_000);

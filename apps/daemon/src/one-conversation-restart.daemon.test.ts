/**
 * One conversation across a restart: a turn without a thread id continues the daemon's current
 * conversation, also in a new daemon process on the same data dir. Real daemon, real socket, real
 * store and keyless DumbTail memory; only the agent provider is a recording fake.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { TokenStore } from "@agentic/kernel";
import type { Envelope } from "@agentic/protocol";
import { DumbTailProvider, type SessionMessage } from "../domains/memory/index.js";
import type { AgentProvider, ProviderSessionState } from "../domains/providers/index.js";

const ORIGIN = "tauri://localhost";
const ENV_KEYS = ["AGENTIC_DATA_DIR", "EMBEDDING_PROVIDER"] as const;
let dataDir: string;
let prevEnv: Record<string, string | undefined>;

beforeAll(() => {
  prevEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  dataDir = mkdtempSync(join(tmpdir(), "one-conversation-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = "none";
});
afterAll(() => {
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

/** Answers every turn with "ok." and records the prior context the daemon handed it. */
function recordingProvider(): { provider: AgentProvider; priors: SessionMessage[][] } {
  const priors: SessionMessage[][] = [];
  const provider: AgentProvider = {
    id: "recording",
    advance: (state: ProviderSessionState | undefined, inbound) => {
      const sid = crypto.randomUUID();
      const prior = state?.messages ?? [];
      priors.push(prior);
      const text = inbound.type === "session_start" ? (inbound.text ?? "") : "";
      const end: Envelope = { type: "session_end", session_id: sid, reason: "completed" };
      return Promise.resolve({
        ok: true as const,
        nextState: { phase: "done" as const, session_id: sid, messages: [...prior, { role: "user", content: text }, { role: "assistant", content: "ok." }] },
        outbound: [end],
      });
    },
  };
  return { provider, priors };
}

async function openSocket(port: number): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: ORIGIN }, protocols: [new TokenStore(dataDir).token()] });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("ws error")), { once: true });
  });
  return ws;
}

/** One turn with NO thread_id, as the overlay sends a normal turn. */
function turn(ws: WebSocket, text: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("turn timeout")), 5000);
    const onMsg = (e: MessageEvent) => {
      if ((JSON.parse(e.data as string) as { type: string }).type !== "session_end") return;
      clearTimeout(timer);
      ws.removeEventListener("message", onMsg);
      resolve();
    };
    ws.addEventListener("message", onMsg);
    ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: crypto.randomUUID() }));
  });
}

async function until(cond: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

function read<T>(sql: string, ...args: string[]): T[] {
  const db = new Database(join(dataDir, "memory.sqlite"), { readonly: true });
  try {
    return db.query(sql).all(...args) as T[];
  } finally {
    db.close();
  }
}
const factCount = (text: string): number =>
  read<{ fact: string }>("SELECT fact FROM distilled_facts").filter((f) => f.fact.includes(text)).length;

test("after a daemon restart a turn without thread_id continues the same conversation and sees its last turns", async () => {
  const { startDaemon } = await import("./index.js");

  // Daemon 1: one turn, then the socket closes (dismiss: the thread is distilled and marked dismissed).
  const first = recordingProvider();
  const daemon1 = startDaemon(0, first.provider, new DumbTailProvider(), null, { env: { ...process.env, AGENTIC_MEMORY_IDLE_MS: "0" } });
  try {
    const ws = await openSocket(daemon1.port!);
    await turn(ws, "my sister is called Dana");
    ws.close();
    await until(() => factCount("sister is called Dana") === 1, "the dismiss distill");
  } finally {
    await daemon1.stop(true);
  }
  const [thread] = read<{ thread_id: string; status: string }>("SELECT thread_id, status FROM threads");
  expect(thread?.status).toBe("dismissed");

  // Daemon 2, same data dir: the next turn without a thread id continues that conversation.
  const second = recordingProvider();
  const daemon2 = startDaemon(0, second.provider, new DumbTailProvider(), null, { env: { ...process.env, AGENTIC_MEMORY_IDLE_MS: "50" } });
  try {
    const ws = await openSocket(daemon2.port!);
    await turn(ws, "I live in Haifa");
    // (a) the model was given the first turn's messages as prior context.
    expect(second.priors).toHaveLength(1);
    expect(second.priors[0]).toEqual(expect.arrayContaining([
      { role: "user", content: "my sister is called Dana" },
      { role: "assistant", content: "ok." },
    ]));
    // The continued (dismissed) thread still goes through idle consolidation, incrementally.
    await until(() => factCount("I live in Haifa") === 1, "the idle distill of the continued thread");
    expect(factCount("sister is called Dana")).toBe(1);
    ws.close();
  } finally {
    await daemon2.stop(true);
  }

  // (b) both turns are stored in one thread.
  const threads = read<{ thread_id: string }>("SELECT thread_id FROM threads");
  expect(threads).toEqual([{ thread_id: thread!.thread_id }]);
  const messages = read<{ content: string }>("SELECT content FROM messages WHERE thread_id = ? ORDER BY turn_index", thread!.thread_id);
  expect(messages.map((m) => m.content)).toEqual(["my sister is called Dana", "ok.", "I live in Haifa", "ok."]);
});

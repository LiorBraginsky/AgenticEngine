import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { seedTestToken } from "./test-token.js";
import type { Envelope } from "@agentic/protocol";
import { seedErasedMessage } from "../../../test-setup/erased-message.js";
import { DumbTailProvider, MemoryStore, RuleBasedScanner, WriteGate, type SessionMessage } from "../domains/memory/index.js";
import type { AgentProvider, ProviderSessionState } from "../domains/providers/index.js";

const ORIGIN = "tauri://localhost";
const MARKER = "[forgotten]";
const ENV_KEYS = ["AGENTIC_DATA_DIR", "EMBEDDING_PROVIDER"] as const;
const HOUR = 60 * 60 * 1000;
const DAY1 = Date.UTC(2020, 0, 10);
const DAY2 = DAY1 + 24 * HOUR;

let dataDir: string;
let prevEnv: Record<string, string | undefined>;
let daemon: ReturnType<typeof import("./index.js").startDaemon>;
let base: string;
let token: string;
const priors: SessionMessage[][] = [];
const ids: Record<"m1" | "m2" | "m3" | "m4" | "fact" | "humanFact", string> = { m1: "", m2: "", m3: "", m4: "", fact: "", humanFact: "" };
const threads = { t1: "", t2: "" };

const provider: AgentProvider = {
  id: "recording",
  advance: async (state: ProviderSessionState | undefined, inbound) => {
    const sid = crypto.randomUUID();
    const prior = state?.messages ?? [];
    priors.push(prior);
    const text = inbound.type === "session_start" ? (inbound.text ?? "") : "";
    const end: Envelope = { type: "session_end", session_id: sid, reason: "completed" };
    return {
      ok: true as const,
      nextState: { phase: "done" as const, session_id: sid, messages: [...prior, { role: "user", content: text }, { role: "assistant", content: "ok." }] },
      outbound: [end],
    };
  },
};

function read<T>(sql: string, ...args: (string | number)[]): T[] {
  const db = new Database(join(dataDir, "memory.sqlite"), { readonly: true });
  try {
    return db.query(sql).all(...args) as T[];
  } finally {
    db.close();
  }
}
const contentOf = (id: string): string | undefined => read<{ content: string }>("SELECT content FROM messages WHERE id = ?", id)[0]?.content;
const mirror = (threadId: string): string => readFileSync(join(dataDir, "threads", `${threadId}.jsonl`), "utf8");
const MINTED = new Set(["id", "thread_id", "target_message_id", "session_id", "created_at", "turn_index"]);
const mirrorWords = (threadId: string): string =>
  mirror(threadId)
    .split("\n")
    .map((line) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        return line;
      }
      if (typeof parsed !== "object" || parsed === null) return line;
      return JSON.stringify(Object.fromEntries(Object.entries(parsed).filter(([k]) => !MINTED.has(k))));
    })
    .join("\n");
function traces(text: string): number {
  const like = `%${text}%`;
  const rows = read<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM messages WHERE content LIKE ?)
          + (SELECT COUNT(*) FROM mutations WHERE replacement_content LIKE ? OR reason LIKE ?)
          + (SELECT COUNT(*) FROM message_fts WHERE content LIKE ?) AS n`,
    like, like, like, like,
  )[0]!.n;
  const files = read<{ thread_id: string }>("SELECT thread_id FROM threads").filter((t) => {
    try {
      return mirrorWords(t.thread_id).includes(text);
    } catch {
      return false;
    }
  }).length;
  return rows + files;
}

function forget(body: unknown, auth = true): Promise<Response> {
  return fetch(`${base}/memory/forget`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
}

async function feed(): Promise<{ id: string; role: string; content: string; created_at: number }[]> {
  const res = await fetch(`${base}/memory/conversation?limit=100`, { headers: { authorization: `Bearer ${token}` } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { messages: { id: string; role: string; content: string; created_at: number }[] }).messages;
}

async function openSocket(): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("ws error")), { once: true });
  });
  return ws;
}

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

const priorText = (p: SessionMessage[] | undefined): string => (p ?? []).map((m) => m.content).join("\n");

beforeAll(async () => {
  prevEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  dataDir = mkdtempSync(join(tmpdir(), "forget-message-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = "none";

  const store = new MemoryStore({ dataDir });
  const gate = new WriteGate(store, new RuleBasedScanner());
  threads.t1 = store.createThread();
  threads.t2 = store.createThread();
  [ids.m1, ids.m2, ids.m3] = store.appendMessages(threads.t1, [
    { role: "user", content: "kiwi alpha secret" },
    { role: "assistant", content: "kiwi beta reply" },
    { role: "user", content: "kiwi gamma next day" },
  ], "seed-1") as [string, string, string];
  [ids.m4] = store.appendMessages(threads.t2, [{ role: "user", content: "kiwi delta other thread" }], "seed-2") as [string];
  const db = store.rawDb();
  const at = db.query("UPDATE messages SET created_at = ? WHERE id = ?");
  at.run(DAY1 + 10 * HOUR, ids.m1);
  at.run(DAY1 + 23 * HOUR, ids.m2);
  at.run(DAY2 + 1 * HOUR, ids.m3);
  at.run(DAY1 + 12 * HOUR, ids.m4);
  const active = db.query("UPDATE threads SET last_active_at = ? WHERE thread_id = ?");
  active.run(DAY2 + 2 * HOUR, threads.t1);
  active.run(DAY1 + 12 * HOUR, threads.t2);
  gate.edit(ids.m1, "kiwi corrected alpha", { actor: "user", authored_by: "human" }, "kiwi reason alpha");
  expect(store.upsertMessageEmbedding(ids.m1, "test-model", 2, new Uint8Array(8))).toBe("written");
  ids.fact = store.insertFact({ fact: "Likes kiwi", canonical: "likes kiwi", provenance: ids.m1, scope: "cross-thread", expiry: null, confidence: 0.9, authored_by: "machine", topics: [] }, "test");
  ids.humanFact = store.insertFact({ fact: "Lives in Lviv", canonical: "lives in lviv", provenance: ids.m1, scope: "cross-thread", expiry: null, confidence: 1, authored_by: "human", topics: [] }, "test");
  seedErasedMessage(store, ids.m1);
  store.close();

  token = seedTestToken(dataDir);
  const { startDaemon } = await import("./index.js");
  daemon = startDaemon(0, provider, new DumbTailProvider(), null, { env: { ...process.env, AGENTIC_MEMORY_IDLE_MS: "0" } });
  base = `http://127.0.0.1:${daemon.port}`;
});

afterAll(async () => {
  await daemon.stop(true);
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

test("a message or a day is refused with 400 and every word stays; no token is still 401", async () => {
  expect((await forget({ target_type: "message", message_id: ids.m2 }, false)).status).toBe(401);
  for (const body of [
    { target_type: "message", message_id: ids.m2 },
    { target_type: "day", from: DAY1, to: DAY2 },
    { target_type: "thread", thread_id: threads.t1 },
  ]) {
    const res = await forget(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "bad_body" });
  }
  expect([ids.m2, ids.m3, ids.m4].map(contentOf)).toEqual(["kiwi beta reply", "kiwi gamma next day", "kiwi delta other thread"]);
  expect(mirror(threads.t1)).toContain("kiwi beta reply");
  expect(read("SELECT 1 FROM mutations WHERE kind = 'tombstone' AND target_message_id != ?", ids.m1)).toEqual([]);
});

test("a message erased by an older version stays erased: in the feed, on disk and in the next turn", async () => {
  expect(contentOf(ids.m1)).toBe(MARKER);
  for (const words of ["kiwi alpha", "corrected alpha", "kiwi reason alpha"]) expect(traces(words)).toBe(0);
  expect((await feed()).find((m) => m.id === ids.m1)?.content).toBe(MARKER);
  const ws = await openSocket();
  try {
    await turn(ws, "what do you remember?");
  } finally {
    ws.close();
  }
  const prior = priors.at(-1);
  expect(prior).toEqual(expect.arrayContaining([{ role: "user", content: MARKER }]));
  expect(priorText(prior)).toContain("kiwi beta reply");
  expect(priorText(prior)).not.toContain("alpha");
});

test("the fact target is unchanged: a non-string reason is ignored, not refused", async () => {
  const res = await forget({ target_type: "fact", fact_id: ids.humanFact, reason: 42 });
  expect(res.status).toBe(204);
  expect(read("SELECT 1 FROM distilled_facts WHERE id = ?", ids.humanFact)).toEqual([]);
});

/**
 * POST /memory/forget for one message and for one day. Real daemon, real socket, real store and
 * keyless DumbTail memory; only the agent provider is a fake that records the prior context the
 * daemon hands it and can hold a turn open.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { TokenStore } from "@agentic/kernel";
import type { Envelope } from "@agentic/protocol";
import { DumbTailProvider, MemoryStore, RuleBasedScanner, WriteGate, type SessionMessage } from "../domains/memory/index.js";
import type { AgentProvider, ProviderSessionState } from "../domains/providers/index.js";

const ORIGIN = "tauri://localhost";
const MARKER = "[forgotten]";
const ENV_KEYS = ["AGENTIC_DATA_DIR", "EMBEDDING_PROVIDER"] as const;
const HOUR = 60 * 60 * 1000;
/** Two fixed days far from now, so no live turn ever falls into them. */
const DAY1 = Date.UTC(2020, 0, 10);
const DAY2 = DAY1 + 24 * HOUR;

let dataDir: string;
let prevEnv: Record<string, string | undefined>;
let daemon: ReturnType<typeof import("./index.js").startDaemon>;
let base: string;
let token: string;
const priors: SessionMessage[][] = [];
/** When set, the next session_start waits on it after recording its prior context. */
let hold: { entered: () => void; release: Promise<void> } | undefined;
const ids: Record<"m1" | "m2" | "m3" | "m4" | "fact" | "humanFact", string> = { m1: "", m2: "", m3: "", m4: "", fact: "", humanFact: "" };
const threads = { t1: "", t2: "" };

/** Answers every turn with "ok." and records the prior context the daemon handed it. */
const provider: AgentProvider = {
  id: "recording",
  advance: async (state: ProviderSessionState | undefined, inbound) => {
    const sid = crypto.randomUUID();
    const prior = state?.messages ?? [];
    priors.push(prior);
    const held = hold;
    hold = undefined;
    if (held) {
      held.entered();
      await held.release;
    }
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
/** Mirror fields the store mints (random UUIDs, epoch ms, counters): never message text. */
const MINTED = new Set(["id", "thread_id", "target_message_id", "session_id", "created_at", "turn_index"]);
/** A mirror without its minted fields, so a digit needle cannot match an id or a timestamp by chance. */
const mirrorWords = (threadId: string): string =>
  mirror(threadId)
    .split("\n")
    .map((line) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        return line; // unparseable: searched whole
      }
      if (typeof parsed !== "object" || parsed === null) return line;
      return JSON.stringify(Object.fromEntries(Object.entries(parsed).filter(([k]) => !MINTED.has(k))));
    })
    .join("\n");
/** Every place a message's text can live: its row, its correction, the FTS index, the mirror files. */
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

/** One turn with NO thread_id, as the overlay sends a normal turn; resolves on its session_end. */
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

  // Two old threads on two fixed days, seeded before the daemon opens the store.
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
  db.query("UPDATE threads SET last_active_at = ?").run(DAY2 + 2 * HOUR);
  // A human correction of m1 (its text sits in mutations and in an `edit` mirror line) and an embedding row.
  gate.edit(ids.m1, "kiwi corrected alpha", { actor: "user", authored_by: "human" }, "kiwi reason alpha");
  expect(store.upsertMessageEmbedding(ids.m1, "test-model", 2, new Uint8Array(8))).toBe("written");
  // A machine fact that rests only on m1, and a human fact.
  ids.fact = store.insertFact({ fact: "Likes kiwi", canonical: "likes kiwi", provenance: ids.m1, scope: "cross-thread", expiry: null, confidence: 0.9, authored_by: "machine", topics: [] }, "test");
  ids.humanFact = store.insertFact({ fact: "Lives in Lviv", canonical: "lives in lviv", provenance: ids.m1, scope: "cross-thread", expiry: null, confidence: 1, authored_by: "human", topics: [] }, "test");
  store.close();

  const { startDaemon } = await import("./index.js");
  daemon = startDaemon(0, provider, new DumbTailProvider(), null, { env: { ...process.env, AGENTIC_MEMORY_IDLE_MS: "0" } });
  base = `http://127.0.0.1:${daemon.port}`;
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await daemon.stop(true);
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

test("no token → 401; bad ids and bad day bounds → 400; an unknown message → 404", async () => {
  expect((await forget({ target_type: "message", message_id: ids.m1 }, false)).status).toBe(401);
  for (const body of [
    { target_type: "message" },
    { target_type: "message", message_id: "not-a-uuid" },
    { target_type: "message", message_id: 42 },
    { target_type: "day", from: DAY1 },
    { target_type: "day", from: DAY2, to: DAY1 },
    { target_type: "day", from: DAY1, to: DAY1 },
    { target_type: "day", from: DAY1, to: DAY1 + 36 * HOUR + 1 },
    { target_type: "day", from: -1, to: DAY1 },
    { target_type: "day", from: "0", to: DAY1 },
    { target_type: "day", from: DAY1 + 0.5, to: DAY2 },
  ]) {
    const res = await forget(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "bad_body" });
  }
  const res = await forget({ target_type: "message", message_id: crypto.randomUUID() });
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: "target_not_found" });
  expect(contentOf(ids.m1)).toBe("kiwi alpha secret"); // nothing was erased by any of these
});

test("forget one message: its text is gone from the row, correction, FTS, embeddings and mirror; others and facts stay", async () => {
  expect(traces("kiwi alpha")).toBeGreaterThan(0);
  expect(traces("corrected alpha")).toBeGreaterThan(0);
  const res = await forget({ target_type: "message", message_id: ids.m1 });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ erased: 1 });

  expect(contentOf(ids.m1)).toBe(MARKER);
  expect(traces("kiwi alpha")).toBe(0);
  expect(traces("corrected alpha")).toBe(0);
  expect(traces("kiwi reason alpha")).toBe(0);
  expect(read("SELECT 1 FROM message_embeddings WHERE message_id = ?", ids.m1)).toEqual([]);
  expect(read("SELECT 1 FROM message_fts WHERE message_id = ?", ids.m1)).toEqual([]);
  expect(mirror(threads.t1)).toContain(`"target_message_id":"${ids.m1}"`); // the forget event line, no text
  // The feed shows the marker in place; the neighbours are untouched.
  const messages = await feed();
  expect(messages.find((m) => m.id === ids.m1)?.content).toBe(MARKER);
  expect(messages.find((m) => m.id === ids.m2)?.content).toBe("kiwi beta reply");
  expect(contentOf(ids.m3)).toBe("kiwi gamma next day");
  expect(contentOf(ids.m4)).toBe("kiwi delta other thread");
  // Facts are source-independent (ADR-0012 rider Ruling 2): a message forget leaves them.
  expect(read<{ id: string }>("SELECT id FROM distilled_facts ORDER BY fact").map((f) => f.id)).toEqual([ids.fact, ids.humanFact]);

  // Again: idempotent, nothing more erased.
  const again = await forget({ target_type: "message", message_id: ids.m1 });
  expect(again.status).toBe(200);
  expect(await again.json()).toEqual({ erased: 0 });
  expect(read("SELECT 1 FROM mutations WHERE target_message_id = ? AND kind = 'tombstone'", ids.m1)).toHaveLength(1);
});

test("forget a day: every message in [from, to) across both threads, nothing outside it", async () => {
  const res = await forget({ target_type: "day", from: DAY1, to: DAY2 });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ erased: 2 }); // m2 and m4; m1 was already forgotten
  expect(contentOf(ids.m2)).toBe(MARKER);
  expect(contentOf(ids.m4)).toBe(MARKER);
  expect(traces("kiwi beta")).toBe(0);
  expect(traces("kiwi delta")).toBe(0);
  expect(contentOf(ids.m3)).toBe("kiwi gamma next day"); // the next day stays
  expect(mirror(threads.t1)).toContain("kiwi gamma next day");
  const again = await forget({ target_type: "day", from: DAY1, to: DAY2 });
  expect(await again.json()).toEqual({ erased: 0 });
});

test("a message of the LIVE conversation can be forgotten while its socket is open; the next turn never sees it", async () => {
  const ws = await openSocket();
  try {
    await turn(ws, "my locker code is 4417");
    const target = (await feed()).find((m) => m.content === "my locker code is 4417");
    expect(target).toBeDefined();
    const res = await forget({ target_type: "message", message_id: target!.id });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ erased: 1 });
    expect(traces("4417")).toBe(0);
    // The forget line names the message by its minted id; an id that holds the needle is not a trace.
    const live = read<{ thread_id: string }>("SELECT thread_id FROM messages WHERE id = ?", target!.id)[0]!.thread_id;
    expect(mirror(live)).toContain(`"target_message_id":"${target!.id}"`);
    expect(traces(target!.id)).toBe(0);

    await turn(ws, "what is my locker code?");
    const prior = priors[priors.length - 1];
    expect(priorText(prior)).not.toContain("4417");
    expect(prior).toEqual(expect.arrayContaining([{ role: "user", content: MARKER }]));
  } finally {
    ws.close();
  }
});

test("a message forgotten while a turn is in flight is not written back by that turn's flush", async () => {
  const ws = await openSocket();
  try {
    await turn(ws, "the vault word is zebra5521");
    const target = (await feed()).find((m) => m.content === "the vault word is zebra5521");
    expect(target).toBeDefined();

    // The next turn has read the tail (with the text) and is still running when the forget lands.
    let entered!: () => void;
    const inside = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    hold = { entered, release: new Promise<void>((r) => (release = r)) };
    const running = turn(ws, "say it back");
    await inside;
    expect(priorText(priors[priors.length - 1])).toContain("zebra5521"); // the in-flight turn did see it
    const res = await forget({ target_type: "message", message_id: target!.id });
    expect(await res.json()).toEqual({ erased: 1 });
    release();
    await running;

    // The flush stored only the turn's own two messages: the erased text came back nowhere.
    expect(traces("zebra5521")).toBe(0);
    const latest = (await feed()).slice(0, 2).map((m) => m.content);
    expect(latest).toEqual(["ok.", "say it back"]);

    await turn(ws, "and now?");
    expect(priorText(priors[priors.length - 1])).not.toContain("zebra5521");
  } finally {
    ws.close();
  }
});

test("the fact target is unchanged: a non-string reason is ignored, not refused", async () => {
  const res = await forget({ target_type: "fact", fact_id: ids.humanFact, reason: 42 });
  expect(res.status).toBe(204);
  expect(read("SELECT 1 FROM distilled_facts WHERE id = ?", ids.humanFact)).toEqual([]);
});

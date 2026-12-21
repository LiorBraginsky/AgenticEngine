/**
 * Engine's actions are kept as short records, so the line under a reply survives a restart.
 *
 * Real daemon, real store, a provider-neutral scripted model and a fake connector port (the only
 * stubs). A turn with a remember, a mark and connector calls writes one record per action (the
 * connector calls folded with a count) holding none of the call's arguments, results or the
 * fact's text; after a restart the feed shows the recall, the named remember with its own fact id
 * (Undo) and the connector line. An older reply without records keeps the old derivation; a store
 * made before records opens and works; records past 90 days go at start; a message or day forget
 * takes its turn's records; a fact forget leaves the record, counted only.
 */
import { test, expect } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ConversationReply, type ConversationAction } from "@agentic/contracts";
import { openDb } from "@agentic/kernel";
import { seedTestToken } from "../../src/test-token.js";
import { MemoryActionPort, MemoryStore, RuleBasedScanner, WriteGate } from "../memory/index.js";
import type { ConnectorToolPort, ConnectorToolSet } from "../connectors/index.js";
import type { AgentProvider } from "./provider.js";
import type { ModelClient, ModelRequest } from "../models/index.js";

const ORIGIN = "tauri://localhost";
const THREAD = "3c1d2e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
const DAY = 24 * 60 * 60 * 1000;
// Needles with letters that are never hex, so no uuid can hold them by chance.
const ARG_NEEDLE = "ZQXWV-ARGUMENT";
const RESULT_NEEDLE = "PLMKJ-RESULT";

const SETS: ConnectorToolSet[] = [
  {
    connectorId: "trk",
    connectorName: "Tracker",
    tools: [
      { name: "search_issues", inputSchema: { type: "object" }, readOnly: true, modelVisible: true, policy: "auto" },
      { name: "get_page", inputSchema: { type: "object" }, readOnly: true, modelVisible: true, policy: "auto" },
      { name: "create_issue", inputSchema: { type: "object" }, readOnly: false, modelVisible: true, policy: "auto" },
    ],
  },
];

const connectorPort: ConnectorToolPort = {
  hasEnabledConnectors: () => true,
  listTools: async () => SETS,
  callTool: async (_id, name) => {
    if (name === "create_issue") throw new Error("refused by the server");
    return { content: [{ type: "text", text: `${RESULT_NEEDLE} https://example.org/${RESULT_NEEDLE}` }] };
  },
  readResource: async () => ({ contents: [] }),
};

const call = (name: string, input: object) => ({ type: "tool_call" as const, call: { id: `${name}-${Math.random()}`, name, input } });

/**
 * "remember: X." calls memory_remember; "look" adds two Tracker searches, a page read and a failed
 * change, all with the argument needle; "mark" ends the reply with the oolong fact's ordinal;
 * "forget the tea" calls memory_forget. Everything else is a plain answer.
 */
function scriptedModel(): ModelClient {
  return {
    ref: { provider: "not-a-vendor", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req: ModelRequest) {
      const users = req.messages.filter((m) => m.role === "user");
      const asked = users[users.length - 1]?.content ?? "";
      const last = req.messages[req.messages.length - 1]!;
      const ordinal = /^(\d+)\. likes oolong tea$/m.exec(req.system ?? "")?.[1];
      if (last.role !== "tool") {
        const calls = [];
        const fact = /remember: ([^.]+)\./.exec(asked)?.[1];
        if (fact !== undefined) calls.push(call("memory_remember", { fact }));
        if (asked.includes("forget the tea") && ordinal !== undefined) calls.push(call("memory_forget", { ordinal: Number(ordinal), expected_text: "likes oolong tea" }));
        if (asked.includes("look")) {
          calls.push(call("trk__search_issues", { query: ARG_NEEDLE }), call("trk__search_issues", { query: `${ARG_NEEDLE}-2` }));
          calls.push(call("trk__get_page", { url: `https://example.org/${ARG_NEEDLE}` }), call("trk__create_issue", { title: ARG_NEEDLE }));
        }
        if (calls.length > 0) {
          for (const c of calls) yield c;
          yield { type: "done", stopReason: "tool_use", usage };
          return;
        }
      }
      const mark = asked.includes("mark") && ordinal !== undefined ? ` ⟦${ordinal}⟧` : "";
      yield { type: "text", delta: `Done.${mark}` };
      yield { type: "done", stopReason: "end", usage };
    },
  };
}

function runTurn(port: number, token: string, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("timeout"));
    }, 5000);
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: "c", thread_id: THREAD })));
    ws.addEventListener("message", (e) => {
      if ((JSON.parse(e.data as string) as { type: string }).type === "session_end") {
        clearTimeout(timer);
        ws.close();
        resolve();
      }
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("ws error"));
    });
  });
}

interface Daemon {
  turn(text: string): Promise<void>;
  page(): Promise<ConversationReply>;
  /** Each Engine reply's actions, oldest first. */
  lines(): Promise<(ConversationAction[] | undefined)[]>;
  forget(body: object): Promise<number>;
  store: MemoryStore;
}

async function withDaemon<T>(
  dataDir: string,
  body: (d: Daemon) => Promise<T>,
  memoryNow?: () => number,
  memoryEvery?: (fn: () => void, ms: number) => () => void,
): Promise<T> {
  const store = new MemoryStore({ dataDir });
  const scanner = new RuleBasedScanner();
  const memoryActionPort = new MemoryActionPort(store, new WriteGate(store, scanner), scanner);
  const { createLlmAgentProvider } = await import("./llm-agent-provider.js");
  const provider: AgentProvider = createLlmAgentProvider({ id: "some-brain", model: scriptedModel(), memoryActionPort, connectorToolPort: connectorPort });
  const { startDaemon } = await import("../../src/index.js");
  const server = startDaemon(0, provider, undefined, undefined, { ...(memoryNow ? { memoryNow } : {}), ...(memoryEvery ? { memoryEvery } : {}) });
  const port = server.port!;
  const auth = { authorization: `Bearer ${token(dataDir)}` };
  const page = async (): Promise<ConversationReply> => {
    const res = await fetch(`http://127.0.0.1:${port}/memory/conversation?limit=100`, { headers: auth });
    expect(res.status).toBe(200);
    return ConversationReply.parse(await res.json());
  };
  try {
    return await body({
      turn: (text) => runTurn(port, token(dataDir), text),
      page,
      lines: async () => (await page()).messages.filter((m) => m.role === "assistant").reverse().map((m) => m.actions),
      forget: async (b) =>
        (await fetch(`http://127.0.0.1:${port}/memory/forget`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(b) })).status,
      store,
    });
  } finally {
    await server.stop(true);
    store.close();
  }
}

/** Per data folder, the token seeded into it before any daemon there starts (held in memory, never read back). */
const tokens = new Map<string, string>();
const token = (dataDir: string): string => tokens.get(dataDir)!;

function useDataDir(prefix: string): { dataDir: string; restore: () => void } {
  const dataDir = mkdtempSync(join(tmpdir(), prefix));
  tokens.set(dataDir, seedTestToken(dataDir));
  const prev = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER };
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = "none";
  return {
    dataDir,
    restore: () => {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      rmSync(dataDir, { recursive: true, force: true });
      tokens.delete(dataDir);
    },
  };
}

const factId = (store: MemoryStore, text: string): string =>
  (store.rawDb().query("SELECT id FROM distilled_facts WHERE fact = ?").get(text) as { id: string }).id;
const records = (store: MemoryStore): Record<string, unknown>[] =>
  store.rawDb().query("SELECT * FROM action_records ORDER BY rowid").all() as Record<string, unknown>[];

const CONNECTOR_LINE: ConversationAction[] = [
  { kind: "connector", place: "Tracker", summary: "Used a read-only tool", count: 3 },
  { kind: "connector", place: "Tracker", summary: "Used a tool", failed: true },
];

test("a turn's remember, mark and connector calls are kept as records and the line survives a restart", async () => {
  const { dataDir, restore } = useDataDir("action-records-");
  try {
    let tea = "";
    let cello = "";
    await withDaemon(dataDir, async (d) => {
      await d.turn("please remember: likes oolong tea.");
      await d.turn("remember: plays the cello. and look it up, mark");
      tea = factId(d.store, "likes oolong tea");
      cello = factId(d.store, "plays the cello");
      const rows = records(d.store);
      expect(rows.map((r) => [r.kind, r.place, r.summary, r.outcome, r.link, r.count])).toEqual([
        ["remembered", "Memory", "Remembered a fact", "done", tea, 1],
        ["recalled", "Memory", "Recalled a fact", "done", tea, 1],
        ["remembered", "Memory", "Remembered a fact", "done", cello, 1],
        ["connector", "Tracker", "Used a read-only tool", "done", null, 3],
        ["connector", "Tracker", "Used a tool", "failed", null, 1],
      ]);
      // Nothing of the calls' arguments or results, nor any fact's text, is in any column.
      const all = JSON.stringify(rows);
      for (const needle of [ARG_NEEDLE, RESULT_NEEDLE, "example.org", "plays the cello", "oolong"]) expect(all).not.toContain(needle);
    });
    await withDaemon(dataDir, async (d) => {
      const [first, second] = await d.lines();
      expect(first).toEqual([{ kind: "remembered", text: "likes oolong tea", fact_id: tea }]);
      expect(second).toEqual([
        { kind: "recalled", text: "likes oolong tea", fact_id: tea },
        { kind: "remembered", text: "plays the cello", fact_id: cello },
        ...CONNECTOR_LINE,
      ]);
      // Undo of the named remember (the fact-forget route) leaves the line counted only.
      expect(await d.forget({ target_type: "fact", fact_id: cello })).toBe(204);
      expect((await d.lines())[1]).toEqual([{ kind: "recalled", text: "likes oolong tea", fact_id: tea }, { kind: "remembered" }, ...CONNECTOR_LINE]);
    });
  } finally {
    restore();
  }
});

test("a fact forget leaves the records: the recall and the remember of the gone fact are counted only", async () => {
  const { dataDir, restore } = useDataDir("action-records-fact-");
  try {
    await withDaemon(dataDir, async (d) => {
      await d.turn("please remember: likes oolong tea.");
      await d.turn("anything? mark");
      const tea = factId(d.store, "likes oolong tea");
      await d.turn("please forget the tea");
      expect(records(d.store).map((r) => r.kind)).toEqual(["remembered", "recalled", "forgot"]);
      expect(await d.lines()).toEqual([[{ kind: "remembered" }], [{ kind: "recalled" }], [{ kind: "forgot" }]]);
      expect(JSON.stringify(await d.lines())).not.toContain("oolong");
      expect(records(d.store).filter((r) => r.link === tea).length).toBe(2);
    });
  } finally {
    restore();
  }
});

test("forgetting either message of a turn deletes that turn's records; a day forget deletes them all", async () => {
  const { dataDir, restore } = useDataDir("action-records-forget-");
  try {
    await withDaemon(dataDir, async (d) => {
      await d.turn("please remember: likes oolong tea.");
      await d.turn("remember: plays the cello. look");
      await d.turn("remember: reads poems. look");
      const replies = (await d.page()).messages.filter((m) => m.role === "assistant").reverse();
      const users = (await d.page()).messages.filter((m) => m.role === "user").reverse();
      const of = (id: string): number => records(d.store).filter((r) => r.message_id === id).length;
      expect([of(replies[0]!.id), of(replies[1]!.id), of(replies[2]!.id)]).toEqual([1, 3, 3]);
      // The user message of turn 2: its reply's records go; the other turns keep theirs.
      expect(await d.forget({ target_type: "message", message_id: users[1]!.id })).toBe(200);
      expect([of(replies[0]!.id), of(replies[1]!.id), of(replies[2]!.id)]).toEqual([1, 0, 3]);
      // The reply of turn 3 itself.
      expect(await d.forget({ target_type: "message", message_id: replies[2]!.id })).toBe(200);
      expect(of(replies[2]!.id)).toBe(0);
      expect(of(replies[0]!.id)).toBe(1);
      // A day forget over every message: nothing is left.
      const now = Date.now();
      expect(await d.forget({ target_type: "day", from: now - DAY, to: now + 1000 })).toBe(200);
      expect(records(d.store)).toEqual([]);
    });
  } finally {
    restore();
  }
});

test("at start, records older than 90 days are deleted and younger ones kept", async () => {
  const { dataDir, restore } = useDataDir("action-records-retention-");
  try {
    const t = Date.UTC(2026, 11, 1);
    const seed = new MemoryStore({ dataDir });
    const ins = seed.rawDb().query("INSERT INTO action_records (id, message_id, created_at, kind, place, summary, outcome, link, count) VALUES (?, 'm', ?, 'tool', 'Engine', 'Used a tool', 'done', NULL, 1)");
    ins.run("kept-89", t - 89 * DAY);
    ins.run("gone-91", t - 91 * DAY);
    seed.close();
    await withDaemon(dataDir, async (d) => {
      expect(records(d.store).map((r) => r.id)).toEqual(["kept-89"]);
    }, () => t);
  } finally {
    restore();
  }
});

test("while the daemon runs, the daily prune deletes a record that turned 91 days old and keeps an 89-day one; stop cancels it", async () => {
  const { dataDir, restore } = useDataDir("action-records-daily-");
  try {
    const t = Date.UTC(2026, 11, 1);
    let now = t;
    const timer: { fn?: () => void; ms?: number; cancelled: boolean } = { cancelled: false };
    const every = (fn: () => void, ms: number): (() => void) => {
      timer.fn = fn;
      timer.ms = ms;
      return () => {
        timer.cancelled = true;
      };
    };
    const seed = new MemoryStore({ dataDir });
    const ins = seed.rawDb().query("INSERT INTO action_records (id, message_id, created_at, kind, place, summary, outcome, link, count) VALUES (?, 'm', ?, 'tool', 'Engine', 'Used a tool', 'done', NULL, 1)");
    ins.run("turns-91", t - 90 * DAY);
    ins.run("kept-89", t - 88 * DAY);
    seed.close();
    await withDaemon(dataDir, async (d) => {
      expect(records(d.store).map((r) => r.id)).toEqual(["turns-91", "kept-89"]);
      expect(timer.ms).toBe(DAY);
      now = t + DAY;
      timer.fn!();
      expect(records(d.store).map((r) => r.id)).toEqual(["kept-89"]);
      expect(timer.cancelled).toBe(false);
    }, () => now, every);
    expect(timer.cancelled).toBe(true);
  } finally {
    restore();
  }
});

test("a store made before action records opens: old replies keep the old derivation, new turns get records and input", async () => {
  const { dataDir, restore } = useDataDir("action-records-old-store-");
  try {
    const t = Date.now() - 60_000;
    const fact = crypto.randomUUID();
    const user = crypto.randomUUID();
    const reply = crypto.randomUUID();
    const old = openDb(join(dataDir, "memory.sqlite"));
    old.exec(`
      CREATE TABLE threads (thread_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, last_active_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active', title TEXT);
      CREATE TABLE messages (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(thread_id), turn_index INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL, session_id TEXT NOT NULL);
      CREATE TABLE distilled_facts (id TEXT PRIMARY KEY, fact TEXT NOT NULL, provenance TEXT, scope TEXT, expiry INTEGER, confidence REAL, authored_by TEXT, derived_at INTEGER, distiller_version TEXT);
      CREATE TABLE memory_action_events (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, action TEXT NOT NULL, outcome TEXT NOT NULL, fact_text TEXT NOT NULL, actor TEXT NOT NULL, created_at INTEGER NOT NULL);
    `);
    old.query("INSERT INTO threads VALUES (?, ?, ?, 'active', NULL)").run(THREAD, t, t);
    old.query("INSERT INTO distilled_facts VALUES (?, 'likes green tea', ?, 'cross-thread', NULL, 1, 'machine', ?, 'v')").run(fact, `thread:${THREAD}`, t);
    old.query("INSERT INTO memory_action_events VALUES (?, ?, 'remember', 'applied', 'likes green tea', 'agent', ?)").run(crypto.randomUUID(), THREAD, t - 1);
    old.query("INSERT INTO messages VALUES (?, ?, 0, 'user', 'remember: likes green tea.', ?, 's1')").run(user, THREAD, t);
    old.query("INSERT INTO messages VALUES (?, ?, 1, 'assistant', 'Noted.', ?, 's1')").run(reply, THREAD, t);
    old.close();
    await withDaemon(dataDir, async (d) => {
      const before = (await d.page()).messages;
      expect(before.map((m) => [m.content, m.actions, m.input])).toEqual([["Noted.", [{ kind: "remembered" }], undefined], ["remember: likes green tea.", undefined, undefined]]);
      await d.turn("look");
      const after = (await d.page()).messages;
      expect(after.length).toBe(4);
      expect(after[0]!.actions).toEqual(CONNECTOR_LINE);
      expect(after[1]!.input).toBe("text");
      expect(after[3]!.input).toBeUndefined();
      expect(after[2]!.actions).toEqual([{ kind: "remembered" }]);
    });
  } finally {
    restore();
  }
});

import { test, expect, afterAll, beforeAll } from "bun:test";
import { MemoryStore } from "./store.js";
import { WriteGate, REDACTION_MARKER } from "./write-gate.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { ConsolidationHook } from "./consolidation-hook.js";
import { ThreadLifecycle } from "./thread-lifecycle.js";
import { registerDistiller } from "./distiller-registration.js";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { TokenStore } from "@agentic/kernel";
import type { MemoryProvider, DistillDelta } from "./memory-provider.js";

let dataDir: string;
let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let PORT: number;
let token: string;
const ORIGIN = "tauri://localhost";

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "mf01-int-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0);
  PORT = server.port!;
  token = new TokenStore(dataDir).token();
});
afterAll(() => server.stop(true));

function openDb() {
  return new Database(join(dataDir, "memory.sqlite"));
}

function runTurn(text: string, threadId?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    ws.addEventListener("open", () =>
      ws.send(JSON.stringify({
        type: "session_start", trigger: "user", text, client_session_id: "c",
        ...(threadId ? { thread_id: threadId } : {}),
      })),
    );
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data as string);
      if (m.type === "tool_call" && m.payload.tool === "show_color_picker") {
        const pick = m.payload.args.picker.palette[0];
        ws.send(JSON.stringify({
          type: "tool_result", session_id: m.session_id, call_id: m.call_id,
          payload: { tool: "show_color_picker", result: { picked: pick } },
        }));
      }
      if (m.type === "session_end") { ws.close(); resolve(); }
    });
    ws.addEventListener("error", () => reject(new Error("ws error")));
    setTimeout(() => reject(new Error("timeout")), 3000);
  });
}

test("turn 1 persists a thread + its messages on disk (real daemon → real SQLite, mock provider)", async () => {
  await runTurn("deploy is yeet.sh");
  const db = openDb();
  const threads = db.query("SELECT thread_id FROM threads").all() as { thread_id: string }[];
  expect(threads.length).toBe(1);
  const msgs = db
    .query("SELECT content FROM messages WHERE thread_id = ? ORDER BY turn_index")
    .all(threads[0]!.thread_id) as { content: string }[];
  expect(msgs.map((m) => m.content)).toContain("deploy is yeet.sh");
  db.close();
});

test("turn 2 with the minted thread_id hydrates turn-1's messages (within-thread multi-turn, default mock path)", async () => {
  const db = openDb();
  const threadId = (db.query("SELECT thread_id FROM threads LIMIT 1").get() as { thread_id: string }).thread_id;
  const tailBefore = db
    .query("SELECT content FROM messages WHERE thread_id = ? ORDER BY turn_index")
    .all(threadId) as { content: string }[];
  expect(tailBefore.map((m) => m.content)).toContain("deploy is yeet.sh");
  db.close();

  await runTurn("what's the deploy?", threadId);

  const db2 = openDb();
  const all = db2
    .query("SELECT content FROM messages WHERE thread_id = ? ORDER BY turn_index")
    .all(threadId) as { content: string }[];
  db2.close();
  const contents = all.map((m) => m.content);
  expect(contents).toEqual(["deploy is yeet.sh", "what's the deploy?"]);
});

test("forget hard-scrubs content on disk; message + tombstone rows remain; tail redacts", () => {
  const store = new MemoryStore({ dataDir });
  const gate = new WriteGate(store, new RuleBasedScanner());
  const db = store.rawDb();
  const row = db.query("SELECT id, thread_id FROM messages WHERE content = 'deploy is yeet.sh' LIMIT 1").get() as { id: string; thread_id: string };
  gate.forget(row.id, { actor: "user", authored_by: "human" }, "test");
  const after = db.query("SELECT content FROM messages WHERE id = ?").get(row.id) as { content: string };
  expect(after.content).toBe(REDACTION_MARKER);
  expect(after.content).not.toContain("yeet.sh");
  const tomb = db.query("SELECT kind FROM mutations WHERE target_message_id = ? AND kind='tombstone'").get(row.id);
  expect(tomb).not.toBeNull();
  const stillThere = db.query("SELECT 1 FROM messages WHERE id = ?").get(row.id);
  expect(stillThere).not.toBeNull();
  expect(store.readThreadTail(row.thread_id, 50).some((m) => m.content === REDACTION_MARKER)).toBe(true);
  const mirrorContent = readFileSync(join(dataDir, "threads", `${row.thread_id}.jsonl`), "utf8");
  expect(mirrorContent).not.toContain("yeet.sh");
  expect(mirrorContent).toContain(REDACTION_MARKER);
  store.close();
});

test("edit appends a correction; original message row is unchanged in place", () => {
  const store = new MemoryStore({ dataDir });
  const gate = new WriteGate(store, new RuleBasedScanner());
  const db = store.rawDb();
  const row = db.query(
    "SELECT id FROM messages WHERE role='user' AND content != ? LIMIT 1",
  ).get(REDACTION_MARKER) as { id: string };
  const before = (db.query("SELECT content FROM messages WHERE id = ?").get(row.id) as { content: string }).content;
  gate.edit(row.id, "edited reply", { actor: "user", authored_by: "human" }, "test");
  const afterOriginal = (db.query("SELECT content FROM messages WHERE id = ?").get(row.id) as { content: string }).content;
  expect(afterOriginal).toBe(before);
  const corr = db.query("SELECT kind, replacement_content FROM mutations WHERE target_message_id=? AND kind='correction'").get(row.id) as { kind: string; replacement_content: string };
  expect(corr.kind).toBe("correction");
  expect(corr.replacement_content).toBe("edited reply");
  const msgRow = db.query("SELECT thread_id FROM messages WHERE id = ?").get(row.id) as { thread_id: string };
  const tail = store.readThreadTail(msgRow.thread_id, 50);
  expect(tail.some((m) => m.content === "edited reply")).toBe(true);
  store.close();
});

test("dismiss invokes the registered consolidation-hook and flips status to dismissed", async () => {
  const store = new MemoryStore({ dataDir });
  const hook = new ConsolidationHook(store);
  const calls: Array<{ ids: string[]; trigger: string }> = [];
  hook.register((threadIds, triggerThreadId) => { calls.push({ ids: threadIds, trigger: triggerThreadId }); });
  const tid = (store.rawDb().query("SELECT thread_id FROM threads LIMIT 1").get() as { thread_id: string }).thread_id;
  await hook.dismiss([tid]);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.ids).toEqual([tid]);
  expect((store.rawDb().query("SELECT status FROM threads WHERE thread_id=?").get(tid) as { status: string }).status).toBe("dismissed");
  store.close();
});

test("FIX-A regression: new-thread retrieve sees fact committed by in-flight delayed distill (whenIdle blocks)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mf01-fia-"));
  const store = new MemoryStore({ dataDir: dir });
  const gate = new WriteGate(store, new RuleBasedScanner());
  const hook = new ConsolidationHook(store);

  const DELAY_MS = 80;
  const delayedDistillProvider: MemoryProvider = {
    id: "delayed-distill-stub",
    distill: async (s, threadId): Promise<DistillDelta> => {
      await new Promise((r) => setTimeout(r, DELAY_MS));
      return {
        threadId,
        ops: [{ op: "new", fact: "city is Tel Aviv", canonical: "city tel aviv", topics: ["#about-user"] }],
        candidateIds: [],
        distilledThroughMarker: s.readThreadMarker(threadId),
        distilledThroughTurn: s.maxTurnIndex(threadId),
      };
    },
    retrieve: async (s) => {
      const facts = s.readDistilledFacts(50);
      return {
        messages: facts.map((f) => ({ role: "user" as const, content: `[remembered] ${f.fact}` })),
        injectedFactIds: [],
      };
    },
  };

  const { whenIdle } = registerDistiller(hook, store, delayedDistillProvider, new RuleBasedScanner());
  const lifecycle = new ThreadLifecycle(store, gate, delayedDistillProvider, whenIdle);

  const threadA = store.createThread();
  store.appendMessages(threadA, [{ role: "user", content: "Моє місто — Тель-Авів" }], "sA");

  const dismissPromise = hook.dismiss([threadA]);

  const begin = await lifecycle.beginTurn({
    type: "session_start",
    trigger: "user",
    text: "Яке моє місто?",
    thread_id: crypto.randomUUID(),
  });

  await dismissPromise;

  const recalledCity = begin.priorMessages.some(
    (m) => m.content.includes("Тель-Авів") || m.content.includes("Tel Aviv") || m.content.includes("місто"),
  );
  expect(recalledCity).toBe(true);

  store.close();
});

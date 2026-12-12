/**
 * Integration tests for T2.3a provenance line stamping.
 *
 * Uses the REAL daemon (startDaemon on an ephemeral port) with a real MemoryStore.
 * The mock provider never emits show_text, so this test injects
 * createBrainProvider with a FAKE in-process client — the same pattern
 * used in brain-provider.test.ts (no network call, no real API key).
 * This is NOT env-gated.
 *
 * The daemon's startDaemon accepts an optional provider parameter (added for
 * testability in T2.3a's index.ts modification).
 *
 * Setup: distilled facts are seeded directly into the store BEFORE the daemon
 * starts so retrieve() deterministically returns ≥1 prior message on new-thread
 * sessions — no dependency on distillation timing.
 *
 * The provenance stamp is identified by the stable marker "used remembered context"
 * (the phrase common to the line regardless of where it points). The history.html
 * port-URL was dropped in the provenance-affordance retarget — the line now teaches
 * the tray path (menu bar → "Open Memory…"), so these tests key on the marker, not
 * the (now-gone) URL.
 *
 * The rule (live test 2026-12-12): the line goes on a reply that says something from a remembered
 * fact that THIS conversation did not say. A fact being injected is not enough.
 *
 * Scenarios (the seeded fact is injected in A to D):
 *   0. the reply says nothing from the fact → NOT stamped
 *   A. new thread, the reply draws on the fact → stamped
 *   B. the user said the fact in this thread → NOT stamped
 *   C. one socket, two turns: turn 1 stamped; turn 2 repeats what turn 1 said → NOT stamped
 *   D. the overlay's flow (client-minted thread id, two sockets): same as C
 *   E. no facts at all → NOT stamped
 */

import { test, expect, beforeAll, afterAll } from "bun:test";
import { fakeAnthropicFetch } from "../models/testing/fake-anthropic-fetch.js";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { MemoryStore } from "./store.js";
import type { AgentProvider } from "../providers/provider.js";
import { TokenStore } from "./token-store.js";
import { REMEMBERED_LABEL } from "../providers/system-prompt.js";

const ORIGIN = "tauri://localhost";

let dataDir: string;
let server: ReturnType<typeof import("../index.js").startDaemon>;
let PORT: number;
let token: string;

/** A fake Anthropic client returning a fixed text reply synchronously. */
interface FakeClient {
  messages: { create: () => Promise<{ content: [{ type: "text"; text: string }] }> };
}
function makeFakeClient(replyText: () => string): FakeClient {
  return {
    messages: {
      create: async () => ({ content: [{ type: "text" as const, text: replyText() }] }),
    },
  };
}

/** A reply that draws on the seeded fact, and one that does not (a fact is injected either way). */
const SEEDED_FACT = "Paris is the capital of France.";
const USES_FACT = "The capital of France is Paris.";
const IGNORES_FACT = "All good here, thanks.";
let mainReply = USES_FACT;

/** Thread seeded BEFORE the daemon: the user said the fact in it. */
let sourceThreadId: string;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "mf05-t23a-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  // hybrid-retrieval chunk-03 (reviewer MINOR fix): pin lexical-only so this daemon boot
  // never constructs a real LocalWasmEmbeddingProvider (ENOENT noise; CI never has the model).
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";

  // A thread whose own tail already holds the fact's words (scenario B).
  const seedStore = new MemoryStore({ dataDir });
  sourceThreadId = seedStore.createThread("source thread");
  seedStore.appendMessages(
    sourceThreadId,
    [{ role: "user", content: SEEDED_FACT }],
    "seed-session",
  );
  seedStore.close();

  // Build a fake Anthropic provider (no network, no real key).
  const { createBrainProvider } = await import("../providers/brain-provider.js");
  const fakeProvider: AgentProvider = createBrainProvider({
    apiKey: "sk-ant-fake",
    fetch: fakeAnthropicFetch(makeFakeClient(() => mainReply)), maxRetries: 0,
  });

  const { startDaemon } = await import("../index.js");
  // Inject the fake Anthropic provider so the daemon emits show_text envelopes.
  // Memory is pinned: every turn gets exactly the seeded fact and nothing is distilled between
  // tests, so what is injected does not depend on test order or distill timing.
  const pinnedMemory: import("./memory-provider.js").MemoryProvider = {
    id: "pinned-for-provenance",
    retrieve: async () => ({ messages: [{ role: "user", content: `${REMEMBERED_LABEL}${SEEDED_FACT}` }], injectedFactIds: ["seeded-fact"] }),
    distill: async (_store, threadId) => ({ threadId, ops: [], candidateIds: [], distilledThroughMarker: 0, distilledThroughTurn: -1 }),
  };
  server = startDaemon(0, fakeProvider, pinnedMemory);
  PORT = server.port!;
  // chunk-02 step-3: read the per-install token minted by the daemon at boot.
  token = new TokenStore(dataDir).token();
});

afterAll(() => server.stop(true));

/** Drive one full Anthropic turn and collect all outbound envelopes. */
function runTurn(
  text: string,
  threadId?: string,
): Promise<Array<{ type: string; [key: string]: unknown }>> {
  return new Promise((resolve, reject) => {
    const envelopes: Array<{ type: string; [key: string]: unknown }> = [];
    // chunk-02 step-3: present token as Sec-WebSocket-Protocol subprotocol (layer-1 gate).
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    ws.addEventListener("open", () =>
      ws.send(
        JSON.stringify({
          type: "session_start",
          trigger: "user",
          text,
          client_session_id: "c",
          ...(threadId ? { thread_id: threadId } : {}),
        }),
      ),
    );
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data as string) as { type: string; [key: string]: unknown };
      envelopes.push(m);
      if (m.type === "session_end") {
        ws.close();
        resolve(envelopes);
      }
    });
    ws.addEventListener("error", () => reject(new Error("ws error")));
    setTimeout(() => reject(new Error("timeout")), 5000);
  });
}

/** Extract the show_text content from a collection of envelopes, or undefined. */
function findShowTextContent(
  envelopes: Array<{ type: string; [key: string]: unknown }>,
): string | undefined {
  const env = envelopes.find(
    (e) =>
      e.type === "tool_call" &&
      (e as { type: string; payload?: { tool?: string } }).payload?.tool === "show_text",
  ) as
    | { type: string; payload: { tool: string; args: { text: { content: string } } } }
    | undefined;
  return env?.payload.args.text.content;
}

// ─── 0 / A. NEW-thread session (no thread_id), the seeded fact is injected ───

test("a reply that says nothing from memory is NOT stamped, although a fact was injected (live test 2026-12-12)", async () => {
  mainReply = IGNORES_FACT;
  try {
    const content = findShowTextContent(await runTurn("How are you?"));
    expect(content).toBe(IGNORES_FACT);
  } finally {
    mainReply = USES_FACT;
  }
});

test("T2.3a-A: new-thread session, the reply draws on the seeded fact → show_text is stamped (provenance marker present)", async () => {
  // No thread_id → new thread → retrieve() injects the seeded fact.
  const envelopes = await runTurn("What do you know?");
  const content = findShowTextContent(envelopes);
  expect(content).toBeDefined();
  expect(content).toContain("used remembered context");
});

// ─── B. SAME-thread turn: the fact is injected AND in the thread's own tail ───

test("T2.3a-B: same-thread turn — the fact is injected, but the user said it in THIS conversation → NOT stamped", async () => {
  // sourceThreadId's own tail holds the user's "Paris is the capital of France.": repeating what
  // was said in this conversation is not remembering.
  const envelopes = await runTurn("Tell me more.", sourceThreadId);
  const content = findShowTextContent(envelopes);
  expect(content).toBe(USES_FACT);
});

// ─── C. PERSISTENT SOCKET — two sequential turns on ONE socket ─────────────
//
// What a turn was given from memory is local to one message, so it cannot leak across turns.
//
// "drive one Anthropic turn on an already-open socket"
// The Anthropic fake provider emits: session_ack → tool_call{show_text} → session_end
// (no tool_result needed — show_text is display-only).
function turnOnSocket(
  ws: WebSocket,
  text: string,
  threadId?: string,
): Promise<Array<{ type: string; [key: string]: unknown }>> {
  return new Promise((resolve, reject) => {
    const cid = crypto.randomUUID();
    const envelopes: Array<{ type: string; [key: string]: unknown }> = [];
    let mySid: string | undefined;
    const onMsg = (e: MessageEvent) => {
      const m = JSON.parse(e.data as string) as { type: string; [key: string]: unknown };
      envelopes.push(m);
      if (m.type === "session_ack" && m.client_session_id === cid) {
        mySid = m.session_id as string;
        return;
      }
      if (m.type === "session_end" && m.session_id === mySid) {
        ws.removeEventListener("message", onMsg);
        resolve(envelopes);
      }
    };
    ws.addEventListener("message", onMsg);
    ws.send(
      JSON.stringify({
        type: "session_start",
        trigger: "user",
        text,
        client_session_id: cid,
        ...(threadId ? { thread_id: threadId } : {}),
      }),
    );
    setTimeout(() => reject(new Error("turn timeout")), 5000);
  });
}

/** Read the most recently created thread_id from the DB (used to discover the id minted on turn 1). */
function newestThreadId(): string {
  const db = new Database(join(dataDir, "memory.sqlite"));
  const row = db
    .query("SELECT thread_id FROM threads ORDER BY created_at DESC LIMIT 1")
    .get() as { thread_id: string } | null;
  db.close();
  if (!row) throw new Error("no threads in DB");
  return row.thread_id;
}

test("T2.3a-C: persistent socket — turn 1 (new-thread) stamped; turn 2 repeats what turn 1 already said → not stamped again", async () => {
  // Open ONE socket and keep it open for both turns.
  const ws = await new Promise<WebSocket>((resolve, reject) => {
    // chunk-02 step-3: present token as Sec-WebSocket-Protocol subprotocol (layer-1 gate).
    const sock = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    sock.addEventListener("open", () => resolve(sock));
    sock.addEventListener("error", () => reject(new Error("ws error")));
    setTimeout(() => reject(new Error("open timeout")), 3000);
  });

  try {
    // Turn 1: no thread_id → new thread minted → retrieve() injects seeded fact → stamped.
    const turn1Envelopes = await turnOnSocket(ws, "What do you know?");
    const turn1Content = findShowTextContent(turn1Envelopes);
    expect(turn1Content).toBeDefined();
    expect(turn1Content).toContain("used remembered context");

    // Discover the thread minted during turn 1 so we can pass it on turn 2.
    const mintedThreadId = newestThreadId();

    // Turn 2: same socket, passing the minted thread_id → known-thread branch (v2-08 fix A).
    // The seeded fact is injected again, but turn 1's reply already said it in this conversation:
    // the line shows once, when the memory first comes up, not on every reply after it.
    const turn2Envelopes = await turnOnSocket(ws, "Tell me more.", mintedThreadId);
    const turn2Content = findShowTextContent(turn2Envelopes);
    expect(turn2Content).toBe(USES_FACT);
  } finally {
    ws.close();
  }
});

// ─── D. CM-01 ADOPTED-ID FLOW (real overlay flow) ─────────────────────────
//
// The real overlay ALWAYS sends a client-minted UUID thread_id on the first turn; the daemon
// adopts it and still retrieves the cross-thread facts for it.

test("T2.3a-D: CM-01 adopted-id flow — turn 1 (client-minted UUID) stamped; turn 2 (same known thread_id) repeats it → not stamped again", async () => {
  // Client-minted UUID — unknown to the daemon at this point.
  const clientMintedThreadId = crypto.randomUUID();

  // Turn 1: send the client-minted UUID → CM-01 adoption → retrieve() path.
  const turn1Envelopes = await runTurn("What do you know?", clientMintedThreadId);
  const turn1Content = findShowTextContent(turn1Envelopes);
  expect(turn1Content).toBeDefined();
  expect(turn1Content).toContain("used remembered context");

  // Turn 2: send the SAME UUID — the thread now exists in the store.
  // The fact is injected again (v2-08), but this conversation already holds it (turn 1's reply).
  const turn2Envelopes = await runTurn("Tell me more.", clientMintedThreadId);
  const turn2Content = findShowTextContent(turn2Envelopes);
  expect(turn2Content).toBe(USES_FACT);
});

// ─── E. KNOWN-THREAD TURN WITH EMPTY MEMORY → NOT stamped ─────────────────
//
// Tail-only hydration (no cross-thread facts in the store) is never stamped. Needs its own
// daemon on a fresh dataDir with NO distilled facts.

/** Drive one full Anthropic turn on a specific port/token, optionally with a thread_id. */
function runTurnOn(
  port: number,
  tok: string,
  text: string,
  threadId?: string,
): Promise<Array<{ type: string; [key: string]: unknown }>> {
  return new Promise((resolve, reject) => {
    const envelopes: Array<{ type: string; [key: string]: unknown }> = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: ORIGIN }, protocols: [tok] });
    ws.addEventListener("open", () =>
      ws.send(
        JSON.stringify({
          type: "session_start",
          trigger: "user",
          text,
          client_session_id: "c",
          ...(threadId ? { thread_id: threadId } : {}),
        }),
      ),
    );
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data as string) as { type: string; [key: string]: unknown };
      envelopes.push(m);
      if (m.type === "session_end") {
        ws.close();
        resolve(envelopes);
      }
    });
    ws.addEventListener("error", () => reject(new Error("ws error")));
    setTimeout(() => reject(new Error("timeout")), 5000);
  });
}

test("T2.3a-E: known-thread turn with EMPTY memory → NOT stamped (tail-only hydration is not [remembered] memory)", async () => {
  // Boot an isolated daemon on a fresh dataDir — NO distilled facts seeded.
  // A no-op memoryProvider is injected so:
  //   (a) retrieve() always returns [] — the invariant under test (no facts → not stamped);
  //   (b) distill() produces no ops — prevents the DumbTail distillation cycle from
  //       writing the turn-1 message as a fact between turn 1 and turn 2, which would
  //       cause a timing-dependent false-positive in the full bun test suite (the
  //       server-side ws close() handler runs the distillation asynchronously; under
  //       load the distillation can complete before turn-2's runTurnOn reaches the server,
  //       making retrieve() return the newly-inserted fact → stamped → assertion failure).
  // The store itself is still real bun:sqlite (real I/O). Only the memory-provider seam
  // is replaced — this is the explicit testability seam startDaemon exposes (3rd param).
  const noopMemoryProvider: import("./memory-provider.js").MemoryProvider = {
    id: "noop-for-E",
    retrieve: async () => ({ messages: [], injectedFactIds: [] }),
    distill: async (_store, threadId) => ({
      threadId,
      ops: [],
      candidateIds: [],
      distilledThroughMarker: 0,
      distilledThroughTurn: -1,
    }),
  };

  const dir2 = mkdtempSync(join(tmpdir(), "mf05-t23a-e-"));
  const prevDataDir = process.env.AGENTIC_DATA_DIR;
  process.env.AGENTIC_DATA_DIR = dir2;
  // hybrid-retrieval chunk-03 (reviewer MINOR fix): pin lexical-only so this daemon boot
  // never constructs a real LocalWasmEmbeddingProvider (ENOENT noise; CI never has the model).
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";
  const { createBrainProvider } = await import("../providers/brain-provider.js");
  const fake = createBrainProvider({ apiKey: "sk-ant-fake", fetch: fakeAnthropicFetch(makeFakeClient(() => "Reply E.")), maxRetries: 0 });
  const { startDaemon } = await import("../index.js");
  const srv = startDaemon(0, fake, noopMemoryProvider);
  const p = srv.port!;
  const tok2 = new TokenStore(dir2).token();
  try {
    // Turn 1 (new thread, no facts → retrieve returns [] → not stamped; makes tid KNOWN).
    const turn1Envs = await runTurnOn(p, tok2, "first");
    const turn1Content = findShowTextContent(turn1Envs);
    expect(turn1Content).toBeDefined();
    expect(turn1Content).not.toContain("used remembered context");

    // Discover the thread minted on turn 1.
    const db2 = new Database(join(dir2, "memory.sqlite"));
    const row2 = db2.query("SELECT thread_id FROM threads ORDER BY created_at DESC LIMIT 1").get() as { thread_id: string } | null;
    db2.close();
    if (!row2) throw new Error("no thread in dir2 DB");
    const knownTid = row2.thread_id;

    // Turn 2 (known thread, still no facts → tail-only → NOT stamped).
    // retrieve() returns [] because noopMemoryProvider never produces facts,
    // so nothing is stamped regardless of distillation timing.
    const turn2Envs = await runTurnOn(p, tok2, "second", knownTid);
    const turn2Content = findShowTextContent(turn2Envs);
    expect(turn2Content).toBeDefined();
    expect(turn2Content).not.toContain("used remembered context");
  } finally {
    srv.stop(true);
    process.env.AGENTIC_DATA_DIR = prevDataDir;
  }
});

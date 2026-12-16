/**
 * Gate 2 (producer → consumer), spec rituals-and-commitments: the REAL daemon, store, scheduler,
 * brain loop, tools, prep worker and HTTP routes. Only the model is scripted and the clock injected.
 * Path: create ritual (HTTP) → time passes (scheduler) → due run + offer → start with a thread id →
 * a WS turn on that thread carries the ritual guide → the model saves commitments → prep drafts →
 * GET /rituals shows the draft → mark it seen / done.
 */
import { test, expect } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { TokenStore } from "../memory/token-store.js";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/types.js";
import type { ProactiveOffer } from "../proactivity/types.js";
import { PREP_SYSTEM_PROMPT } from "./prep.js";
import type { RitualsView } from "./http-routes.js";

const ORIGIN = "tauri://localhost";
const USAGE = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };

function scriptedBrain(): { client: ModelClient; requests: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  const client: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req): AsyncIterable<ModelEvent> {
      requests.push(structuredClone(req));
      if (req.system === PREP_SYSTEM_PROMPT) {
        yield { type: "text", delta: "Hi Dana, Friday at [time] works." };
      } else if (!req.messages.some((m) => m.role === "tool")) {
        yield {
          type: "tool_call",
          call: { id: "c1", name: "commitments_save", input: { items: [{ text: "write to Dana about Friday", prepare: true }, { text: "go running" }] } },
        };
        yield { type: "done", stopReason: "tool_use", usage: USAGE };
        return;
      } else {
        yield { type: "text", delta: "Saved two things." };
      }
      yield { type: "done", stopReason: "end", usage: USAGE };
    },
  };
  return { client, requests };
}

function turn(port: number, token: string, text: string, threadId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    const timer = setTimeout(() => { ws.close(); reject(new Error("timeout")); }, 5000);
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: "c", thread_id: threadId })));
    ws.addEventListener("message", (e) => {
      if ((JSON.parse(e.data as string) as { type: string }).type === "session_end") {
        clearTimeout(timer);
        ws.close();
        resolve();
      }
    });
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("ws error")); });
  });
}

async function until(cond: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!(await cond())) {
    if (Date.now() > deadline) throw new Error("deadline");
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("ritual end to end: due → start on a fresh thread → guided turn saves commitments → draft ready", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "rituals-e2e-"));
  const prev = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER, AGENTIC_MEMORY_IDLE_MS: process.env.AGENTIC_MEMORY_IDLE_MS };
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = "none";
  process.env.AGENTIC_MEMORY_IDLE_MS = "0";
  const offers: ProactiveOffer[] = [];
  let now = new Date(2026, 11, 10, 21, 0).getTime();
  const brain = scriptedBrain();
  const { startDaemon } = await import("../../src/index.js");
  const server = startDaemon(0, undefined, undefined, null, {
    brainModel: brain.client,
    env: { ...process.env },
    ritualsNow: () => now,
    ritualsTickMs: 20,
    proactivity: { offer: (o) => { offers.push(o); return Promise.resolve({ delivered: "card", reason: "allowed" }); } },
  });
  const port = server.port!;
  const token = new TokenStore(dataDir).token();
  const base = `http://127.0.0.1:${port}`;
  const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const get = async (): Promise<RitualsView> => (await (await fetch(`${base}/rituals`, { headers: auth })).json()) as RitualsView;
  try {
    // Every route needs the token; a foreign Origin is refused; the preflight allows GET/POST only.
    expect((await fetch(`${base}/rituals`)).status).toBe(401);
    expect((await fetch(`${base}/rituals`, { headers: { ...auth, origin: "https://evil.example" } })).status).toBe(403);
    const pre = await fetch(`${base}/commitments/x`, { method: "OPTIONS", headers: { origin: ORIGIN } });
    expect(pre.headers.get("access-control-allow-methods")).toBe("GET, POST, OPTIONS");

    const created = await fetch(`${base}/rituals`, { method: "POST", headers: auth, body: JSON.stringify({ name: "Close the day", purpose: "what to close", times: ["21:30"] }) });
    expect(created.status).toBe(200);

    // The scheduler's first tick ran at start (no backfill); let the time arrive and tick again.
    now = new Date(2026, 11, 10, 21, 30).getTime();
    await until(async () => (await get()).due.length === 1);
    const view = await get();
    const runId = view.due[0]!.id;
    expect(offers[0]).toMatchObject({ trigger: { kind: "ritual", id: runId }, action: { kind: "start_ritual", runId } });

    // Start needs a thread id; the reply gives the opening the overlay submits.
    expect((await fetch(`${base}/rituals/runs/${runId}/start`, { method: "POST", headers: auth, body: "{}" })).status).toBe(400);
    const threadId = crypto.randomUUID();
    const started = (await (await fetch(`${base}/rituals/runs/${runId}/start`, { method: "POST", headers: auth, body: JSON.stringify({ threadId }) })).json()) as { opening: string };
    expect(started.opening).toBe("▶ Close the day");
    // A lost reply can be retried; a started run cannot be skipped.
    expect((await fetch(`${base}/rituals/runs/${runId}/start`, { method: "POST", headers: auth, body: JSON.stringify({ threadId }) })).status).toBe(200);
    expect((await fetch(`${base}/rituals/runs/${runId}/skip`, { method: "POST", headers: auth, body: "{}" })).status).toBe(409);

    await turn(port, token, started.opening, threadId);
    expect(brain.requests[0]!.system).toContain("Ritual in progress");
    expect(brain.requests[0]!.tools?.some((t) => t.name === "commitments_save")).toBe(true);

    await until(async () => (await get()).commitments.some((c) => c.prepStatus === "ready"));
    const after = await get();
    const dana = after.commitments.find((c) => c.text === "write to Dana about Friday")!;
    expect(dana.runId).toBe(runId);
    expect(dana.prepResult).toContain("Dana");
    expect(after.commitments.find((c) => c.text === "go running")?.prepStatus).toBe("none");
    expect(offers.some((o) => o.trigger.kind === "handoff" && o.trigger.id === runId)).toBe(true);
    // The prep request had no tools.
    expect(brain.requests.find((r) => r.system === PREP_SYSTEM_PROMPT)?.tools).toBeUndefined();

    // A turn on ANOTHER thread lists the open commitments but gets no ritual guide.
    const before = brain.requests.length;
    await turn(port, token, "what's up", crypto.randomUUID());
    const otherSystem = brain.requests[before]!.system;
    expect(otherSystem).not.toContain("Ritual in progress");
    expect(otherSystem).toContain("write to Dana about Friday");

    const seen = await fetch(`${base}/commitments/${dana.id}`, { method: "POST", headers: auth, body: JSON.stringify({ seen: true, status: "done" }) });
    expect(((await seen.json()) as { commitment: { status: string; prepSeen: boolean } }).commitment).toMatchObject({ status: "done", prepSeen: true });
  } finally {
    await server.stop(true);
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dataDir, { recursive: true, force: true });
  }
});

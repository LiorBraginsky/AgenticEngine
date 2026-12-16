/**
 * Saved settings apply without a restart (Lior's live test, 2026-12-10): the real daemon
 * starts on the offline agent; PUT /settings switches it to a real model on a loopback
 * OpenAI-compatible endpoint (a fake model server here); the next turn on the SAME daemon
 * is answered by that model. Real producer → consumer path: HTTP save → settings store →
 * env layer → brain rebuild → WebSocket turn → model request.
 */
import { test, expect, beforeAll, afterAll } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { TokenStore } from "../memory/token-store.js";

let dataDir: string;
let daemon: ReturnType<typeof import("../../src/index.js").startDaemon>;
let model: ReturnType<typeof Bun.serve>;
let token: string;
const modelBodies: { model?: string }[] = [];
const ORIGIN = "tauri://localhost";

function sse(delta: Record<string, unknown>, finish: string | null): string {
  return `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "settings-live-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";
  model = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as { model?: string; stream?: boolean };
      modelBodies.push({ ...(body.model ? { model: body.model } : {}) });
      if (body.stream === false) {
        return Response.json({ id: "x", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "[]" }, finish_reason: "stop" }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } });
      }
      const out = sse({ role: "assistant", content: "LIVE_PONG" }, null) + sse({}, "stop") + "data: [DONE]\n\n";
      return new Response(out, { headers: { "content-type": "text/event-stream" } });
    },
  });
  // The daemon's own env: none of the names settings fill, so settings decide (nothing leaks
  // into process.env for the other test files).
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of ["LLM_PROVIDER", "AGENTIC_MODEL_BRAIN", "AGENTIC_MODEL_FAST", "AGENTIC_MODEL_MEMORY", "AGENTIC_VOICE"]) delete env[k];
  const { startDaemon } = await import("../../src/index.js");
  daemon = startDaemon(0, undefined, undefined, null, { env, keyStatus: () => "missing" });
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await daemon.stop(true);
  await model.stop(true);
  rmSync(dataDir, { recursive: true, force: true });
});

type Turn = { kind: string; agent?: string; model?: string | null; ok?: boolean };
type View = {
  status: {
    restartRequired: boolean;
    runningAgent: string;
    running: Record<string, { ref: string | null }>;
    whoAnswers: { agent: string; brain: string | null } | null;
    recentTurns: Turn[];
  };
};

async function settingsCall(method: "GET" | "PUT", body?: unknown): Promise<View> {
  const res = await fetch(`http://127.0.0.1:${daemon.port}/settings`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as View;
}

/** One text turn; resolves with every frame the daemon sent until session_end (or the offline
 *  agent's colour picker, which waits for a pick). */
function turn(text: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    const frames: string[] = [];
    const timer = setTimeout(() => { ws.close(); reject(new Error(`turn timeout; frames: ${frames.join(" | ")}`)); }, 8000);
    ws.addEventListener("message", (e) => {
      const raw = String(e.data);
      frames.push(raw);
      const m = JSON.parse(raw) as { type: string; payload?: { tool?: string } };
      if (m.type === "session_end" || (m.type === "tool_call" && m.payload?.tool === "show_color_picker")) {
        clearTimeout(timer);
        ws.close();
        resolve(frames);
      }
    });
    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: crypto.randomUUID() }));
    });
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("ws error")); });
  });
}

test("switching to a real model in Settings answers the next turn with it, no restart", async () => {
  const before = await settingsCall("GET");
  expect(before.status.runningAgent).toBe("mock");

  const saved = await settingsCall("PUT", {
    agent: "llm",
    endpoints: { fake: { baseUrl: `http://127.0.0.1:${model.port}/v1`, profile: "generic" } },
    models: { brain: "openai-compat:live-model@fake" },
  });
  expect(saved.status.restartRequired).toBe(false);
  expect(saved.status.runningAgent).toBe("llm");
  expect(saved.status.running["brain"]?.ref).toBe("openai-compat:live-model@fake");

  const frames = await turn("hello");
  expect(frames.some((f) => f.includes("LIVE_PONG"))).toBe(true);
  expect(modelBodies.some((b) => b.model === "live-model")).toBe(true);
  // The daemon's own env changed; the test process's did not.
  expect(process.env["AGENTIC_MODEL_BRAIN"]).toBeUndefined();
}, 15000);

test("switching back to the offline agent stops the model calls at once", async () => {
  const saved = await settingsCall("PUT", { agent: "mock" });
  expect(saved.status.restartRequired).toBe(false);
  expect(saved.status.runningAgent).toBe("mock");
  const callsBefore = modelBodies.filter((b) => b.model === "live-model").length;
  const frames = await turn("hello again");
  expect(frames.some((f) => f.includes("show_color_picker"))).toBe(true); // the offline agent's turn
  expect(frames.some((f) => f.includes("LIVE_PONG"))).toBe(false);
  expect(modelBodies.filter((b) => b.model === "live-model").length).toBe(callsBefore);
}, 15000);

test("a session started on one agent finishes on it after Settings switch the agent", async () => {
  await settingsCall("PUT", { agent: "mock" });
  const answeredBefore = (await settingsCall("GET")).status.recentTurns.filter((t) => t.kind === "answered").length;
  const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
  const frames: { type: string; session_id?: string; call_id?: string; payload?: { tool?: string; args?: { picker?: { palette?: { label: string; hex: string }[] } } } }[] = [];
  ws.addEventListener("message", (e) => frames.push(JSON.parse(String(e.data)) as (typeof frames)[number]));
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => reject(new Error("ws error")));
  });
  const waitFor = async (pred: () => boolean): Promise<void> => {
    const deadline = Date.now() + 5000;
    while (!pred()) {
      if (Date.now() > deadline) throw new Error(`timeout; frames: ${JSON.stringify(frames)}`);
      await Bun.sleep(10);
    }
  };
  try {
    ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "pick", client_session_id: crypto.randomUUID() }));
    await waitFor(() => frames.some((f) => f.type === "tool_call" && f.payload?.tool === "show_color_picker"));
    const call = frames.find((f) => f.type === "tool_call")!;

    // The user switches to the real model while the picker is open.
    await settingsCall("PUT", {
      agent: "llm",
      endpoints: { fake: { baseUrl: `http://127.0.0.1:${model.port}/v1`, profile: "generic" } },
      models: { brain: "openai-compat:live-model@fake" },
    });
    const pick = call.payload?.args?.picker?.palette?.[0];
    ws.send(JSON.stringify({ type: "tool_result", session_id: call.session_id, call_id: call.call_id, payload: { tool: "show_color_picker", result: { picked: pick } } }));
    await waitFor(() => frames.some((f) => f.type === "session_end" && f.session_id === call.session_id));
    // The offline agent finished its own turn: no error frame for the pick.
    expect(frames.some((f) => f.type === "error")).toBe(false);
    // One turn (session_start + tool_result) is one "answered" entry, by the agent it started on.
    const answered = (await settingsCall("GET")).status.recentTurns.filter((t) => t.kind === "answered");
    expect(answered.length).toBe(answeredBefore + 1);
    expect(answered[0]).toMatchObject({ agent: "mock", ok: true });
  } finally {
    ws.close();
  }
}, 15000);

// Lior's live test 2026-12-10: nothing showed whether Claude or the offline agent answered.
test("each turn records who answered it: on GET /settings and in logs/turns.log, without content", async () => {
  await settingsCall("PUT", {
    agent: "llm",
    endpoints: { fake: { baseUrl: `http://127.0.0.1:${model.port}/v1`, profile: "generic" } },
    models: { brain: "openai-compat:live-model@fake" },
  });
  let view = await settingsCall("GET");
  expect(view.status.whoAnswers).toEqual({ agent: "llm", brain: "openai-compat:live-model@fake" });
  await turn("secret words one");
  view = await settingsCall("GET");
  expect(view.status.recentTurns[0]).toMatchObject({ kind: "answered", agent: "llm", model: "openai-compat:live-model@fake", ok: true, calls: 1 });

  await settingsCall("PUT", { agent: "mock" });
  view = await settingsCall("GET");
  expect(view.status.whoAnswers).toEqual({ agent: "mock", brain: null });
  await turn("secret words two");
  view = await settingsCall("GET");
  expect(view.status.recentTurns[0]).toMatchObject({ kind: "answered", agent: "mock", model: null });

  const log = readFileSync(join(dataDir, "logs", "turns.log"), "utf8");
  const lines = log.trim().split("\n").map((l) => JSON.parse(l) as Turn);
  expect(lines.some((l) => l.agent === "mock")).toBe(true);
  expect(lines.some((l) => l.model === "openai-compat:live-model@fake")).toBe(true);
  expect(log.includes("secret words")).toBe(false);
}, 15000);

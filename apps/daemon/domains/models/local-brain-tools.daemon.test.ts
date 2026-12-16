/**
 * A local (Ollama) brain gets the Engine's tool planes when Ollama says the model can call
 * tools, with nothing set in the environment (the built .app cannot set AGENTIC_MODEL_TOOLS).
 *
 * Real producer → consumer path: the REAL daemon reads its brain from the env layer, asks a
 * fake Ollama (a real HTTP server on loopback: /api/show + /v1/chat/completions) about the
 * model, rebuilds the brain, and the next WebSocket turn's model request carries the tools.
 * A model Ollama reports without tool calling keeps running with none.
 */
import { test, expect, beforeAll, afterAll } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { TokenStore } from "../memory/token-store.js";
import { _resetDetectedToolSupport, detectedToolSupport } from "./config.js";

const ORIGIN = "tauri://localhost";
const TOOL_MODEL = "gemma4:e4b";
const PLAIN_MODEL = "plain-model:1b";

let dataDir: string;
let daemon: ReturnType<typeof import("../../src/index.js").startDaemon>;
let ollama: ReturnType<typeof Bun.serve>;
let token: string;
let baseUrl: string;
const shows: string[] = [];
const chats: { model: string; tools: string[] }[] = [];

const settings = (model: string): Record<string, unknown> => ({
  agent: "llm",
  models: { brain: `openai-compat:${model}@ollama`, fast: null, memory: null },
  endpoints: { ollama: { baseUrl, profile: "ollama" } },
});

function sse(delta: Record<string, unknown>, finish: string | null): string {
  return `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

beforeAll(async () => {
  _resetDetectedToolSupport();
  dataDir = mkdtempSync(join(tmpdir(), "local-brain-tools-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";
  ollama = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/api/show") {
        const { model } = (await req.json()) as { model: string };
        shows.push(model);
        return Response.json({ capabilities: model === TOOL_MODEL ? ["completion", "tools"] : ["completion"], details: {} });
      }
      if (path === "/v1/chat/completions") {
        const body = (await req.json()) as { model: string; stream?: boolean; tools?: { function: { name: string } }[] };
        if (body.stream === false) {
          return Response.json({ id: "x", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "[]" }, finish_reason: "stop" }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } });
        }
        chats.push({ model: body.model, tools: (body.tools ?? []).map((t) => t.function.name) });
        return new Response(sse({ role: "assistant", content: "LOCAL_PONG" }, null) + sse({}, "stop") + "data: [DONE]\n\n", {
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  baseUrl = `http://127.0.0.1:${ollama.port}/v1`;
  // The daemon's env as the .app has it at start: the model names were filled from saved
  // settings (the boot layer), and nothing sets the tools switch.
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of ["AGENTIC_MODEL_TOOLS", "AGENTIC_MODEL_FAST", "AGENTIC_MODEL_MEMORY", "AGENTIC_VOICE", "AGENTIC_PROVIDER_OLLAMA_PROFILE"]) delete env[k];
  const saved = settings(TOOL_MODEL);
  const { SettingsStore } = await import("../settings/store.js");
  const { applySettingsUnderEnv } = await import("../settings/env-layer.js");
  const store = new SettingsStore(dataDir);
  const stored = store.save(saved);
  if (!stored.ok) throw new Error("could not save the test settings");
  for (const k of ["LLM_PROVIDER", "AGENTIC_MODEL_BRAIN", "AGENTIC_PROVIDER_OLLAMA_BASE_URL"]) delete env[k];
  const bootLayer = applySettingsUnderEnv(store.get(), env);
  const { startDaemon } = await import("../../src/index.js");
  daemon = startDaemon(0, undefined, undefined, null, { env, settings: store, bootLayer, keyStatus: () => "missing" });
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await daemon.stop(true);
  await ollama.stop(true);
  _resetDetectedToolSupport();
  rmSync(dataDir, { recursive: true, force: true });
});

function turn(text: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    const frames: string[] = [];
    const timer = setTimeout(() => { ws.close(); reject(new Error(`turn timeout; frames: ${frames.join(" | ")}`)); }, 8000);
    ws.addEventListener("message", (e) => {
      const raw = String(e.data);
      frames.push(raw);
      if ((JSON.parse(raw) as { type: string }).type === "session_end") {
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

/** Poll with a deadline (no fixed sleep). */
async function until(what: string, cond: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("a tool-capable local model: the turn's model request carries memory and Engine tools", async () => {
  await until("the daemon asked Ollama about the brain model", () => detectedToolSupport({ baseUrl }, TOOL_MODEL) === true);
  const frames = await turn("hello");
  expect(frames.join("\n")).toContain("LOCAL_PONG");
  const sent = chats.filter((c) => c.model === TOOL_MODEL);
  expect(sent).toHaveLength(1);
  // A tool from each plane every machine has with no connector added: memory and Engine tools
  // (rituals). claude_code joins them only where the `claude` CLI is installed, so not asserted.
  expect(sent[0]!.tools).toEqual(expect.arrayContaining(["memory_search", "memory_remember", "rituals_set"]));
  expect(shows).toEqual([TOOL_MODEL]); // asked once, not per turn
});

test("switching in Settings to a model without tool calling: asked once, runs with no tools", async () => {
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const cur = (await (await fetch(`http://127.0.0.1:${daemon.port}/settings`, { headers })).json()) as { settings: Record<string, unknown> };
  const put = await fetch(`http://127.0.0.1:${daemon.port}/settings`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ ...cur.settings, ...settings(PLAIN_MODEL) }),
  });
  expect(put.status).toBe(200);
  await until("the daemon asked Ollama about the new model", () => detectedToolSupport({ baseUrl }, PLAIN_MODEL) === false);
  const frames = await turn("hello again");
  expect(frames.join("\n")).toContain("LOCAL_PONG");
  await turn("and once more");
  const sent = chats.filter((c) => c.model === PLAIN_MODEL);
  expect(sent).toHaveLength(2);
  expect(sent.every((c) => c.tools.length === 0)).toBe(true);
  expect(shows).toEqual([TOOL_MODEL, PLAIN_MODEL]);
});

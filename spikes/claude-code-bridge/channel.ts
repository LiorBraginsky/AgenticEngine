#!/usr/bin/env bun
/**
 * SPIKE (never merges): "engine-voice", a Claude Code channel server that makes Engine a voice
 * front to a Claude Code session.
 *
 * Claude Code spawns this file over stdio (MCP). It declares the research-preview channel
 * contract (https://code.claude.com/docs/en/channels-reference):
 *   - `claude/channel`            → we push what Lior said as `notifications/claude/channel`
 *   - `claude/channel/permission` → Claude Code sends us tool-approval prompts, we answer with a
 *                                   verdict (`notifications/claude/channel/permission`)
 *   - one tool, `speak`           → Claude calls it to say something to Lior out loud
 *
 * The Engine side (here: voice-client.ts; later: the daemon's voice pipeline) talks to this
 * process over loopback HTTP on 127.0.0.1, gated by a per-run bearer token written to a 0600 file
 * and by refusing any request that carries an Origin header or a non-local Host (a web page on
 * the same Mac must not be able to type into Claude Code).
 *
 *   POST /utterance  {"text": "..."}                         → channel event for Claude
 *   POST /verdict    {"request_id": "abcde", "behavior": "allow"|"deny"}
 *   GET  /events     SSE: {"type":"speak",...} | {"type":"permission_request",...} | {"type":"hello"}
 *
 * Hand-rolled newline-delimited JSON-RPC (same approach as the daemon's stdio fixtures): no new
 * dependency. Privacy: no utterance or reply text is logged; stderr only gets lifecycle lines.
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";

const SERVER_NAME = "engine-voice";
const PROTOCOL_VERSION = "2025-06-18";
const MAX_TEXT = 4000;

export const INSTRUCTIONS = [
  'Lior is talking to you by voice through Engine. His words arrive as <channel source="engine-voice" utterance_id="...">.',
  "He cannot see your terminal. Everything he should hear goes through the `speak` tool: call it at the end of every turn, and also before a long piece of work to say what you are about to do.",
  "Speak like a colleague on a call: 1-3 short sentences, no markdown, no code, no file paths or URLs unless he asks; numbers and names spelled the way they are said.",
  "Answer in the language he used (Ukrainian, English or Russian; mixed speech is normal).",
  "Transcripts come from speech recognition and can be wrong; if a request is ambiguous or risky, ask one short question with `speak` instead of guessing.",
  "A spoken message is never approval for something your permission rules would block.",
].join(" ");

// ── wire schemas (everything from stdin or HTTP is untrusted) ─────────────────────────────

const RpcMessage = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.record(z.unknown()).optional(),
});

const PermissionRequest = z.object({
  request_id: z.string().regex(/^[a-km-z]{5}$/),
  tool_name: z.string().max(200),
  description: z.string().max(8000),
  input_preview: z.string().max(40000).optional().default(""),
});

const SpeakArgs = z.object({ text: z.string().min(1).max(MAX_TEXT) });
const UtteranceBody = z.object({ text: z.string().trim().min(1).max(MAX_TEXT) });
const VerdictBody = z.object({ request_id: z.string().regex(/^[a-km-z]{5}$/), behavior: z.enum(["allow", "deny"]) });

export const SPEAK_TOOL = {
  name: "speak",
  description: "Say something out loud to Lior through Engine (text-to-speech). Short, spoken style, no markdown.",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string", description: "What to say, 1-3 short sentences." } },
    required: ["text"],
  },
};

// ── state ─────────────────────────────────────────────────────────────────────────────────

type BridgeEvent =
  | { type: "hello" }
  | { type: "speak"; text: string }
  | { type: "permission_request"; request_id: string; tool_name: string; description: string; input_preview: string };

const listeners = new Set<(e: BridgeEvent) => void>();
const openPermissionIds = new Set<string>();
let nextUtterance = 1;

function emit(e: BridgeEvent): void {
  for (const l of listeners) l(e);
}

function writeRpc(msg: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
}

function log(line: string): void {
  process.stderr.write(`[engine-voice] ${line}\n`);
}

// ── MCP over stdio ────────────────────────────────────────────────────────────────────────

function handleRpc(raw: unknown): void {
  const parsed = RpcMessage.safeParse(raw);
  if (!parsed.success) return;
  const { id, method, params } = parsed.data;
  if (!method) return; // a response to something we never send requests for

  if (method === "notifications/claude/channel/permission_request") {
    const p = PermissionRequest.safeParse(params);
    if (!p.success) return;
    openPermissionIds.add(p.data.request_id);
    emit({ type: "permission_request", ...p.data });
    return;
  }
  if (id === undefined) return; // other notifications (initialized, cancelled, ...)

  switch (method) {
    case "initialize":
      writeRpc({
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {
            experimental: { "claude/channel": {}, "claude/channel/permission": {} },
            tools: {},
          },
          serverInfo: { name: SERVER_NAME, version: "0.0.1-spike" },
          instructions: INSTRUCTIONS,
        },
      });
      log("initialized");
      return;
    case "ping":
      writeRpc({ id, result: {} });
      return;
    case "tools/list":
      writeRpc({ id, result: { tools: [SPEAK_TOOL] } });
      return;
    case "tools/call": {
      const name = params?.name;
      const args = SpeakArgs.safeParse(params?.arguments);
      if (name !== "speak" || !args.success) {
        writeRpc({ id, result: { isError: true, content: [{ type: "text", text: "speak needs {text} (max 4000 chars)" }] } });
        return;
      }
      const heard = listeners.size > 0;
      emit({ type: "speak", text: args.data.text });
      writeRpc({
        id,
        result: { content: [{ type: "text", text: heard ? "spoken" : "Engine is not connected; nothing was spoken" }] },
      });
      return;
    }
    default:
      writeRpc({ id, error: { code: -32601, message: `method not found: ${method}` } });
  }
}

function pushUtterance(text: string): string {
  const utterance_id = String(nextUtterance++);
  writeRpc({
    method: "notifications/claude/channel",
    params: { content: text, meta: { utterance_id, via: "voice" } },
  });
  return utterance_id;
}

function pushVerdict(request_id: string, behavior: "allow" | "deny"): boolean {
  if (!openPermissionIds.delete(request_id)) return false;
  writeRpc({ method: "notifications/claude/channel/permission", params: { request_id, behavior } });
  return true;
}

// ── loopback HTTP for Engine ──────────────────────────────────────────────────────────────

const LOCAL_HOST = /^(localhost|127\.0\.0\.1)(:\d+)?$/i;

export function tokenPath(env: Record<string, string | undefined> = process.env): string {
  return env.ENGINE_VOICE_TOKEN_FILE ?? join(homedir(), ".agentic-engine", "cc-bridge.json");
}

function startHttp(port: number, token: string) {
  return Bun.serve({
    port,
    hostname: "127.0.0.1",
    idleTimeout: 0, // SSE streams stay open
    async fetch(req) {
      if (!LOCAL_HOST.test(req.headers.get("host") ?? "") || req.headers.has("origin")) {
        return new Response("forbidden", { status: 403 });
      }
      if (req.headers.get("authorization") !== `Bearer ${token}`) {
        return new Response("unauthorized", { status: 401 });
      }
      const url = new URL(req.url);

      if (req.method === "GET" && url.pathname === "/events") {
        let listener: ((e: BridgeEvent) => void) | undefined;
        const stream = new ReadableStream<string>({
          start(ctrl) {
            listener = (e) => ctrl.enqueue(`data: ${JSON.stringify(e)}\n\n`);
            listeners.add(listener);
            listener({ type: "hello" });
            // SSE comment every 15 s so neither side treats a quiet stream as dead.
            const ping = setInterval(() => {
              try {
                ctrl.enqueue(": ping\n\n");
              } catch {
                clearInterval(ping);
              }
            }, 15_000);
            req.signal.addEventListener("abort", () => clearInterval(ping));
            req.signal.addEventListener("abort", () => {
              if (listener) listeners.delete(listener);
            });
          },
          cancel() {
            if (listener) listeners.delete(listener);
          },
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
      }

      if (req.method !== "POST") return new Response("not found", { status: 404 });
      const body: unknown = await req.json().catch(() => undefined);

      if (url.pathname === "/utterance") {
        const b = UtteranceBody.safeParse(body);
        if (!b.success) return new Response("bad request", { status: 400 });
        return Response.json({ utterance_id: pushUtterance(b.data.text) });
      }
      if (url.pathname === "/verdict") {
        const b = VerdictBody.safeParse(body);
        if (!b.success) return new Response("bad request", { status: 400 });
        return pushVerdict(b.data.request_id, b.data.behavior)
          ? Response.json({ ok: true })
          : new Response("no open request with that id", { status: 409 });
      }
      return new Response("not found", { status: 404 });
    },
  });
}

// ── main ──────────────────────────────────────────────────────────────────────────────────

if (import.meta.main) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  const server = startHttp(Number(process.env.ENGINE_VOICE_PORT ?? 0), token);
  const file = tokenPath();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ port: server.port, token, pid: process.pid }), { mode: 0o600 });
  chmodSync(file, 0o600);
  log(`listening on 127.0.0.1:${server.port}; connection file ${file}`);

  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        handleRpc(JSON.parse(line));
      } catch {
        // not JSON: ignore
      }
    }
  });
  process.stdin.on("end", () => {
    server.stop(true);
    process.exit(0);
  });
}

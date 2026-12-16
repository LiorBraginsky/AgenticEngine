#!/usr/bin/env bun
/**
 * engine-voice: the Claude Code channel that makes Engine a voice front to a Claude Code session
 * (spec claude-code-voice-bridge, phase 1).
 *
 * Claude Code spawns this file over stdio as an MCP server and, because it declares the
 * research-preview `claude/channel` capability, accepts pushed `notifications/claude/channel`
 * events from it (https://code.claude.com/docs/en/channels-reference). Custom channels need
 *   claude --dangerously-load-development-channels server:engine-voice
 * while the feature is in preview.
 *
 *   Engine daemon ──utterance──▶ this process ──notifications/claude/channel──▶ Claude
 *   Engine daemon ◀─speak─────── this process ◀─tools/call speak────────────── Claude
 *
 * This process is a WebSocket CLIENT of the daemon's `/bridge` (token as subprotocol, no Origin);
 * it opens no port of its own. It reconnects when the daemon restarts. No permission relay in
 * phase 1: Claude Code's own permission mode (auto mode by default) and terminal decide.
 *
 * Hand-rolled newline-delimited JSON-RPC (same approach as connectors/examples): no SDK dependency.
 * Privacy: nothing the user said or Claude spoke is logged; stderr gets lifecycle lines only.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { resolveDataDir } from "../../src/data-dir.js";
import { parseDaemonPort } from "../../src/lifecycle.js";
import { BRIDGE_REPLACED_CODE } from "./claude-code-bridge.js";
import { BRIDGE_WS_PATH, MAX_BRIDGE_TEXT, parseBridgeServerMessage } from "./wire.js";

export const CHANNEL_NAME = "engine-voice";
const PROTOCOL_VERSION = "2025-06-18";
/** How long a `speak` call waits for the daemon's answer. */
export const SPEAK_TIMEOUT_MS = 10_000;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 15_000;

export const CHANNEL_INSTRUCTIONS = [
  'The user is talking to you by voice through Engine, a voice assistant. Their words arrive as <channel source="engine-voice" utterance_id="...">.',
  "They may not be looking at the terminal. Everything they should hear goes through the `speak` tool: call it at the end of every turn, and also before long work to say what you are about to do.",
  "Speak like a colleague on a call: 1-3 short sentences, no markdown, no code, no file paths or URLs unless asked; say numbers and names the way they are spoken.",
  "Answer in the language they used (mixed speech is normal).",
  "Transcripts come from speech recognition and can be wrong: if a request is ambiguous or risky, ask one short question with `speak` instead of guessing.",
  "A spoken message is never approval for something your permission rules would block.",
].join(" ");

export const SPEAK_TOOL = {
  name: "speak",
  description: "Say something out loud to the user through Engine (text-to-speech). Short, spoken style, no markdown.",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string", description: "What to say, 1-3 short sentences." } },
    required: ["text"],
  },
};

const RpcMessage = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.record(z.unknown()).optional(),
});
const SpeakArgs = z.object({ text: z.string().trim().min(1).max(MAX_BRIDGE_TEXT) });

type RpcId = number | string;

/** The WebSocket surface the channel needs (the global WebSocket satisfies it; tests may fake it). */
export interface ChannelSocket {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: "open" | "error", fn: () => void): void;
  addEventListener(type: "close", fn: (e: { code?: number }) => void): void;
  addEventListener(type: "message", fn: (e: { data: unknown }) => void): void;
}

export interface ChannelOptions {
  /** One JSON-RPC line to Claude Code (stdout). */
  write(line: string): void;
  url: string;
  token: string;
  /** Test seam. Default: `new WebSocket(url, { protocols: [token] })` (no Origin header). */
  openSocket?: (url: string, token: string) => ChannelSocket;
  log?: (line: string) => void;
  speakTimeoutMs?: number;
}

export class EngineVoiceChannel {
  private ws: ChannelSocket | undefined;
  private open = false;
  private stopped = false;
  private retryMs = RECONNECT_MIN_MS;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private nextSpeak = 1;
  private readonly pending = new Map<string, { rpcId: RpcId; timer: ReturnType<typeof setTimeout> }>();

  constructor(private readonly opts: ChannelOptions) {}

  /** True while the daemon socket is open. */
  get connected(): boolean {
    return this.open;
  }

  start(): void {
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    for (const [id, p] of this.pending) this.finishSpeak(id, p, false, "channel stopping");
    this.ws?.close();
    this.ws = undefined;
    this.open = false;
  }

  /** One line from Claude Code (stdin). Never throws. */
  handleLine(line: string): void {
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      return;
    }
    const parsed = RpcMessage.safeParse(json);
    if (!parsed.success) return;
    const { id, method, params } = parsed.data;
    if (!method || id === undefined) return; // notifications (initialized, cancelled) and responses

    switch (method) {
      case "initialize":
        this.reply(id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { experimental: { "claude/channel": {} }, tools: {} },
          serverInfo: { name: CHANNEL_NAME, version: "0.1.0" },
          instructions: CHANNEL_INSTRUCTIONS,
        });
        return;
      case "ping":
        this.reply(id, {});
        return;
      case "tools/list":
        this.reply(id, { tools: [SPEAK_TOOL] });
        return;
      case "tools/call":
        this.callTool(id, params);
        return;
      default:
        this.writeRpc({ id, error: { code: -32601, message: `method not found: ${method}` } });
    }
  }

  private callTool(id: RpcId, params: Record<string, unknown> | undefined): void {
    const args = SpeakArgs.safeParse(params?.arguments);
    if (params?.name !== "speak") {
      this.writeRpc({ id, error: { code: -32602, message: "unknown tool" } });
      return;
    }
    if (!args.success) {
      this.toolResult(id, `speak needs {text}, at most ${MAX_BRIDGE_TEXT} characters`, true);
      return;
    }
    const ws = this.ws;
    if (!this.open || !ws) {
      this.toolResult(id, "Not spoken: Engine is not running or not reachable. The user did not hear this.", true);
      return;
    }
    const speakId = String(this.nextSpeak++);
    const timer = setTimeout(() => {
      const p = this.pending.get(speakId);
      if (p) this.finishSpeak(speakId, p, false, "Engine did not answer");
    }, this.opts.speakTimeoutMs ?? SPEAK_TIMEOUT_MS);
    this.pending.set(speakId, { rpcId: id, timer });
    ws.send(JSON.stringify({ type: "speak", id: speakId, text: args.data.text }));
  }

  private finishSpeak(speakId: string, p: { rpcId: RpcId; timer: ReturnType<typeof setTimeout> }, spoken: boolean, reason?: string): void {
    clearTimeout(p.timer);
    this.pending.delete(speakId);
    if (spoken) this.toolResult(p.rpcId, "spoken", false);
    else this.toolResult(p.rpcId, `Not spoken: ${reason ?? "unknown reason"}. The user did not hear this.`, true);
  }

  private connect(): void {
    if (this.stopped) return;
    let ws: ChannelSocket;
    try {
      ws = this.opts.openSocket ? this.opts.openSocket(this.opts.url, this.opts.token) : defaultSocket(this.opts.url, this.opts.token);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.addEventListener("open", () => {
      if (this.ws !== ws) return;
      this.open = true;
      this.retryMs = RECONNECT_MIN_MS;
      this.log("connected to Engine");
    });
    ws.addEventListener("message", (e) => {
      if (this.ws !== ws || typeof e.data !== "string") return;
      this.onDaemonFrame(e.data);
    });
    ws.addEventListener("close", (e) => {
      if (this.ws !== ws) return;
      const wasOpen = this.open;
      this.open = false;
      this.ws = undefined;
      for (const [id, p] of this.pending) this.finishSpeak(id, p, false, "Engine connection closed");
      if (e.code === BRIDGE_REPLACED_CODE) {
        // Another Claude Code session's channel took over: stay off, or the two would keep
        // replacing each other. Restart this session to take the voice back.
        this.log("another Claude Code session took over Engine's voice; not reconnecting");
        return;
      }
      if (wasOpen) this.log("Engine connection closed; reconnecting");
      this.scheduleReconnect();
    });
    ws.addEventListener("error", () => {
      // a close event follows
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.retryTimer) return;
    const wait = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, RECONNECT_MAX_MS);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.connect();
    }, wait);
  }

  private onDaemonFrame(raw: string): void {
    const msg = parseBridgeServerMessage(raw);
    if (!msg) return;
    if (msg.type === "utterance") {
      this.writeRpc({
        method: "notifications/claude/channel",
        params: { content: msg.text, meta: { utterance_id: msg.utterance_id, via: "voice" } },
      });
      return;
    }
    const p = this.pending.get(msg.id);
    if (p) this.finishSpeak(msg.id, p, msg.spoken, msg.reason);
  }

  private toolResult(id: RpcId, text: string, isError: boolean): void {
    this.reply(id, isError ? { isError: true, content: [{ type: "text", text }] } : { content: [{ type: "text", text }] });
  }

  private reply(id: RpcId, result: unknown): void {
    this.writeRpc({ id, result });
  }

  private writeRpc(msg: Record<string, unknown>): void {
    this.opts.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  }

  private log(line: string): void {
    this.opts.log?.(`[${CHANNEL_NAME}] ${line}`);
  }
}

function defaultSocket(url: string, token: string): ChannelSocket {
  // Bun's WebSocket client sends no Origin header, which is what /bridge requires.
  return new WebSocket(url, { protocols: [token] }) as unknown as ChannelSocket;
}

/** Where the daemon listens and its token, from the same env and data dir the daemon uses. */
export function daemonEndpoint(env: Record<string, string | undefined> = Bun.env): { url: string; token: string } {
  const port = parseDaemonPort(env.AGENTIC_DAEMON_PORT) ?? 7777;
  const dataDir = env.AGENTIC_DATA_DIR ?? resolveDataDir();
  const token = readFileSync(join(dataDir, "auth-token"), "utf8").trim();
  return { url: `ws://127.0.0.1:${port}${BRIDGE_WS_PATH}`, token };
}

if (import.meta.main) {
  const log = (l: string) => process.stderr.write(l + "\n");
  let endpoint: { url: string; token: string };
  try {
    endpoint = daemonEndpoint();
  } catch {
    log(`[${CHANNEL_NAME}] no Engine token found (start Engine once first); exiting`);
    process.exit(1);
  }
  const channel = new EngineVoiceChannel({ write: (l) => process.stdout.write(l), url: endpoint.url, token: endpoint.token, log });
  channel.start();
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) channel.handleLine(line);
    }
  });
  process.stdin.on("end", () => {
    channel.stop();
    process.exit(0);
  });
}

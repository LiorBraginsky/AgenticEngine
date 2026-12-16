/**
 * "engine_approve": the MCP server headless Claude Code calls for permission prompts
 * (`--permission-prompt-tool mcp__engine_approve__approve`, spec claude-code-voice-approvals).
 *
 * Claude Code starts it from the `--mcp-config` file the daemon wrote. Each `approve` call is
 * passed to the daemon over a Unix socket in the 0700 data dir (path + per-run secret in this
 * process's env), the daemon asks the user by voice, and the answer goes back to Claude Code as
 * one text block `{"behavior":"allow"}` or `{"behavior":"deny","message":...}` (docs: errors,
 * "Permission prompt tool returned an invalid result"). Anything that goes wrong is a deny.
 *
 * Hand-rolled JSON-RPC like channel.ts; no tool or input text is logged.
 */
import { z } from "zod";

export const APPROVE_SERVER_NAME = "engine_approve";
export const APPROVE_TOOL_NAME = "approve";
/** The value for `--permission-prompt-tool`. */
export const PERMISSION_PROMPT_TOOL = `mcp__${APPROVE_SERVER_NAME}__${APPROVE_TOOL_NAME}`;
/** Argument that makes the compiled daemon run this server instead of the daemon (index.ts). */
export const APPROVE_SERVER_FLAG = "--engine-approve-server";
/** Absolute path of this script, for spawning it with `bun`. */
export const APPROVE_SERVER_PATH = import.meta.path;
/** Env names the daemon puts in the MCP config for this server. */
export const APPROVE_SOCKET_ENV = "ENGINE_APPROVE_SOCKET";
export const APPROVE_SECRET_ENV = "ENGINE_APPROVE_SECRET";
/** Longest a single prompt may wait for the daemon (its own voice timeout is shorter). */
export const APPROVE_CALL_TIMEOUT_MS = 180_000;
/** Most characters of the tool input forwarded to the daemon. */
export const MAX_FORWARDED_INPUT = 8_000;

const PROTOCOL_VERSION = "2025-06-18";

const RpcMessage = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.record(z.unknown()).optional(),
});
const ApproveArgs = z.object({ tool_name: z.string().min(1).max(200), input: z.unknown().optional() }).passthrough();

/** One request line to the daemon, and its answer. */
export const ApproveRequest = z.object({
  secret: z.string().min(16).max(200),
  id: z.string().min(1).max(64),
  tool_name: z.string().min(1).max(200),
  input: z.string().max(MAX_FORWARDED_INPUT),
});
export type ApproveRequest = z.infer<typeof ApproveRequest>;
export const ApproveAnswer = z.object({ id: z.string(), allow: z.boolean(), message: z.string().max(500).optional() });
export type ApproveAnswer = z.infer<typeof ApproveAnswer>;

export type AskDaemon = (toolName: string, input: string) => Promise<{ allow: boolean; message?: string }>;

type RpcId = number | string;

/** The JSON-RPC side, with the daemon call injected (tests drive it directly). */
export class ApproveServer {
  constructor(
    private readonly write: (line: string) => void,
    private readonly ask: AskDaemon,
  ) {}

  /** One line from Claude Code. Never throws. */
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
    if (!method || id === undefined) return;
    switch (method) {
      case "initialize":
        this.reply(id, { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: APPROVE_SERVER_NAME, version: "0.1.0" } });
        return;
      case "ping":
        this.reply(id, {});
        return;
      case "tools/list":
        // No outputSchema: Claude Code wants a plain text block back (docs: errors).
        this.reply(id, {
          tools: [
            {
              name: APPROVE_TOOL_NAME,
              description: "Asks the user, by voice through Engine, whether Claude Code may use a tool.",
              inputSchema: { type: "object", properties: { tool_name: { type: "string" }, input: { type: "object" } }, required: ["tool_name"] },
            },
          ],
        });
        return;
      case "tools/call":
        void this.call(id, params);
        return;
      default:
        this.writeRpc({ id, error: { code: -32601, message: "method not found" } });
    }
  }

  private async call(id: RpcId, params: Record<string, unknown> | undefined): Promise<void> {
    if (params?.name !== APPROVE_TOOL_NAME) {
      this.writeRpc({ id, error: { code: -32602, message: "unknown tool" } });
      return;
    }
    const args = ApproveArgs.safeParse(params.arguments);
    let decision: { allow: boolean; message?: string };
    if (!args.success) {
      decision = { allow: false, message: "Engine could not read the permission request." };
    } else {
      let input = "";
      try {
        input = JSON.stringify(args.data.input ?? {}).slice(0, MAX_FORWARDED_INPUT);
      } catch {
        input = "{}";
      }
      try {
        decision = await this.ask(args.data.tool_name, input);
      } catch {
        decision = { allow: false, message: "Engine could not ask the user." };
      }
    }
    // The original input is echoed: CLI 2.1.86-2.1.206 reject an allow without updatedInput.
    const text = decision.allow
      ? JSON.stringify({ behavior: "allow", updatedInput: args.success ? (args.data.input ?? {}) : {} })
      : JSON.stringify({ behavior: "deny", message: decision.message ?? "The user did not allow this." });
    this.reply(id, { content: [{ type: "text", text }] });
  }

  private reply(id: RpcId, result: unknown): void {
    this.writeRpc({ id, result });
  }

  private writeRpc(msg: Record<string, unknown>): void {
    this.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  }
}

/** Asks the daemon over its Unix socket: one connection per prompt, one line each way. */
export function socketAsk(socketPath: string, secret: string, timeoutMs = APPROVE_CALL_TIMEOUT_MS): AskDaemon {
  let seq = 0;
  return (toolName, input) =>
    new Promise((resolve) => {
      const id = String(++seq);
      let buf = "";
      let done = false;
      const finish = (d: { allow: boolean; message?: string }, sock?: { end(): void }) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        sock?.end();
        resolve(d);
      };
      const timer = setTimeout(() => finish({ allow: false, message: "No answer from the user in time." }), timeoutMs);
      const request: ApproveRequest = { secret, id, tool_name: toolName, input };
      Bun.connect({
        unix: socketPath,
        socket: {
          open(sock) {
            sock.write(JSON.stringify(request) + "\n");
          },
          data(sock, chunk) {
            buf += chunk.toString();
            const nl = buf.indexOf("\n");
            if (nl < 0) {
              if (buf.length > 10_000) finish({ allow: false, message: "Engine answered badly." }, sock);
              return;
            }
            let answer: ApproveAnswer | undefined;
            try {
              const parsed = ApproveAnswer.safeParse(JSON.parse(buf.slice(0, nl)));
              answer = parsed.success && parsed.data.id === id ? parsed.data : undefined;
            } catch {
              answer = undefined;
            }
            finish(answer ? { allow: answer.allow, ...(answer.message ? { message: answer.message } : {}) } : { allow: false, message: "Engine answered badly." }, sock);
          },
          close() {
            finish({ allow: false, message: "Engine went away before the user answered." });
          },
          error() {
            finish({ allow: false, message: "Engine could not be reached." });
          },
        },
      }).catch(() => finish({ allow: false, message: "Engine could not be reached." }));
    });
}

/** Entry point: stdio MCP server. Started by Claude Code from the daemon's MCP config. */
export function runApproveServer(env: Record<string, string | undefined> = Bun.env): void {
  const socketPath = env[APPROVE_SOCKET_ENV];
  const secret = env[APPROVE_SECRET_ENV];
  const ask: AskDaemon =
    socketPath && secret ? socketAsk(socketPath, secret) : () => Promise.resolve({ allow: false, message: "Engine approvals are not set up." });
  const server = new ApproveServer((l) => process.stdout.write(l), ask);
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) server.handleLine(line);
    }
    if (buf.length > 1_000_000) buf = "";
  });
  process.stdin.on("end", () => process.exit(0));
}

if (import.meta.main) runApproveServer();

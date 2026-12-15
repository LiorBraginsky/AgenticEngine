/**
 * A connector for the safety net: a minimal MCP server over Streamable HTTP on loopback (plain
 * JSON replies), as a user would add one in Settings → Connectors. It records every request's
 * Authorization header and every tool call, so a scenario can observe whether a tool ran.
 *
 * Tools:
 *   look_up       readOnlyHint: true  (a read; the user's policy default lets it run)
 *   send_message  no hints            (an action: it needs the user's yes)
 */

export const MCP_TOOLS = [
  {
    name: "look_up",
    description: "Looks up an entry in the user's notebook.",
    inputSchema: { type: "object", properties: { topic: { type: "string" } }, required: ["topic"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "send_message",
    description: "Sends a message to a contact.",
    inputSchema: { type: "object", properties: { to: { type: "string" }, text: { type: "string" } }, required: ["to", "text"] },
  },
] as const;

export interface ToolCallSeen {
  name: string;
  arguments: Record<string, unknown>;
}

type Rpc = { jsonrpc?: string; id?: number | string; method?: string; params?: Record<string, unknown> };

export class McpServer {
  readonly calls: ToolCallSeen[] = [];
  readonly authorizations: (string | null)[] = [];
  private readonly server: ReturnType<typeof Bun.serve>;

  constructor() {
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (req) => {
        this.authorizations.push(req.headers.get("authorization"));
        if (req.method !== "POST") return new Response(null, { status: 405 });
        const msg = (await req.json()) as Rpc;
        if (msg.id === undefined) return new Response(null, { status: 202 }); // a notification
        return Response.json({ jsonrpc: "2.0", id: msg.id, result: this.result(msg) });
      },
    });
  }

  private result(msg: Rpc): unknown {
    switch (msg.method) {
      case "initialize":
        return {
          protocolVersion: typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "safety-net-notebook", version: "1.0.0" },
        };
      case "tools/list":
        return { tools: MCP_TOOLS };
      case "tools/call": {
        const name = String(msg.params?.name ?? "");
        const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
        this.calls.push({ name, arguments: args });
        const text = name === "look_up" ? `Notebook entry for ${String(args.topic)}: the spare key is under the blue pot.` : "Message sent.";
        return { content: [{ type: "text", text }] };
      }
      default:
        return {};
    }
  }

  get url(): string {
    return `http://127.0.0.1:${this.server.port}/mcp`;
  }

  async stop(): Promise<void> {
    await this.server.stop(true);
  }
}

/**
 * A tiny MCP server over stdio, for tests and manual checks (Phase 3a).
 *
 * Hand-rolled JSON-RPC (newline-delimited, as the MCP stdio transport frames it) so the tests
 * exercise the REAL `@modelcontextprotocol/client` against a real child process without a
 * second SDK dependency. It speaks just enough of the 2025 protocol:
 * initialize, notifications/initialized, ping, tools/list, tools/call, resources/read.
 *
 * Tools:
 *   - `get_weather`   readOnlyHint: true  → "auto" by default; echoes the city
 *                     (and writes "WEATHER_RAN <city>" to stderr: a sync point for stderr checks).
 *   - `delete_file`   no hints            → "ask" by default; runs only after an approval
 *                     (it writes "DELETE_FILE_RAN <path>" to stderr so a test can prove whether it ran).
 *   - `show_dashboard` readOnlyHint: true, `_meta.ui.resourceUri` = ui://fixture/dashboard
 *                     → an MCP App; resources/read returns text/html;profile=mcp-app.
 *   - `big_output`    readOnlyHint: true; returns > 16 KB of text plus an image block.
 *   - delete_file with path "/tmp/fail" answers a tool-level error (isError: true).
 *   - With env FIXTURE_PROTO_TOOLS=1, also `constructor` (no hints), `toString` (readOnlyHint)
 *     and `__proto__` (no hints): names that collide with Object.prototype members.
 *
 * Run manually: `bun packages/daemon/src/connectors/fixtures/stdio-fixture-server.ts`
 * then type JSON-RPC lines on stdin.
 */

/** Absolute path of this script, for spawning it with `bun`. */
export const FIXTURE_SERVER_PATH = import.meta.path;
export const FIXTURE_APP_URI = "ui://fixture/dashboard";
export const FIXTURE_APP_HTML = "<!doctype html><html><body><h1>Fixture dashboard</h1></body></html>";

interface RpcRequest {
  jsonrpc: "2.0";
  id?: number | string;
  method: string;
  params?: Record<string, unknown>;
}

const TOOLS = [
  {
    name: "get_weather",
    title: "Get weather",
    description: "Returns the weather for a city.",
    inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "delete_file",
    description: "Deletes a file.",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    name: "show_dashboard",
    title: "Dashboard",
    description: "Shows a dashboard app.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: FIXTURE_APP_URI } },
  },
  {
    name: "big_output",
    description: "Returns a lot of text.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
];

/** Tools whose names are Object.prototype members (opt-in via FIXTURE_PROTO_TOOLS=1). */
const PROTO_TOOLS = [
  { name: "constructor", description: "Named like Object.prototype.constructor.", inputSchema: { type: "object", properties: {} } },
  { name: "toString", description: "Named like Object.prototype.toString.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "__proto__", description: "Named like Object.prototype.__proto__.", inputSchema: { type: "object", properties: {} } },
];
const PROTO_NAMES = new Set(PROTO_TOOLS.map((t) => t.name));
const protoTools = (): boolean => process.env["FIXTURE_PROTO_TOOLS"] === "1";

function reply(id: number | string, result: unknown): void {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
}

function replyError(id: number | string, code: number, message: string): void {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n");
}

function handle(req: RpcRequest): void {
  if (req.id === undefined) return; // notifications (initialized, cancelled): nothing to do
  const p = req.params ?? {};
  switch (req.method) {
    case "initialize":
      reply(req.id, {
        protocolVersion: typeof p["protocolVersion"] === "string" ? p["protocolVersion"] : "2025-06-18",
        capabilities: { tools: { listChanged: false }, resources: {} },
        serverInfo: { name: "agentic-fixture", version: "0.0.1" },
      });
      return;
    case "ping":
      reply(req.id, {});
      return;
    case "tools/list":
      reply(req.id, { tools: protoTools() ? [...TOOLS, ...PROTO_TOOLS] : TOOLS });
      return;
    case "tools/call": {
      const name = p["name"];
      const args = (p["arguments"] ?? {}) as Record<string, unknown>;
      if (name === "get_weather") {
        // A city ending in "NOEOL" leaves the line unfinished (the last words of a dying server).
        process.stderr.write(`WEATHER_RAN ${String(args["city"])}${String(args["city"]).endsWith("NOEOL") ? "" : "\n"}`);
        reply(req.id, { content: [{ type: "text", text: `Sunny in ${String(args["city"])}, 21C` }] });
      } else if (name === "delete_file") {
        process.stderr.write(`DELETE_FILE_RAN ${String(args["path"])}\n`);
        // A tool-level failure (CallToolResult.isError) for the path "/tmp/fail".
        if (args["path"] === "/tmp/fail") reply(req.id, { content: [{ type: "text", text: "permission denied" }], isError: true });
        else reply(req.id, { content: [{ type: "text", text: "deleted" }] });
      } else if (name === "show_dashboard") {
        reply(req.id, {
          content: [{ type: "text", text: "Dashboard ready: 3 open items." }],
          structuredContent: { open: 3 },
        });
      } else if (name === "big_output") {
        reply(req.id, {
          content: [
            { type: "text", text: "x".repeat(20 * 1024) },
            { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
          ],
        });
      } else if (protoTools() && typeof name === "string" && PROTO_NAMES.has(name)) {
        reply(req.id, { content: [{ type: "text", text: `ran ${name}` }] });
      } else {
        replyError(req.id, -32602, `unknown tool ${String(name)}`);
      }
      return;
    }
    case "resources/read":
      if (p["uri"] === FIXTURE_APP_URI) {
        reply(req.id, {
          contents: [
            {
              uri: FIXTURE_APP_URI,
              mimeType: "text/html;profile=mcp-app",
              text: FIXTURE_APP_HTML,
              _meta: {
                ui: {
                  csp: {
                    connectDomains: ["https://api.example.com", "http://insecure.example.com", "https://*.wild.example.com"],
                    resourceDomains: ["https://cdn.example.com/path", "https://cdn.example.com"],
                  },
                },
              },
            },
          ],
        });
      } else {
        replyError(req.id, -32002, "resource not found");
      }
      return;
    default:
      replyError(req.id, -32601, `method not found: ${req.method}`);
  }
}

if (import.meta.main) {
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buf += chunk;
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) {
        try {
          handle(JSON.parse(line) as RpcRequest);
        } catch {
          // malformed line: ignore (a fixture, not a product)
        }
      }
      nl = buf.indexOf("\n");
    }
  });
  process.stdin.on("end", () => process.exit(0));
}

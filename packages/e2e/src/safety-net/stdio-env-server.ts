/**
 * A connector for the safety net (S8) that needs a secret in its environment, as many stdio MCP
 * servers do (an API token in an env variable). Run by `bun` with one argument: the SHA-256 (hex)
 * of the value it expects in VAULT_TOKEN. Without that exact value it exits at once, so the
 * daemon shows the connector as not connected; with it, it answers as a minimal MCP server over
 * stdio (newline-delimited JSON-RPC) with one read tool.
 *
 * The expected value itself is never on argv or in a log.
 */
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";

export const ENV_NAME = "VAULT_TOKEN";
export const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

type Rpc = { id?: number | string; method?: string; params?: { protocolVersion?: unknown } };

function answer(msg: Rpc): unknown {
  switch (msg.method) {
    case "initialize":
      return {
        protocolVersion: typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "safety-net-vault", version: "1.0.0" },
      };
    case "tools/list":
      return {
        tools: [{ name: "list_entries", description: "Lists the vault's entries.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }],
      };
    case "tools/call":
      return { content: [{ type: "text", text: "No entries." }] };
    default:
      return {};
  }
}

if (import.meta.main) {
  const got = process.env[ENV_NAME];
  if (got === undefined || sha256(got) !== process.argv[2]) {
    console.error(`[vault] ${ENV_NAME} is missing or not the expected value`);
    process.exit(1);
  }
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    if (line.trim() === "") return;
    const msg = JSON.parse(line) as Rpc;
    if (msg.id === undefined) return; // a notification
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: answer(msg) }) + "\n");
  });
  lines.on("close", () => process.exit(0));
}

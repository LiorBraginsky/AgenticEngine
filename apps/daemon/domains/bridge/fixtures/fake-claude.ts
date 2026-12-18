/**
 * A stand-in for `claude -p --input-format stream-json --output-format stream-json` (tests only).
 * Writes what it was started with to <cwd>/fake-claude-record.json, prints a system/init line,
 * then answers every user line with a result line. "please crash" makes it exit with code 3;
 * "please fail" prints an error result and exits with code 1 right away. `--resume missing…`
 * exits at once; with --fork-session the session id becomes fork-of-<id>.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const resumeAt = process.argv.indexOf("--resume");
const resumed = resumeAt >= 0 ? process.argv[resumeAt + 1]! : undefined;
// Like Claude Code: a missing session can't be resumed; --fork-session continues under a new id.
if (resumed?.startsWith("missing")) {
  // Like the real CLI (2.1.345): no init line, an error result with an id that was never saved.
  process.stderr.write("No conversation found\n");
  const id = process.argv.includes("--fork-session") ? "never-saved-fork" : resumed;
  process.stdout.write(`${JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, session_id: id })}\n`);
  // "missing-alive…": a CLI that reports the error but stays alive (Engine must end it).
  if (!resumed.startsWith("missing-alive")) process.exit(1);
  setInterval(() => undefined, 1000);
  await new Promise<never>(() => undefined);
}
const sessionId = resumed ? (process.argv.includes("--fork-session") ? `fork-of-${resumed}` : resumed) : "fake-session-1";
// Written whole, then renamed: a test that polls for the file never reads it half-written.
const recordFile = join(process.cwd(), "fake-claude-record.json");
writeFileSync(`${recordFile}.tmp`, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), envKeys: Object.keys(process.env) }));
renameSync(`${recordFile}.tmp`, recordFile);
const out = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`);
out({ type: "system", subtype: "init", session_id: sessionId, tools: [] });

/**
 * With --permission-prompt-tool, the first turn asks permission for `git push` through the MCP
 * server in --mcp-config (started like Claude Code would), and reports the verdict as its result.
 */
const promptTool = process.argv.includes("--permission-prompt-tool");
let asked = false;
async function askPermission(): Promise<string> {
  const configPath = process.argv[process.argv.indexOf("--mcp-config") + 1]!;
  const config = JSON.parse(readFileSync(configPath, "utf8")) as { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> };
  const server = Object.values(config.mcpServers)[0]!;
  const child = Bun.spawn([server.command, ...server.args], { env: { ...process.env, ...server.env }, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  const send = (o: unknown) => {
    child.stdin.write(`${JSON.stringify(o)}\n`);
    void child.stdin.flush();
  };
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-claude", version: "0" } } });
  send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "approve", arguments: { tool_name: "Bash", input: { command: "git push" } } } });
  let got = "";
  for await (const chunk of child.stdout) {
    got += new TextDecoder().decode(chunk);
    const line = got.split("\n").find((l) => l.includes('"id":2'));
    if (line) {
      child.kill();
      const res = JSON.parse(line) as { result: { content: { text: string }[] } };
      const verdict = JSON.parse(res.result.content[0]!.text) as { behavior: string; message?: string };
      return verdict.behavior === "allow" ? "Pushed." : `Not pushed. ${verdict.message ?? ""}`;
    }
  }
  return "Not pushed. The permission server went away.";
}

let buf = "";
for await (const chunk of process.stdin) {
  buf += chunk.toString();
  let nl: number;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    const msg = JSON.parse(line) as { type: string; message: { role: string; content: string } };
    if (msg.type !== "user" || msg.message.role !== "user") continue;
    if (msg.message.content.includes("please crash")) process.exit(3);
    if (msg.message.content.includes("please fail")) {
      // Like a run that fails: the error is the result line, then a non-zero exit at once.
      out({ type: "result", subtype: "error_during_execution", is_error: true, result: "Not logged in.", session_id: sessionId });
      process.exit(1);
    }
    if (promptTool && !asked) {
      asked = true;
      out({ type: "result", subtype: "success", is_error: false, result: await askPermission(), session_id: sessionId });
      continue;
    }
    out({ type: "assistant", message: { content: [{ type: "text", text: "thinking" }] }, session_id: sessionId });
    out({ type: "result", subtype: "success", is_error: false, result: `Done. You said ${msg.message.content.length} characters.`, session_id: sessionId });
  }
}

/**
 * A stand-in for `claude -p --input-format stream-json --output-format stream-json` (tests only).
 * Writes what it was started with to <cwd>/fake-claude-record.json, prints a system/init line,
 * then answers every user line with a result line. "please crash" makes it exit with code 3;
 * "please fail" prints an error result and exits with code 1 right away.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const resumeAt = process.argv.indexOf("--resume");
const sessionId = resumeAt >= 0 ? process.argv[resumeAt + 1]! : "fake-session-1";
writeFileSync(join(process.cwd(), "fake-claude-record.json"), JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), envKeys: Object.keys(process.env) }));
const out = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`);
out({ type: "system", subtype: "init", session_id: sessionId, tools: [] });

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
    out({ type: "assistant", message: { content: [{ type: "text", text: "thinking" }] }, session_id: sessionId });
    out({ type: "result", subtype: "success", is_error: false, result: `Done. You said ${msg.message.content.length} characters.`, session_id: sessionId });
  }
}

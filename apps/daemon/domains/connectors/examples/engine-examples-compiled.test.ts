/**
 * The packaged app runs the daemon as a `bun build --compile` binary. The "Engine examples"
 * catalog entry must start the MCP server there, not a second daemon (`/$bunfs/...` is not a
 * file that can be run). This builds the real binary and runs the catalog's own arguments
 * against it: the unit test of engineExamplesArgs alone cannot show the binary honours the flag
 * or embeds the app HTML.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CHECKLIST_URI, engineExamplesArgs } from "./engine-examples-server.js";

const DAEMON_ENTRY = resolve(import.meta.dir, "../../../src/index.ts");
let dir = "";
let binary = "";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "engine-examples-compiled-"));
  binary = join(dir, "agentic-daemon");
  // Same flags as scripts/build-sidecar.ts.
  const r = Bun.spawnSync(
    [process.execPath, "build", "--compile", "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig", DAEMON_ENTRY, "--outfile", binary],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (r.exitCode !== 0) throw new Error(`bun build --compile failed: ${r.stderr.toString()}`);
}, 120_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("the compiled daemon started with the catalog's arguments speaks MCP and serves the embedded app HTML", async () => {
  // What the catalog entry would spawn inside this binary.
  const args = engineExamplesArgs("/$bunfs/root/agentic-daemon");
  const child = Bun.spawn([binary, ...args], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    // A daemon started by mistake would bind this port; the MCP server never does.
    env: { PATH: process.env["PATH"] ?? "", AGENTIC_DATA_DIR: dir, AGENTIC_DAEMON_PORT: "1" },
  });
  const timer = setTimeout(() => child.kill(), 20_000);
  try {
    const send = (msg: unknown): void => {
      void child.stdin.write(JSON.stringify(msg) + "\n");
    };
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    send({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: CHECKLIST_URI } });
    void child.stdin.end();

    const out = await new Response(child.stdout).text();
    const replies = out
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as { id: number; result?: Record<string, unknown> });
    const byId = new Map(replies.map((r) => [r.id, r.result]));
    expect((byId.get(1)?.["serverInfo"] as { name?: string } | undefined)?.name).toBeString();
    const tools = (byId.get(2)?.["tools"] as Array<{ name: string }> | undefined)?.map((t) => t.name);
    expect(tools).toContain("focus_timer");
    expect(tools).toContain("checklist");
    const contents = byId.get(3)?.["contents"] as Array<{ text?: string }> | undefined;
    expect(contents?.[0]?.text).toContain("<html");
    expect(await child.exited).toBe(0);
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}, 30_000);

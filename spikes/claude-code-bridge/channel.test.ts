/**
 * SPIKE test: the real channel.ts as a child process, driven the way Claude Code drives it
 * (newline JSON-RPC on stdin/stdout) and the way Engine drives it (loopback HTTP + SSE).
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";

const CHANNEL = join(import.meta.dir, "channel.ts");
const children: Subprocess[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const c of children.splice(0)) c.kill();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Json = Record<string, unknown>;

async function start() {
  const dir = mkdtempSync(join(tmpdir(), "cc-bridge-"));
  dirs.push(dir);
  const file = join(dir, "conn.json");
  const child = Bun.spawn(["bun", CHANNEL], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    env: { ...process.env, ENGINE_VOICE_TOKEN_FILE: file },
  });
  children.push(child);

  // stdout reader: every JSON-RPC line Claude Code would receive
  const lines: Json[] = [];
  void (async () => {
    const dec = new TextDecoder();
    let buf = "";
    for await (const chunk of child.stdout) {
      buf += dec.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        lines.push(JSON.parse(buf.slice(0, nl)) as Json);
        buf = buf.slice(nl + 1);
      }
    }
  })();
  const send = (msg: Json) => {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
    child.stdin.flush();
  };
  const waitFor = async (pred: (m: Json) => boolean): Promise<Json> => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const hit = lines.find(pred);
      if (hit) return hit;
      await Bun.sleep(10);
    }
    throw new Error("timed out waiting for a JSON-RPC line");
  };

  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
  const init = await waitFor((m) => m.id === 1);

  // connection file appears after the HTTP listener is up
  const deadline = Date.now() + 5000;
  let conn: { port: number; token: string } | undefined;
  while (!conn && Date.now() < deadline) {
    try {
      conn = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      await Bun.sleep(10);
    }
  }
  if (!conn) throw new Error("no connection file");
  return { child, send, waitFor, lines, init, conn, file };
}

function sse(port: number, token: string) {
  const events: Json[] = [];
  const ctrl = new AbortController();
  void (async () => {
    const res = await fetch(`http://127.0.0.1:${port}/events`, { headers: { authorization: `Bearer ${token}` }, signal: ctrl.signal });
    const dec = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of res.body!) {
        buf += dec.decode(chunk, { stream: true });
        let sep: number;
        while ((sep = buf.indexOf("\n\n")) >= 0) {
          events.push(JSON.parse(buf.slice(0, sep).slice(6)) as Json);
          buf = buf.slice(sep + 2);
        }
      }
    } catch {
      // aborted
    }
  })();
  const waitFor = async (type: string): Promise<Json> => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const hit = events.find((e) => e.type === type);
      if (hit) return hit;
      await Bun.sleep(10);
    }
    throw new Error(`timed out waiting for SSE ${type}`);
  };
  return { events, waitFor, close: () => ctrl.abort() };
}

test("declares the channel + permission capabilities, the speak tool and voice instructions", async () => {
  const { init, send, waitFor, file } = await start();
  const result = init.result as Json;
  expect(result.capabilities).toEqual({ experimental: { "claude/channel": {}, "claude/channel/permission": {} }, tools: {} });
  expect(String(result.instructions)).toContain("speak");
  send({ id: 2, method: "tools/list" });
  const list = await waitFor((m) => m.id === 2);
  expect(((list.result as Json).tools as Json[]).map((t) => t.name)).toEqual(["speak"]);
  expect(statSync(file).mode & 0o777).toBe(0o600);
});

test("Engine → Claude: an utterance becomes a channel notification; auth, Origin and Host are enforced", async () => {
  const { conn, waitFor } = await start();
  const url = `http://127.0.0.1:${conn.port}/utterance`;
  const body = JSON.stringify({ text: "що там з PR?" });
  const ok = { authorization: `Bearer ${conn.token}`, "content-type": "application/json" };

  expect((await fetch(url, { method: "POST", body, headers: { "content-type": "application/json" } })).status).toBe(401);
  expect((await fetch(url, { method: "POST", body, headers: { ...ok, origin: "https://evil.example" } })).status).toBe(403);
  expect((await fetch(url, { method: "POST", body, headers: { ...ok, host: "evil.example" } })).status).toBe(403);
  expect((await fetch(url, { method: "POST", body: "{}", headers: ok })).status).toBe(400);

  const res = await fetch(url, { method: "POST", body, headers: ok });
  expect(res.status).toBe(200);
  const note = await waitFor((m) => m.method === "notifications/claude/channel");
  expect(note.params).toEqual({ content: "що там з PR?", meta: { utterance_id: "1", via: "voice" } });
});

test("Claude → Engine: the speak tool reaches the SSE stream", async () => {
  const { conn, send, waitFor } = await start();
  const stream = sse(conn.port, conn.token);
  await stream.waitFor("hello");
  send({ id: 7, method: "tools/call", params: { name: "speak", arguments: { text: "PR зелений, мерджу." } } });
  const reply = await waitFor((m) => m.id === 7);
  expect(((reply.result as Json).content as Json[])[0]).toEqual({ type: "text", text: "spoken" });
  expect(await stream.waitFor("speak")).toEqual({ type: "speak", text: "PR зелений, мерджу." });
  send({ id: 8, method: "tools/call", params: { name: "speak", arguments: {} } });
  expect(((await waitFor((m) => m.id === 8)).result as Json).isError).toBe(true);
  stream.close();
});

test("permission relay: prompt goes to Engine, only an issued id gets a verdict back", async () => {
  const { conn, send, waitFor } = await start();
  const stream = sse(conn.port, conn.token);
  await stream.waitFor("hello");
  send({
    method: "notifications/claude/channel/permission_request",
    params: { request_id: "abcde", tool_name: "Bash", description: "List files", input_preview: '{"command":"ls"}' },
  });
  expect(await stream.waitFor("permission_request")).toMatchObject({ request_id: "abcde", tool_name: "Bash" });

  const post = (b: Json) =>
    fetch(`http://127.0.0.1:${conn.port}/verdict`, {
      method: "POST",
      headers: { authorization: `Bearer ${conn.token}`, "content-type": "application/json" },
      body: JSON.stringify(b),
    });
  expect((await post({ request_id: "zzzzz", behavior: "allow" })).status).toBe(409);
  expect((await post({ request_id: "abcde", behavior: "allow" })).status).toBe(200);
  const verdict = await waitFor((m) => m.method === "notifications/claude/channel/permission");
  expect(verdict.params).toEqual({ request_id: "abcde", behavior: "allow" });
  expect((await post({ request_id: "abcde", behavior: "allow" })).status).toBe(409); // one use
  stream.close();
});

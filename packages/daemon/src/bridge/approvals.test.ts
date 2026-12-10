import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApprovalHost, approveServerArgs, parseYesNo, summarizeRequest, VoiceApprovals, writeApproveMcpConfig, type Decision } from "./approvals.js";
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

test("summarizeRequest: commands, files and MCP tools in a few words; bad input is the tool name", () => {
  expect(summarizeRequest("Bash", JSON.stringify({ command: "git push origin main" }))).toBe("run a command: git push origin main");
  expect(summarizeRequest("Edit", JSON.stringify({ file_path: "/Users/u/app/src/main.ts" }))).toBe("use Edit on src/main.ts");
  expect(summarizeRequest("mcp__github__create_issue", "{}")).toBe("use github create_issue");
  expect(summarizeRequest("WebFetch", "not json")).toBe("use WebFetch");
  expect(summarizeRequest("Bash", JSON.stringify({ command: "x".repeat(500) })).length).toBeLessThanOrEqual(180);
});

describe("VoiceApprovals", () => {
  function setup(spoken = true, timeoutMs = 60_000) {
    const said: string[] = [];
    const approvals = new VoiceApprovals({ speak: (t) => (said.push(t), spoken ? { spoken: true } : { spoken: false, reason: "off" }), timeoutMs });
    cleanups.push(() => approvals.cancel());
    return { approvals, said };
  }

  test("the question is said aloud; yes allows; the turn is consumed", async () => {
    const { approvals, said } = setup();
    const d = approvals.ask("Bash", JSON.stringify({ command: "git push" }));
    expect(said).toEqual(["Claude Code wants to run a command: git push. Say yes or no."]);
    expect(approvals.answer("yes")).toBe(true);
    expect(await d).toEqual({ allow: true });
    expect(approvals.answer("yes")).toBe(false); // nothing waits any more: the turn goes to Claude
  });

  test("no denies; an unclear answer is asked again once, then denied", async () => {
    const a = setup();
    const d1 = a.approvals.ask("Bash", "{}");
    a.approvals.answer("ні");
    expect(await d1).toEqual({ allow: false, message: "The user said no." });

    const b = setup();
    const d2 = b.approvals.ask("Bash", "{}");
    b.approvals.answer("what?");
    expect(b.said.at(-1)).toBe("Sorry, please say yes or no.");
    expect(b.approvals.waiting).toBe(true);
    b.approvals.answer("hmm");
    expect((await d2).allow).toBe(false);
  });

  test("voice off, a second question while one waits, and no answer in time: all denied", async () => {
    const off = setup(false);
    expect((await off.approvals.ask("Bash", "{}")).allow).toBe(false);

    const busy = setup();
    void busy.approvals.ask("Bash", "{}");
    expect((await busy.approvals.ask("Edit", "{}")).message).toContain("Another permission question");

    const slow = setup(true, 10);
    expect(await slow.approvals.ask("Bash", "{}")).toEqual({ allow: false, message: "The user did not answer in time." });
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
    expect(allow.result).toEqual({ content: [{ type: "text", text: '{"behavior":"allow"}' }] });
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

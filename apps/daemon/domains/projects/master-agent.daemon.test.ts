import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenStore } from "@agentic/kernel";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/index.js";
import { fakeClaudeBinary } from "../../../../test-setup/fixtures/fake-claude-bin.js";
import { PROJECTS_FILENAME, projectId } from "./registry.js";

const ORIGIN = "tauri://localhost";
const ENV_KEYS = ["AGENTIC_DATA_DIR", "LLM_PROVIDER", "EMBEDDING_PROVIDER", "AGENTIC_VOICE", "AGENTIC_CLAUDE_BIN", "HOME", "CLAUDE_CONFIG_DIR"];
const DONE = (stop: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason: stop, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });

const requests: ModelRequest[] = [];
const rounds: ModelEvent[][] = [
  [{ type: "tool_call", call: { id: "t1", name: "projects_list", input: {} } }, DONE("tool_use")],
  [{ type: "tool_call", call: { id: "t1b", name: "claude_code", input: { task: "run the tests", project: "shop" } } }, DONE("tool_use")],
  [{ type: "text", delta: "You work on shop and blog." }, DONE("end")],
  [{ type: "tool_call", call: { id: "t2", name: "claude_code", input: { task: "run the tests", project: "shop" } } }, DONE("tool_use")],
  [{ type: "text", delta: "Claude Code is on it in shop." }, DONE("end")],
  [{ type: "text", delta: "Tests ran in shop." }, DONE("end")],
];
const brainModel: ModelClient = {
  ref: { provider: "fake", model: "m" },
  capabilities: { tools: true, streaming: true, promptCaching: false },
  async *stream(req) {
    requests.push(structuredClone(req));
    for (const e of rounds[Math.min(requests.length - 1, rounds.length - 1)]!) yield e;
  },
};

let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let PORT: number;
let token: string;
let root: string;
let dataDir: string;
let shop: string;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  root = mkdtempSync(join(tmpdir(), "engine-master-"));
  const home = join(root, "home");
  dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  shop = join(home, "code", "shop");
  mkdirSync(join(shop, ".git"), { recursive: true });
  mkdirSync(join(home, "code", "blog", ".git"), { recursive: true });
  const store = join(home, ".claude", "projects", "-code-shop");
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, "users-session.jsonl"), `${JSON.stringify({ type: "user", cwd: shop, sessionId: "users-session" })}\n`);
  process.env.HOME = home;
  delete process.env.CLAUDE_CONFIG_DIR;
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "llm";
  process.env.EMBEDDING_PROVIDER = "none";
  delete process.env.AGENTIC_VOICE;
  process.env.AGENTIC_CLAUDE_BIN = fakeClaudeBinary(dataDir);
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0, undefined, undefined, null, { brainModel, externalAgents: true });
  PORT = server.port!;
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await server.stop(true);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  rmSync(root, { recursive: true, force: true });
});

async function until<T>(get: () => T | undefined, what: string, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise<void>((r) => setTimeout(r, 5));
  }
}

test("the brain lists the projects; on the next turn it hands a task to one by name; Claude Code runs in that folder, continuing a copy of the user's session", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/`, { headers: { Origin: ORIGIN }, protocols: [token] });
  const frames: string[] = [];
  ws.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data === "string") frames.push(e.data);
  });
  await new Promise<void>((res, rej) => {
    ws.addEventListener("open", () => res());
    ws.addEventListener("error", () => rej(new Error("ws error")));
  });
  ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "what am I working on?", client_session_id: "c1" }));
  await until(() => (frames.some((f) => f.includes("You work on shop and blog.")) ? true : undefined), "list reply");
  expect(JSON.stringify(requests[2]!.messages)).toContain("outside text");
  expect(existsSync(join(shop, "fake-claude-record.json"))).toBe(false);
  ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "run the tests in shop", client_session_id: "c2" }));
  await until(() => (frames.some((f) => f.includes("Claude Code is on it in shop.")) ? true : undefined), "hand-over reply");

  expect(requests[0]!.tools?.map((t) => t.name)).toEqual(expect.arrayContaining(["projects_list", "open_project", "claude_code", "claude_code_status"]));
  const listResult = JSON.stringify(requests[1]!.messages);
  expect(listResult).toContain('\\"name\\":\\"shop\\"');
  expect(listResult).toContain('\\"name\\":\\"blog\\"');
  expect(listResult).not.toContain(join(root, "home"));

  const recordFile = join(shop, "fake-claude-record.json");
  await until(() => (existsSync(recordFile) ? true : undefined), "Claude Code started in the project");
  const rec = JSON.parse(readFileSync(recordFile, "utf8")) as { argv: string[]; cwd: string };
  expect(rec.argv.slice(-3)).toEqual(["--resume", "users-session", "--fork-session"]);

  const id = projectId(shop);
  const stored = await until(() => {
    const p = (JSON.parse(readFileSync(join(dataDir, PROJECTS_FILENAME), "utf8")) as { projects: { id: string; claudeSession?: { id: string; byEngine: boolean } }[] }).projects.find((x) => x.id === id);
    return p?.claudeSession?.id === "fork-of-users-session" ? p : undefined;
  }, "session recorded");
  expect(stored.claudeSession).toMatchObject({ id: "fork-of-users-session", byEngine: true });

  await new Promise<void>((res) => {
    ws.addEventListener("close", () => res());
    ws.close();
  });
}, 30_000);

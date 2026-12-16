/**
 * The external-agent feature (Claude Code bridge, headless workers, project discovery) is OFF by
 * default and then registers nothing: a REAL daemon started with no switch, a scripted brain, a
 * temporary home that discovery WOULD find projects in, and the fake `claude` binary as the
 * configured CLI. The brain is offered no external-agent tools, `/bridge` is not there, nothing is
 * discovered or written for it, no `claude` starts from a typed or spoken turn, and stop() leaves
 * nothing running. Every wait is event-driven with a deadline; no fixed sleeps.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import { TokenStore } from "../domains/memory/token-store.js";
import type { ModelClient, ModelEvent, ModelRequest } from "../domains/models/types.js";
import { fakeClaudeBinary } from "../domains/bridge/fixtures/fake-claude-bin.js";
import { CLAUDE_CODE_STATUS_TOOL, CLAUDE_CODE_TOOL } from "../domains/bridge/claude-code-tool.js";
import { OPEN_PROJECT_TOOL, PROJECTS_LIST_TOOL } from "../domains/projects/projects-tool.js";
import { PROJECTS_FILENAME } from "../domains/projects/registry.js";
import { liveVoiceHubs, type VoiceHub } from "../domains/voice/hub.js";

const ORIGIN = "tauri://localhost";
const FAKE_WORKER = resolve(import.meta.dir, "../../../packages/voice-worker/voice_worker.py");
const ENV_KEYS = [
  "AGENTIC_DATA_DIR",
  "LLM_PROVIDER",
  "EMBEDDING_PROVIDER",
  "AGENTIC_VOICE",
  "AGENTIC_VOICE_PREWARM",
  "AGENTIC_VOICE_WORKER_CMD",
  "AGENTIC_VOICE_IDLE_MS",
  "AGENTIC_CLAUDE_BIN",
  "AGENTIC_EXTERNAL_AGENTS",
  "HOME",
  "CLAUDE_CONFIG_DIR",
];
const EXTERNAL_TOOLS = [CLAUDE_CODE_TOOL, CLAUDE_CODE_STATUS_TOOL, PROJECTS_LIST_TOOL, OPEN_PROJECT_TOOL];
const DONE = (stop: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason: stop, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });

const requests: ModelRequest[] = [];
const rounds: ModelEvent[][] = [
  // A typed turn whose model tries every external-agent tool anyway (as a prompt injection might).
  [
    { type: "tool_call", call: { id: "p1", name: PROJECTS_LIST_TOOL, input: {} } },
    { type: "tool_call", call: { id: "c1", name: CLAUDE_CODE_TOOL, input: { task: "run the tests", project: "shop" } } },
    { type: "tool_call", call: { id: "o1", name: OPEN_PROJECT_TOOL, input: { project: "shop" } } },
    DONE("tool_use"),
  ],
  [{ type: "text", delta: "Nothing to hand over." }, DONE("end")],
];
const brainModel: ModelClient = {
  ref: { provider: "fake", model: "m" },
  capabilities: { tools: true, streaming: true, promptCaching: false },
  async *stream(req) {
    requests.push(structuredClone(req));
    for (const e of rounds[Math.min(requests.length - 1, rounds.length - 1)]!) yield e;
  },
};

let server: ReturnType<typeof import("./index.js").startDaemon> | undefined;
let PORT: number;
let token: string;
let root: string;
let home: string;
let dataDir: string;
let hubsBefore: Set<VoiceHub>;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  root = mkdtempSync(join(tmpdir(), "engine-external-off-"));
  home = join(root, "home");
  dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  // What discovery would find: a git project and a Claude Code session store in HOME.
  const shop = join(home, "code", "shop");
  mkdirSync(join(shop, ".git"), { recursive: true });
  const store = join(home, ".claude", "projects", "-code-shop");
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, "users-session.jsonl"), `${JSON.stringify({ type: "user", cwd: shop, sessionId: "users-session" })}\n`);
  const bin = join(root, "bin");
  mkdirSync(bin);
  process.env.HOME = home;
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.AGENTIC_EXTERNAL_AGENTS; // the default: no switch at all
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "llm";
  process.env.EMBEDDING_PROVIDER = "none";
  process.env.AGENTIC_VOICE = "1";
  process.env.AGENTIC_VOICE_PREWARM = "0";
  process.env.AGENTIC_VOICE_WORKER_CMD = JSON.stringify(["python3", FAKE_WORKER, "--fake"]);
  process.env.AGENTIC_VOICE_IDLE_MS = "0";
  // A working `claude` is installed: only the switch keeps it from being used.
  process.env.AGENTIC_CLAUDE_BIN = fakeClaudeBinary(bin);
  hubsBefore = new Set(liveVoiceHubs);
  const { startDaemon } = await import("./index.js");
  server = startDaemon(0, undefined, undefined, null, { brainModel });
  PORT = server.port!;
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await server?.stop(true);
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

async function open(path: string): Promise<{ ws: WebSocket; frames: string[] }> {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}${path}`, { headers: { Origin: ORIGIN }, protocols: [token] });
  ws.binaryType = "arraybuffer";
  const frames: string[] = [];
  ws.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data === "string") frames.push(e.data);
  });
  await new Promise<void>((res, rej) => {
    ws.addEventListener("open", () => res());
    ws.addEventListener("error", () => rej(new Error(`ws error on ${path}`)));
  });
  return { ws, frames };
}

function upgradeHeaders(extra: Record<string, string>): Record<string, string> {
  return {
    Upgrade: "websocket",
    Connection: "Upgrade",
    "Sec-WebSocket-Key": Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64"),
    "Sec-WebSocket-Version": "13",
    ...extra,
  };
}

/** Every file the fake `claude` would leave in the folder it was started in. */
function claudeRecords(): string[] {
  return readdirSync(root, { recursive: true, encoding: "utf8" }).filter((p) => p.endsWith("fake-claude-record.json"));
}

/** What the feature would have written into the data dir. */
function externalAgentFiles(): string[] {
  const out: string[] = [];
  if (existsSync(join(dataDir, "claude-workspace"))) out.push("claude-workspace");
  if (existsSync(join(dataDir, PROJECTS_FILENAME))) out.push(PROJECTS_FILENAME);
  if (existsSync(join(dataDir, "run"))) {
    for (const f of readdirSync(join(dataDir, "run"))) if (f.startsWith("cc-approve")) out.push(`run/${f}`);
  }
  return out;
}

test("off by default: the brain is offered no external-agent tools, and a call to one runs nothing", async () => {
  const session = await open("/");
  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "run the tests in shop", client_session_id: "typed" }));
  await until(() => (session.frames.some((f) => f.includes("Nothing to hand over.")) ? true : undefined), "typed reply");
  session.ws.close();

  const offered = requests[0]!.tools?.map((t) => t.name) ?? [];
  for (const name of EXTERNAL_TOOLS) expect(offered).not.toContain(name);
  // The rest of Engine's own tools are still there (voice is on, so end_conversation too).
  expect(offered).toEqual(expect.arrayContaining(["rituals_set", "end_conversation"]));
  // Each attempted call was refused (no plane handles it).
  const toolMsg = requests[1]!.messages.find((m) => m.role === "tool");
  const results = toolMsg && "results" in toolMsg ? toolMsg.results : [];
  expect(results.map((r) => r.name)).toEqual([PROJECTS_LIST_TOOL, CLAUDE_CODE_TOOL, OPEN_PROJECT_TOOL]);
  for (const r of results) expect(JSON.parse(r.content)).toMatchObject({ ok: false });

  expect(claudeRecords()).toEqual([]);
  expect(externalAgentFiles()).toEqual([]);
});

test("off by default: /bridge is not there, even with a valid token, with or without an Origin", async () => {
  const noOrigin = await fetch(`http://127.0.0.1:${PORT}/bridge`, { headers: upgradeHeaders({ "Sec-WebSocket-Protocol": token }) });
  expect(noOrigin.status).toBe(404);
  const withOrigin = await fetch(`http://127.0.0.1:${PORT}/bridge`, { headers: upgradeHeaders({ Origin: ORIGIN, "Sec-WebSocket-Protocol": token }) });
  expect(withOrigin.status).toBe(404);
});

test("off by default: a voice socket that asks for Claude Code is told it is not available, and no claude starts", async () => {
  const voice = await open("/voice");
  const messages = (): ServerMessage[] => voice.frames.map((f) => parseServerMessage(f)).filter((m): m is ServerMessage => m !== undefined);
  const find = <T extends ServerMessage["type"]>(type: T, pred: (m: Extract<ServerMessage, { type: T }>) => boolean = () => true) =>
    until(() => messages().find((m) => m.type === type && pred(m as Extract<ServerMessage, { type: T }>)) as Extract<ServerMessage, { type: T }> | undefined, type);
  const mic = (amplitude: number, secs: number) => {
    for (let i = 0; i < Math.round(secs * 10); i++) voice.ws.send(new Int16Array(1600).fill(amplitude));
  };

  voice.ws.send(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
  await find("voice_state", (m) => m.state === "listening");
  voice.ws.send(JSON.stringify({ type: "voice_target", target: "claude_code" }));
  await find("bridge_status", (m) => m.target === "claude_code" && !m.connected);

  mic(5000, 1.0);
  mic(0, 0.5);
  const err = await find("voice_error", (m) => m.code === "bridge_not_connected");
  expect(err.message).toBe("Claude Code could not be reached.");
  expect(messages().some((m) => m.type === "user_turn")).toBe(false); // not sent to the brain either

  voice.ws.send(JSON.stringify({ type: "voice_stop" }));
  await find("voice_state", (m) => m.state === "idle");
  voice.ws.close();

  expect(claudeRecords()).toEqual([]);
  expect(externalAgentFiles()).toEqual([]);
}, 20_000);

test("off by default: stop() leaves no server, voice hub, worker or approval socket behind", async () => {
  const hub = await until(() => [...liveVoiceHubs].find((h) => !hubsBefore.has(h)), "the daemon's voice hub");
  const workerPid = hub.stats().workerPid;
  const s = server!;
  server = undefined;
  await s.stop(true);

  expect([...liveVoiceHubs].filter((h) => !hubsBefore.has(h))).toEqual([]);
  if (workerPid !== undefined) {
    const pid = workerPid;
    await until(() => {
      try {
        process.kill(pid, 0);
        return undefined;
      } catch {
        return true;
      }
    }, "the voice worker exited");
  }
  await expect(fetch(`http://127.0.0.1:${PORT}/settings`)).rejects.toThrow();
  expect(existsSync(join(dataDir, "run"))).toBe(false); // the approval host never listened
  expect(claudeRecords()).toEqual([]);
  expect(externalAgentFiles()).toEqual([]);
});

test("the switch: externalAgents false wins over AGENTIC_EXTERNAL_AGENTS=1", async () => {
  process.env.AGENTIC_EXTERNAL_AGENTS = "1";
  const { startDaemon } = await import("./index.js");
  const other = startDaemon(0, undefined, undefined, null, { brainModel, externalAgents: false });
  try {
    const res = await fetch(`http://127.0.0.1:${other.port}/bridge`, { headers: upgradeHeaders({ "Sec-WebSocket-Protocol": token }) });
    expect(res.status).toBe(404);
  } finally {
    await other.stop(true);
    delete process.env.AGENTIC_EXTERNAL_AGENTS;
  }
});

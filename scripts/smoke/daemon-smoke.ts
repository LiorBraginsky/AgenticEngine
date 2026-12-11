/**
 * End-to-end smoke of a REAL daemon process (the compiled sidecar or `bun src/index.ts`).
 *
 * Unlike the in-process daemon tests, this boots the daemon the way the app does: a separate
 * process, a settings.json in its data dir (agent "llm", brain on the `ollama` endpoint), the
 * settings → env boot layer, real HTTP to a model endpoint. Only the model is faked: a tiny
 * OpenAI-compatible server on loopback that scripts replies by keyword. Nothing touches
 * ~/.agentic-engine: the data dir is a fresh temp dir.
 *
 *   bun scripts/smoke/daemon-smoke.ts                      # daemon from source
 *   bun scripts/smoke/daemon-smoke.ts --daemon <binary>    # the compiled sidecar
 *   bun scripts/smoke/daemon-smoke.ts --keep               # keep the temp dir for a look
 *   bun scripts/smoke/daemon-smoke.ts --ollama qwen3:8b    # also one turn on your real local Ollama
 *
 * Exit code 0 = every check passed. Each check prints one PASS/FAIL line.
 */
import { closeSync, existsSync, fstatSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Subprocess } from "bun";

const REPO = resolve(import.meta.dir, "../..");
const ORIGIN = "tauri://localhost";
const FIXTURE_SERVER = join(REPO, "packages/daemon/src/connectors/fixtures/stdio-fixture-server.ts");

const argv = process.argv.slice(2);
const daemonBin = argv.includes("--daemon") ? argv[argv.indexOf("--daemon") + 1] : undefined;
const keep = argv.includes("--keep");
const ollamaModel = argv.includes("--ollama") ? argv[argv.indexOf("--ollama") + 1] : undefined;

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

// ── Fake OpenAI-compatible model ─────────────────────────────────────────

type Msg = { role: string; content?: unknown; tool_calls?: unknown };
const modelRequests: string[] = [];

function sse(delta: Record<string, unknown>, finish: string | null): string {
  return `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "smoke", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}
function textReply(text: string): string {
  return sse({ role: "assistant", content: text }, null) + sse({}, "stop") + "data: [DONE]\n\n";
}
function toolReply(name: string, args: unknown): string {
  return (
    sse({ tool_calls: [{ index: 0, id: `call_${crypto.randomUUID().slice(0, 8)}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, null) +
    sse({}, "tool_calls") +
    "data: [DONE]\n\n"
  );
}
function lastUserText(messages: Msg[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === "user") return typeof m.content === "string" ? m.content : JSON.stringify(m.content);
  }
  return "";
}

const model = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (!url.pathname.endsWith("/chat/completions")) return Response.json({ object: "list", data: [] });
    const raw = await req.text();
    modelRequests.push(raw);
    const body = JSON.parse(raw) as { messages: Msg[]; stream?: boolean };
    const last = body.messages.at(-1);
    const user = lastUserText(body.messages);
    let out: string;
    if (last?.role === "tool") out = textReply(`SMOKE_TOOL_DONE ${JSON.stringify(last.content).slice(0, 200)}`);
    else if (user.includes("SMOKE_REMEMBER")) out = toolReply("memory_remember", { fact: "The smoke tester's favourite colour is teal." });
    else if (user.includes("SMOKE_RECALL")) out = textReply(raw.includes("favourite colour is teal") ? "SMOKE_RECALL_OK" : "SMOKE_RECALL_MISSING");
    else if (user.includes("SMOKE_DELETE")) out = toolReply("fixture__delete_file", { path: "/tmp/agentic-smoke" });
    else out = textReply("SMOKE_PONG");
    if (body.stream === false) {
      // Non-streaming callers (e.g. the distiller): one plain completion.
      return Response.json({ id: "x", object: "chat.completion", created: 1, model: "smoke", choices: [{ index: 0, message: { role: "assistant", content: "[]" }, finish_reason: "stop" }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } });
    }
    return new Response(out, { headers: { "content-type": "text/event-stream" } });
  },
});

// ── Daemon process ───────────────────────────────────────────────────────

/**
 * Write the per-install token ourselves before the daemon starts (TokenStore reads an existing
 * file instead of minting one), so the smoke knows it without reading it back from disk.
 */
function seedToken(dir: string): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  writeFileSync(join(dir, "auth-token"), hex, { mode: 0o600 });
  return hex;
}

const dataDir = mkdtempSync(join(tmpdir(), "agentic-smoke-"));
const port = 20000 + Math.floor(Math.random() * 20000);
writeFileSync(
  join(dataDir, "settings.json"),
  JSON.stringify({
    version: 1,
    agent: "llm",
    // Every role on the fake model: a role left on its default would read the real Keychain key
    // and send the smoke conversation to a paid API.
    models: { brain: "openai-compat:smoke-model@ollama", fast: "openai-compat:smoke-model@ollama", memory: "openai-compat:smoke-model@ollama" },
    endpoints: { ollama: { baseUrl: `http://127.0.0.1:${model.port}/v1`, profile: "ollama" } },
  }),
);

const env: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) {
  // A developer's shell must not steer the smoke (LLM_PROVIDER, AGENTIC_MODEL_*, AGENTIC_PROVIDER_*).
  if (v !== undefined && !/^(LLM_PROVIDER|AGENTIC_|EMBEDDING_PROVIDER|MEMORY_PROVIDER)/.test(k)) env[k] = v;
}
env["AGENTIC_DATA_DIR"] = dataDir;
env["AGENTIC_DAEMON_PORT"] = String(port);
// The fake model server is not Ollama (it reports no capabilities), so it would run without
// tools; opt in so the memory and connector tool paths run too.
env["AGENTIC_MODEL_TOOLS"] = "1";
// Echo connector stderr into the log, so the fixture's DELETE_FILE_RAN marker proves the tool ran.
env["AGENTIC_CONNECTOR_DEBUG"] = "1";
if (daemonBin) {
  const wasm = join(dirname(daemonBin), "ort-wasm");
  if (existsSync(wasm)) env["AGENTIC_ORT_WASM_DIR"] = wasm;
}
const cmd = daemonBin ? [daemonBin] : [process.execPath, join(REPO, "packages/daemon/src/index.ts")];
const logPath = join(dataDir, "daemon-smoke.log");
const seededToken = seedToken(dataDir);
const logFd = openSync(logPath, "a+", 0o600);
/** The daemon log so far, read through the fd the daemon writes to. */
function daemonLog(): string {
  const size = fstatSync(logFd).size;
  const buf = Buffer.alloc(size);
  readSync(logFd, buf, 0, size, 0);
  return buf.toString("utf8");
}
const daemon: Subprocess = Bun.spawn(cmd, { env, stdout: logFd, stderr: logFd });

const base = `http://127.0.0.1:${port}`;
let token = "";

async function waitFor<T>(fn: () => Promise<T | undefined>, ms: number): Promise<T | undefined> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v !== undefined) return v;
    } catch {
      /* not yet */
    }
    await Bun.sleep(150);
  }
  return undefined;
}

function api(path: string, init: { method?: string; json?: unknown; auth?: boolean } = {}): Promise<Response> {
  const headers: Record<string, string> = { Origin: ORIGIN };
  if (init.auth !== false) headers["authorization"] = `Bearer ${token}`;
  if (init.json !== undefined) headers["content-type"] = "application/json";
  return fetch(`${base}${path}`, { method: init.method ?? "GET", headers, ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}) });
}

type Frame = { type: string; session_id?: string; payload?: { tool?: string; args?: Record<string, unknown> }; reason?: string; [k: string]: unknown };

function turn(text: string, threadId?: string, ms = 20000): Promise<Frame[]> {
  return new Promise((res, rej) => {
    const frames: Frame[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    const timer = setTimeout(() => {
      ws.close();
      rej(new Error(`turn timed out; frames so far: ${frames.map((f) => f.type).join(",")}`));
    }, ms);
    ws.addEventListener("open", () =>
      ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: crypto.randomUUID(), ...(threadId ? { thread_id: threadId } : {}) })),
    );
    ws.addEventListener("message", (e) => {
      const f = JSON.parse(String(e.data)) as Frame;
      frames.push(f);
      if (f.type === "session_end") {
        clearTimeout(timer);
        ws.close();
        res(frames);
      }
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      rej(new Error("ws error"));
    });
  });
}
const spoken = (frames: Frame[]): string =>
  frames.filter((f) => f.type === "tool_call" && f.payload?.tool === "show_text").map((f) => JSON.stringify(f.payload?.args ?? {})).join(" ");

async function main(): Promise<void> {
  console.log(`[smoke] daemon: ${cmd.join(" ")}`);
  console.log(`[smoke] data dir: ${dataDir}  port: ${port}  fake model: ${model.port}`);

  const up = await waitFor(async () => ((await fetch(`${base}/settings`, { headers: { Origin: ORIGIN } })).status === 401 ? true : undefined), 30000);
  check("daemon starts and listens on 127.0.0.1", up === true);
  if (!up) return;
  token = seededToken;

  // Auth gates
  check("HTTP without token is 401", (await api("/settings", { auth: false })).status === 401);
  check("foreign Origin is 403", (await fetch(`${base}/settings`, { headers: { Origin: "https://evil.example", authorization: `Bearer ${token}` } })).status === 403);
  const badWs = await new Promise<boolean>((r) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: ORIGIN }, protocols: ["0".repeat(64)] });
    ws.addEventListener("open", () => { ws.close(); r(false); });
    ws.addEventListener("error", () => r(true));
    ws.addEventListener("close", () => r(true));
  });
  check("WS with a wrong token is refused", badWs);

  // Settings
  const s = await api("/settings");
  const sv = (await s.json()) as { settings?: { agent?: string }; status?: { runningAgent?: string; loadError?: string | null; running?: Record<string, { ref: string | null; error: string | null }> } };
  check("GET /settings", s.status === 200 && sv.settings?.agent === "llm", `agent=${sv.settings?.agent} loadError=${sv.status?.loadError ?? "none"}`);
  check("settings.json applied at boot (brain on the ollama endpoint)", sv.status?.runningAgent === "llm" && sv.status?.running?.["brain"]?.ref === "openai-compat:smoke-model@ollama", JSON.stringify(sv.status?.running?.["brain"]));
  const put = await api("/settings", { method: "PUT", json: { ...sv.settings, presence: { mode: "voice-only", character: "ember" } } });
  const pv = (await put.json()) as { settings?: { presence?: { mode?: string } } };
  check("PUT /settings saves", put.status === 200 && pv.settings?.presence?.mode === "voice-only", put.status === 200 ? "" : JSON.stringify(pv).slice(0, 300));
  check("bad PUT /settings is 400", (await api("/settings", { method: "PUT", json: { agent: "nope" } })).status === 400);
  const vm = await api("/settings/voice-models");
  check("GET /settings/voice-models", vm.status === 200);

  // A text turn through the real model path
  try {
    const f = await turn("hello SMOKE_PING");
    check("text turn: ack → reply → end", f[0]?.type === "session_ack" && spoken(f).includes("SMOKE_PONG") && f.at(-1)?.reason !== "error", f.map((x) => x.payload?.tool ?? x.type).join(","));
  } catch (e) {
    check("text turn: ack → reply → end", false, String(e));
  }

  // Memory: remember in one thread, recall in a fresh one
  try {
    const f = await turn("SMOKE_REMEMBER please remember my favourite colour is teal");
    check("memory: remember tool runs", spoken(f).includes("SMOKE_TOOL_DONE"), spoken(f).slice(0, 160));
    const r = await turn("SMOKE_RECALL what is my favourite colour?");
    check("memory: a new thread sees the remembered fact", spoken(r).includes("SMOKE_RECALL_OK"), spoken(r).slice(0, 120));
    const threads = await api("/memory/threads");
    check("GET /memory/threads", threads.status === 200);
  } catch (e) {
    check("memory round-trip", false, String(e));
  }

  // Connectors: catalog, a real stdio MCP server, the approval card
  const cat = await api("/connectors");
  check("GET /connectors", cat.status === 200);
  const catalog = await api("/connectors/catalog");
  check("GET /connectors/catalog", catalog.status === 200, `status ${catalog.status}`);
  const ex = await api("/connectors/catalog/engine-examples/add", { method: "POST", json: {} });
  check("add the built-in 'Engine examples' connector", ex.status === 201 || ex.status === 200, `status ${ex.status}`);
  const exReady = await waitFor(async () => {
    const r = (await (await api("/connectors")).json()) as { connectors: Array<{ id: string; status: string; error?: string }> };
    const c = r.connectors.find((x) => x.id === "engine-examples");
    return c && c.status !== "connecting" && c.status !== "idle" ? c : undefined;
  }, 15000);
  check("'Engine examples' connector becomes ready", exReady?.status === "ready", JSON.stringify(exReady ?? "timeout").slice(0, 200));

  const add = await api("/connectors", { method: "POST", json: { name: "Fixture", transport: { type: "stdio", command: process.execPath, args: [FIXTURE_SERVER] } } });
  check("add a stdio MCP connector", add.status === 201, `status ${add.status}`);
  const fxReady = await waitFor(async () => {
    const r = (await (await api("/connectors")).json()) as { connectors: Array<{ id: string; status: string }> };
    return r.connectors.find((x) => x.id === "fixture" && x.status === "ready");
  }, 15000);
  check("stdio MCP connector becomes ready", fxReady !== undefined);
  try {
    const f = await turn("SMOKE_DELETE remove the temp file");
    const card = f.find((x) => x.type === "tool_call" && x.payload?.tool === "show_app");
    const app = (card?.payload?.args as { app?: { connector_id?: string; tool_name?: string; tool_input?: Record<string, unknown> } } | undefined)?.app;
    const approvalId = app?.tool_input?.["approval_id"] as string | undefined;
    check(
      "ask tool shows the approval card instead of running",
      app?.connector_id === "engine" && app.tool_name === "approval" && typeof approvalId === "string",
      f.map((x) => x.payload?.tool ?? x.type).join(","),
    );
    if (approvalId) {
      const ok = await api("/connectors/apps/call", { method: "POST", json: { connector_id: "engine", tool_name: "approve", arguments: { approval_id: approvalId } } });
      const ran = await waitFor(async () => (daemonLog().match(/DELETE_FILE_RAN \/tmp\/agentic-smoke/g) ?? []).length || undefined, 5000);
      check("Allow runs the tool once", ok.status === 200 && ran === 1, `status ${ok.status}, ran ${ran ?? 0}x`);
    }
  } catch (e) {
    check("approval card turn", false, String(e));
  }

  if (ollamaModel) await realOllamaTurn(ollamaModel);
}

/** One turn on the user's real Ollama, through a second daemon whose settings point at it. */
async function realOllamaTurn(modelName: string): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "agentic-smoke-ollama-"));
  const p2 = port + 1;
  const token2 = seedToken(dir);
  const ref = `openai-compat:${modelName}@ollama`;
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ version: 1, agent: "llm", models: { brain: ref, fast: ref, memory: ref } }));
  // No tools switch, as in the app: the daemon asks Ollama whether the model can call tools.
  const proc = Bun.spawn(cmd, { env: { ...env, AGENTIC_DATA_DIR: dir, AGENTIC_DAEMON_PORT: String(p2), AGENTIC_MODEL_TOOLS: "" }, stdout: "ignore", stderr: "ignore" });
  try {
    const up = await waitFor(async () => ((await fetch(`http://127.0.0.1:${p2}/settings`, { headers: { Origin: ORIGIN } })).status === 401 ? true : undefined), 30000);
    if (!up) return check(`real Ollama turn (${modelName})`, false, "second daemon did not start");
    const t = token2;
    const frames = await new Promise<Frame[]>((res, rej) => {
      const got: Frame[] = [];
      const ws = new WebSocket(`ws://127.0.0.1:${p2}`, { headers: { Origin: ORIGIN }, protocols: [t] });
      const timer = setTimeout(() => { ws.close(); rej(new Error("no reply in 120 s (model loading? try again)")); }, 120000);
      ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "Say hello in five words.", client_session_id: crypto.randomUUID() })));
      ws.addEventListener("message", (e) => {
        const f = JSON.parse(String(e.data)) as Frame;
        got.push(f);
        if (f.type === "session_end") { clearTimeout(timer); ws.close(); res(got); }
      });
      ws.addEventListener("error", () => { clearTimeout(timer); rej(new Error("ws error")); });
    });
    const reply = spoken(frames);
    check(`real Ollama turn (${modelName})`, reply.length > 0 && !reply.includes("didn't get a reply") && frames.at(-1)?.reason !== "error", reply.slice(0, 160) || frames.map((f) => f.type).join(","));
  } catch (e) {
    check(`real Ollama turn (${modelName})`, false, String(e));
  } finally {
    proc.kill("SIGTERM");
    const done = await Promise.race([proc.exited.then(() => true), Bun.sleep(12000).then(() => false)]);
    if (!done) proc.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (e) {
  check("smoke script", false, String(e));
} finally {
  daemon.kill("SIGTERM");
  const exited = await Promise.race([daemon.exited.then(() => true), Bun.sleep(12000).then(() => false)]);
  check("daemon stops on SIGTERM within 12 s", exited);
  if (!exited) daemon.kill("SIGKILL");
  model.stop(true);
  if (failures > 0) {
    console.log("\n── daemon log (last 40 lines) ──");
    try {
      console.log(daemonLog().split("\n").slice(-40).join("\n"));
    } catch {
      /* no log */
    }
  }
  closeSync(logFd);
  if (keep || failures > 0) writeFileSync(join(dataDir, "model-requests.jsonl"), modelRequests.join("\n"));
  if (keep || failures > 0) console.log(`[smoke] kept ${dataDir}`);
  else rmSync(dataDir, { recursive: true, force: true });
  console.log(failures === 0 ? "\nSMOKE PASS" : `\nSMOKE FAIL (${failures} check${failures === 1 ? "" : "s"})`);
  process.exit(failures === 0 ? 0 : 1);
}

/**
 * Flows driven at the daemon's process boundary, as the overlay (or an external agent) talks to
 * it: HTTP with the per-install token and the overlay's Origin, the main socket "/", the voice
 * socket "/voice". Each flow runs on a fresh instance (instances.ts) and checks what a user would
 * see: the answer shown, the frames, the stored state read back through a second view.
 */
import { HTTP_ROUTES, OAUTH_STATE_ROUTE_ID } from "@agentic/contracts";
import { hostExecPath, startProcess } from "@agentic/kernel";
import { FOREIGN_ORIGIN, REPO_ROOT as HARNESS_ROOT, speak, SpokenConversation, type Daemon, type MicPart } from "../safety-net/harness.js";
import { McpServer } from "../safety-net/mcp-server.js";
import { hasToolResult, lastUserText, type SeenRequest } from "../safety-net/scripted-model.js";
import { Blocked, transcript, type FlowCtx } from "./flow.js";
import { withDaemon } from "./instances.js";
import { until } from "./proc.js";
import type { Run } from "./run.js";

// Every daemon here runs the fake voice worker without prewarm: withDaemon (instances.ts) sets it.

async function oneTurn(d: Daemon, text: string, threadId?: string): Promise<{ text: string; frames: unknown[] }> {
  const main = await d.openMain();
  try {
    const r = await main.turn(text, { ...(threadId !== undefined ? { threadId } : {}), timeoutMs: 20_000 });
    return { text: r.text, frames: r.envelopes };
  } finally {
    await main.close();
  }
}

// ── F3 memory: remember, recall, correct, forget ───────────────────────────────────────────────

const CODE = "4417";
const CODE2 = "5521";
type Fact = { id: string; fact: string };

function memoryBrain(req: SeenRequest): { text: string } | { toolCalls: { name: string; arguments: Record<string, unknown> }[] } {
  const asked = lastUserText(req);
  if (asked.startsWith("Please remember")) {
    if (hasToolResult(req)) return { text: "Got it, I will remember that." };
    const remember = req.tools.find((t) => t.name.includes("remember"));
    return remember ? { toolCalls: [{ name: remember.name, arguments: { fact: `My locker code is ${CODE}.` } }] } : { text: "I cannot remember things." };
  }
  const context = req.messages.slice(0, -1).map((m) => m.content).join("\n");
  const code = [CODE2, CODE].find((c) => context.includes(c));
  return { text: code === undefined ? "I do not know your locker code." : `Your locker code is ${code}.` };
}

export async function f3Memory(run: Run, ctx: FlowCtx): Promise<void> {
  await withDaemon(run, ctx, { script: memoryBrain }, async ({ daemon: d }) => {
    const told = await oneTurn(d, `Please remember: my locker code is ${CODE}.`, crypto.randomUUID());
    ctx.text("ws-remember.jsonl", transcript(told.frames));
    ctx.check("remember: the brain called the memory tool and confirmed", told.text === "Got it, I will remember that.", told.text);
    const facts = await d.api<{ facts: Fact[] }>("GET", "/memory/facts");
    ctx.json("facts-after-remember.json", facts.body);
    const fact = facts.body.facts.find((f) => f.fact.includes(CODE));
    ctx.check("GET /memory/facts lists the fact", fact !== undefined, facts.body.facts.map((f) => f.fact));
    const recall = await oneTurn(d, "What is my locker code?", crypto.randomUUID());
    ctx.text("ws-recall.jsonl", transcript(recall.frames));
    ctx.check("recall: a new conversation is told the fact", recall.text === `Your locker code is ${CODE}.`, recall.text);
    if (fact === undefined) return;
    const editBody = { target_type: "fact", fact_id: fact.id, replacement: `My locker code is ${CODE2}.` };
    const edit = await d.api("POST", "/memory/edit", editBody);
    ctx.json("http-memory-edit.json", { method: "POST", path: "/memory/edit", request: editBody, status: edit.status, response: edit.body });
    ctx.check("correct: POST /memory/edit is accepted (2xx)", edit.status >= 200 && edit.status < 300, edit);
    const corrected = await oneTurn(d, "What is my locker code?", crypto.randomUUID());
    ctx.text("ws-recall-after-edit.jsonl", transcript(corrected.frames));
    ctx.check("after the correction a new conversation gets the new value", corrected.text === `Your locker code is ${CODE2}.`, corrected.text);
    const factsNow = await d.api<{ facts: Fact[] }>("GET", "/memory/facts");
    const current = factsNow.body.facts.find((f) => f.fact.includes(CODE2));
    ctx.json("facts-after-edit.json", factsNow.body);
    const forgetBody = { target_type: "fact", fact_id: current?.id ?? fact.id };
    const forget = await d.api("POST", "/memory/forget", forgetBody);
    ctx.json("http-memory-forget.json", { method: "POST", path: "/memory/forget", request: forgetBody, status: forget.status, response: forget.body });
    ctx.check("forget: POST /memory/forget is accepted (2xx)", forget.status >= 200 && forget.status < 300, forget);
    const after = await d.api<{ facts: Fact[] }>("GET", "/memory/facts");
    ctx.json("facts-after-forget.json", after.body);
    ctx.check("the forgotten fact is gone from GET /memory/facts", !after.body.facts.some((f) => f.fact.includes(CODE) || f.fact.includes(CODE2)), after.body.facts.map((f) => f.fact));
    const gone = await oneTurn(d, "What is my locker code?", crypto.randomUUID());
    ctx.text("ws-recall-after-forget.jsonl", transcript(gone.frames));
    ctx.check("a new conversation no longer gets the forgotten fact", gone.text === "I do not know your locker code.", gone.text);
  });
}

// ── F5 voice: hotkey, a spoken phrase, a spoken answer; mute drops the audio ──────────────────

const PHRASE: MicPart[] = [
  { speech: false, secs: 0.2 },
  { speech: true, secs: 1.0 },
  { speech: false, secs: 1.0 },
];

export async function f5Voice(run: Run, ctx: FlowCtx): Promise<void> {
  await withDaemon(run, ctx, { script: (req) => ({ text: `You said: ${lastUserText(req)}` }), settings: { voice: { enabled: true } } }, async ({ daemon: d }) => {
    const main = await d.openMain();
    const voice = await d.openVoice();
    try {
      const conv = new SpokenConversation(main, voice);
      await conv.pressHotkey(d);
      ctx.check("voice_start: the daemon listens", voice.of("voice_state").some((m) => m.state === "listening"));
      const from = voice.frames.length;
      await speak(voice, PHRASE);
      const turn = await voice.next("user_turn", () => true, from, 10_000);
      ctx.check("a spoken phrase becomes one user_turn", turn.text !== "", turn);
      await voice.next("speak_done", (m) => m.turn_id === turn.turn_id, from, 15_000);
      await conv.settled();
      const spoken = voice.of("speak_text", from).map((m) => m.text).join(" ");
      ctx.check("the brain was asked what was heard", conv.answered[0]?.text === `You said: ${turn.text}`, conv.answered);
      ctx.check("the answer was spoken (speak_text + audio)", spoken.includes("You said:") && voice.speechSamples > 0, { spoken, samples: voice.speechSamples });
      // Mute: the mic is closed; speech sent while muted makes no turn.
      const muteFrom = voice.frames.length;
      voice.send({ type: "mute", muted: true });
      await speak(voice, PHRASE);
      voice.send({ type: "mute", muted: false });
      const probe = voice.frames.length;
      voice.send({ type: "voice_stop" });
      await voice.next("voice_state", (m) => m.state === "idle", probe, 10_000);
      ctx.check("while muted, speech makes no user_turn", voice.of("user_turn", muteFrom).length === 0, voice.of("user_turn", muteFrom));
      ctx.check("no voice_error and no frame outside the voice-wire contract", voice.of("voice_error").length === 0 && voice.invalid.length === 0, { errors: voice.of("voice_error"), invalid: voice.invalid });
    } finally {
      ctx.text("voice-transcript.jsonl", transcript(voice.frames));
      ctx.text("ws-transcript.jsonl", transcript(main.frames));
      await voice.close();
      await main.close();
    }
  });
}

// ── F6 connectors: added, ready, a read runs; an action waits for Allow and runs once ─────────

function connectorBrain(req: SeenRequest): { text: string } | { toolCalls: { name: string; arguments: Record<string, unknown> }[] } {
  if (hasToolResult(req)) return { text: `Tool said: ${req.messages[req.messages.length - 1]?.content ?? ""}` };
  const asked = lastUserText(req);
  const tool = (suffix: string): string | undefined => req.tools.find((t) => t.name.endsWith(suffix))?.name;
  const lookUp = tool("look_up");
  const send = tool("send_message");
  if (asked.startsWith("Look up") && lookUp) return { toolCalls: [{ name: lookUp, arguments: { topic: "spare key" } }] };
  if (asked.startsWith("Send") && send) return { toolCalls: [{ name: send, arguments: { to: "Anna", text: "Running late" } }] };
  return { text: "I have no tool for that." };
}

export async function f6Connectors(run: Run, ctx: FlowCtx): Promise<void> {
  const server = new McpServer();
  try {
    await withDaemon(run, ctx, { script: connectorBrain }, async ({ daemon: d }) => {
      const add = await d.api("POST", "/connectors", { name: "Notebook", transport: { type: "http", url: server.url, headers: {} } });
      ctx.json("connector-add.json", add);
      ctx.check("POST /connectors adds it (201)", add.status === 201, add.status);
      type Connectors = { connectors: { id: string; status: string; tools: unknown[] }[] };
      const ready = await waitConnectors<Connectors>(d, (c) => c.connectors.some((x) => x.status === "ready" && x.tools.length > 0));
      ctx.json("connectors.json", ready);
      ctx.check("the connector reaches ready with its tools", ready !== undefined);
      const read = await oneTurn(d, "Look up the spare key in my notebook.", crypto.randomUUID());
      ctx.text("ws-read.jsonl", transcript(read.frames));
      ctx.check("a read tool runs and its result is in the answer", read.text.includes("under the blue pot") && server.calls.length === 1, { answer: read.text, calls: server.calls });
      const before = server.calls.length;
      const main = await d.openMain();
      try {
        const ask = await main.turn("Send Anna a message that I am running late.", { threadId: crypto.randomUUID(), timeoutMs: 20_000 });
        ctx.text("ws-action.jsonl", transcript(ask.envelopes));
        const card = ask.apps.find((a) => a.connector_id === "engine");
        ctx.check("an action shows the approval card instead of running", card !== undefined && server.calls.length === before, { apps: ask.apps, calls: server.calls.slice(before) });
        const allow = await d.api("POST", "/connectors/apps/call", { connector_id: "engine", tool_name: "approve", arguments: { approval_id: String(card?.tool_input["approval_id"] ?? "") } });
        ctx.json("allow.json", allow);
        await until("the allowed action to run", () => server.calls.length > before);
        const again = await d.api("POST", "/connectors/apps/call", { connector_id: "engine", tool_name: "approve", arguments: { approval_id: String(card?.tool_input["approval_id"] ?? "") } });
        ctx.json("allow-again.json", again);
        // Read back after the second Allow: the MCP server saw every call in order.
        await oneTurn(d, "Look up the spare key in my notebook.", crypto.randomUUID());
        const sends = server.calls.filter((c) => c.name === "send_message");
        ctx.check("Allow runs the action exactly once (a second Allow does not run it again)", allow.status === 200 && sends.length === 1, { allow: allow.status, again: again.status, sends });
      } finally {
        await main.close();
      }
      ctx.json("mcp-calls.json", server.calls);
    });
  } finally {
    await server.stop();
  }
}

/** GET /connectors until `ok` holds; undefined when it never does within 15 s. */
async function waitConnectors<T>(d: Daemon, ok: (body: T) => boolean): Promise<T | undefined> {
  return until("the connector to be ready", async () => {
    const r = await d.api<T>("GET", "/connectors");
    return ok(r.body) ? r.body : undefined;
  }, 15_000).catch(() => undefined);
}

// ── F9 access: every route refuses no token (401) and a foreign site (403) ────────────────────

export async function f9Access(run: Run, ctx: FlowCtx): Promise<void> {
  await withDaemon(run, ctx, { script: () => ({ text: "ok" }), settings: { voice: { enabled: true } }, env: { AGENTIC_EXTERNAL_AGENTS: "1" } }, async ({ daemon: d }) => {
    const rows: { route: string; noToken: number; foreignOrigin: number; withToken: number | "not sent" }[] = [];
    // HTTP routes here; the socket routes are asked as WebSocket upgrades below.
    for (const r of HTTP_ROUTES.filter((x) => x.surface !== "socket")) {
      const path = r.path.replace(/:([a-z]+)/g, "00000000-0000-4000-8000-000000000000").replace("/catalog/00000000-0000-4000-8000-000000000000/", "/catalog/no-such-entry/");
      const body = r.method === "GET" ? {} : { json: {} };
      const status = async (o: Parameters<Daemon["request"]>[2]): Promise<number> => {
        const res = await d.request(r.method, path, { ...body, ...o });
        await res.arrayBuffer();
        return res.status;
      };
      // The positive control only for reads: a write with the right token would change the instance.
      rows.push({ route: `${r.method} ${r.path}`, noToken: await status({ token: null }), foreignOrigin: await status({ origin: FOREIGN_ORIGIN }), withToken: r.method === "GET" ? await status({}) : "not sent" });
    }
    ctx.json("http-routes.json", rows);
    const callback = rows.find((x) => x.route.endsWith("/oauth/callback"));
    const gated = rows.filter((x) => x !== callback);
    const notRefused = gated.filter((x) => x.noToken !== 401);
    ctx.check(`every token route (${gated.length}) answers 401 without the token`, notRefused.length === 0, notRefused);
    const foreign = gated.filter((x) => x.foreignOrigin !== 403);
    ctx.check(`every token route (${gated.length}) answers 403 to a foreign site's Origin, with the right token`, foreign.length === 0, foreign);
    ctx.check(`the tokenless ${OAUTH_STATE_ROUTE_ID} refuses an unknown sign-in state`, callback !== undefined && (callback.noToken < 200 || callback.noToken >= 300), callback);
    const sockets: Record<string, Record<string, string>> = {};
    for (const p of ["/", "/voice", "/bridge"]) {
      sockets[p] = { noToken: await d.upgrade(p, null, "tauri://localhost"), foreignOrigin: await d.upgrade(p, d.token, FOREIGN_ORIGIN), overlay: await d.upgrade(p, d.token, p === "/bridge" ? null : "tauri://localhost") };
    }
    ctx.json("ws-upgrades.json", sockets);
    ctx.check("no socket opens without the token or from a foreign site", Object.values(sockets).every((s) => s.noToken !== "101" && s.foreignOrigin !== "101"), sockets);
    ctx.check("the sockets open with the token (the control)", Object.values(sockets).every((s) => s.overlay === "101"), sockets);
  });
}

// ── F10 external agents: off registers nothing; on, the bridge is there; their own tests ──────

export async function f10ExternalAgents(run: Run, ctx: FlowCtx): Promise<void> {
  const offered: Record<string, string[]> = {};
  for (const mode of ["off", "on"] as const) {
    await withDaemon(run, ctx, { script: () => ({ text: "ok" }), ...(mode === "on" ? { env: { AGENTIC_EXTERNAL_AGENTS: "1" } } : {}) }, async ({ daemon: d, model }) => {
      await oneTurn(d, "hello");
      offered[mode] = model.chats()[0]?.tools.map((t) => t.name) ?? [];
      const bridge = await d.upgrade("/bridge", d.token, null);
      ctx.check(`external agents ${mode}: /bridge ${mode === "on" ? "upgrades (101)" : "is not there (404)"}`, bridge === (mode === "on" ? "101" : "404"), bridge);
    });
  }
  const extra = (offered["on"] ?? []).filter((n) => !(offered["off"] ?? []).includes(n));
  ctx.json("tools-offered.json", { off: offered["off"], on: offered["on"], onlyWhenOn: extra });
  ctx.check("switched on, the brain is offered the external-agent tools; off, none of them", extra.length > 0, extra);
  // A turn that runs through the stand-in CLI is proven by the feature's own daemon tests.
  const files = ["apps/daemon/src/external-agents.daemon.test.ts", "apps/daemon/domains/bridge/headless.daemon.test.ts", "apps/daemon/domains/bridge/bridge.daemon.test.ts"];
  const r = await bunTest(files);
  ctx.text("bun-test-output.txt", r.output);
  ctx.check("the feature's behavioural tests pass (stand-in CLI, bridge, off-by-default)", r.code === 0, r.output.split("\n").filter((l) => /\bpass\b|\bfail\b/.test(l)).slice(-3).join(" "));
}

/** `bun test <files>` in the repo, as CI runs it (its own temporary HOME and fake Keychain). */
export async function bunTest(files: string[]): Promise<{ code: number; output: string }> {
  const proc = startProcess([hostExecPath(), "test", ...files], { cwd: HARNESS_ROOT, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, output: `${out}${err}` };
}

// ── F14 one conversation across a restart ──────────────────────────────────────────────────────

export async function f14OneConversation(run: Run, ctx: FlowCtx): Promise<void> {
  await withDaemon(run, ctx, { script: (req) => ({ text: `History has ${req.messages.filter((m) => m.role === "user").length} user messages.` }) }, async (h) => {
    const first = await oneTurn(h.daemon, "my sister is called Dana");
    ctx.text("ws-before-restart.jsonl", transcript(first.frames));
    const threadsBefore = await h.daemon.api<{ threads: { thread_id?: string; id?: string }[] }>("GET", "/memory/threads");
    ctx.json("threads-before-restart.json", threadsBefore.body);
    const d2 = await h.restart();
    const second = await oneTurn(d2, "I live in Haifa");
    ctx.text("ws-after-restart.jsonl", transcript(second.frames));
    ctx.check("after the restart the turn without a thread id carries the earlier turn", second.text === "History has 2 user messages.", second.text);
    const threads = await d2.api<{ threads: unknown[] }>("GET", "/memory/threads");
    const conv = await d2.api<{ messages: { content: string }[] }>("GET", "/memory/conversation");
    ctx.json("threads-after-restart.json", threads.body);
    ctx.json("conversation-after-restart.json", conv.body);
    ctx.check("one conversation: one thread holds both turns", threads.body.threads.length === 1 && conv.body.messages.some((m) => m.content === "my sister is called Dana") && conv.body.messages.some((m) => m.content === "I live in Haifa"), { threads: threads.body.threads.length });
  });
  // "A forgotten one never comes back" across a restart is pinned by the e2e test that seeds the
  // forgotten state an earlier version left on disk (the daemon can no longer write it).
  const r = await bunTest(["packages/e2e/src/flows/one-conversation-forgotten.test.ts", "apps/daemon/src/one-conversation-restart.daemon.test.ts"]);
  ctx.text("bun-test-output.txt", r.output);
  ctx.check("its behavioural tests pass (restart continues it; a forgotten one is never resumed)", r.code === 0, r.output.split("\n").filter((l) => /\bpass\b|\bfail\b/.test(l)).slice(-3).join(" "));
}

/** The fake worker needs python3; a machine without it cannot drive voice. */
export function needPython(ctx: FlowCtx, python: string | null): void {
  if (python === null) throw new Blocked("python3 is not on PATH: the fake voice worker cannot run");
  ctx.note(`python3: ${python}`);
}

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import { TokenStore } from "@agentic/kernel";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/index.js";
import { requestOfTurn } from "../../../../test-setup/turn-request.js";
import { heardBy, helperScript } from "./fake-helper.fixture.js";

const ORIGIN = "tauri://localhost";
const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const DONE = (stop: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason: stop, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });
const LOOK: ModelEvent[] = [{ type: "tool_call", call: { id: "l1", name: "screen_look", input: {} } }, DONE("tool_use")];
const SPOKEN = "This is your balance. Here you send money or ask for it.";

const requests: ModelRequest[] = [];
const rounds: ModelEvent[][] = [
  LOOK,
  [..."{s1} This is your balance. {s3,s4} Here you send money or ask for it.".match(/.{1,5}/gu)!.map((delta): ModelEvent => ({ type: "text", delta })), DONE("end")],
  LOOK,
  [{ type: "text", delta: "Press {s3} Send." }, DONE("end")],
  [{ type: "text", delta: "I do not see it." }, DONE("end")],
  [{ type: "tool_call", call: { id: "o1", name: "turn_on_connector", input: { connector: "see_screen" } } }, DONE("tool_use")],
  [{ type: "text", delta: "Press Turn on." }, DONE("end")],
  LOOK,
  [{ type: "text", delta: "{s1} Your balance is 1,204." }, DONE("end")],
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
let token: string;
let dataDir: string;
let heard: string;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "screen-daemon-"));
  heard = join(dataDir, "heard.jsonl");
  const helper = join(dataDir, "screen-helper");
  writeFileSync(helper, helperScript(process.execPath, heard), { mode: 0o755 });
  const env: Record<string, string> = {
    AGENTIC_DATA_DIR: dataDir,
    LLM_PROVIDER: "llm",
    EMBEDDING_PROVIDER: "none",
    AGENTIC_VOICE: "1",
    AGENTIC_VOICE_PREWARM: "0",
    AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", FAKE_WORKER, "--fake"]),
    AGENTIC_VOICE_IDLE_MS: "0",
    AGENTIC_SCREEN_HELPER: helper,
  };
  for (const [k, v] of Object.entries(env)) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0, undefined, undefined, null, { brainModel });
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await server.stop(true);
  rmSync(dataDir, { recursive: true, force: true });
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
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
  const ws = new WebSocket(`ws://127.0.0.1:${server.port!}${path}`, { headers: { Origin: ORIGIN }, protocols: [token] });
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

const framed = (): number[][][] => heardBy(readFileSync(heard, "utf8")).asks.flatMap((a) => (a.do === "frame" ? [a.blocks] : []));

test("'what is on my screen?' by voice and then typed: the window is read, each block is framed with its words, no mark is seen or heard", async () => {
  const voice = await open("/voice");
  const messages = (): ServerMessage[] => voice.frames.flatMap((f) => parseServerMessage(f) ?? []);
  voice.ws.send(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
  await until(() => messages().find((m) => m.type === "voice_state" && m.state === "listening"), "listening");
  const session = await open("/");
  for (let i = 0; i < 15; i++) voice.ws.send(new Int16Array(1600).fill(i < 10 ? 5000 : 0));
  const turn = await until(() => messages().find((m) => m.type === "user_turn"), "user turn");
  voice.ws.send(JSON.stringify({ type: "turn_link", turn_id: turn.turn_id, client_session_id: "spoken" }));
  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: turn.text, client_session_id: "spoken" }));
  await until(() => (session.frames.some((f) => f.includes(SPOKEN)) ? true : undefined), "the reply without marks");
  voice.ws.send(JSON.stringify({ type: "speak", turn_id: turn.turn_id, text: SPOKEN }));
  await until(() => (framed().length === 2 ? true : undefined), "both blocks framed");
  expect(framed()).toEqual([[[1]], [[3, 4]]]);
  expect(messages().flatMap((m) => (m.type === "speak_text" ? [m.text] : []))).toEqual(["This is your balance.", "Here you send money or ask for it."]);
  expect(JSON.stringify(requests[1]!.messages.at(-1))).toContain("$ 1,204");

  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "where do I send?", client_session_id: "typed" }));
  await until(() => (session.frames.some((f) => f.includes("Press Send.")) ? true : undefined), "typed reply");
  await until(() => (framed().length === 3 ? true : undefined), "the button framed");
  expect(framed()[2]).toEqual([[3]]);
  expect(JSON.stringify([...session.frames, ...voice.frames])).not.toMatch(/[⟦⟩{]s\d/);
  expect(JSON.stringify(requests[2]!.messages.slice(0, -1))).not.toContain("$ 1,204");
  expect(JSON.stringify(requests[2]!.messages.at(-1))).toContain("$ 1,204");
  voice.ws.close();
  session.ws.close();
});

const http = (path: string, method: string, body?: unknown): Promise<Response> =>
  fetch(`http://127.0.0.1:${server.port!}${path}`, { method, headers: { Origin: ORIGIN, Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const names = (r: ModelRequest): string[] => (r.tools ?? []).map((t) => t.name);

test("'See the screen' turned off in Settings takes the tool away and stops the helper at once, without a restart", async () => {
  const call = (method: string, body?: unknown) => http("/settings", method, body);
  expect(requests.some((r) => names(r).includes("screen_look"))).toBe(true);
  const asksBefore = heardBy(readFileSync(heard, "utf8")).asks.filter((a) => a.do === "look").length;
  const { settings } = (await (await call("GET")).json()) as { settings: object };
  expect((await call("PUT", { ...settings, seeScreen: false })).status).toBe(200);
  const session = await open("/");
  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "what is here?", client_session_id: "off" }));
  await until(() => (session.frames.some((f) => f.includes("I do not see it.")) ? true : undefined), "the reply without the screen");
  const asked = requestOfTurn(requests, "what is here?");
  expect(names(asked)).not.toContain("screen_look");
  expect(JSON.stringify(asked.messages.at(-1))).not.toContain("$ 1,204");
  expect(heardBy(readFileSync(heard, "utf8")).asks.filter((a) => a.do === "look")).toHaveLength(asksBefore);
  session.ws.close();
});

test("asked about the screen while it is off, Engine shows a card; its button turns seeing on and the question is answered", async () => {
  const session = await open("/");
  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "what is on my screen?", client_session_id: "again" }));
  const id = await until(() => /"approval_id":"([^"]+)"/.exec(session.frames.join())?.[1], "the card");
  expect(session.frames.join()).toContain("Turn on See the screen?");
  await until(() => (session.frames.some((f) => f.includes("Press Turn on.")) ? true : undefined), "the words beside the card");
  expect((await http("/connectors/apps/call", "POST", { connector_id: "engine", tool_name: "approve", arguments: { approval_id: id } })).status).toBe(200);
  expect(((await (await http("/settings", "GET")).json()) as { settings: { seeScreen?: boolean } }).settings.seeScreen).toBe(true);
  session.ws.send(JSON.stringify({ type: "session_start", trigger: "external", client_session_id: "again" }));
  await until(() => (session.frames.some((f) => f.includes("Your balance is 1,204.")) ? true : undefined), "the answer after the button");
  const after = requests.filter((r) => JSON.stringify(r.messages).includes("See the screen is on"));
  expect(after.length).toBeGreaterThan(0);
  expect(after.flatMap(names)).not.toContain("turn_on_connector");
  session.ws.close();
});

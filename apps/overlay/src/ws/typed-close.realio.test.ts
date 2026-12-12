/**
 * Producer → consumer test for a typed "close" (CLAUDE.md gate 2; spec voice-end-conversation,
 * "Typed turns"): the REAL daemon with the REAL llm provider and the REAL end_conversation tool
 * ends the turn with the close reason, the frozen envelope parser accepts that frame, and the
 * REAL ConnectionManager hands the reason to the overlay's own rule for closing the window.
 */
import { test, expect, afterAll } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseEnvelope } from "@agentic/protocol";
import { ConnectionManager } from "./connection-manager.js";
import type { WebSocketLike } from "./types.js";
import { closesWindow } from "../lifecycle/close-on-request.js";
import { TokenStore } from "../../../../packages/daemon/src/memory/token-store.js";
import type { ModelClient, ModelEvent } from "../../../../packages/daemon/src/models/types.js";

const stops: Array<() => void | Promise<void>> = [];
const ENV_KEYS = ["AGENTIC_DATA_DIR", "EMBEDDING_PROVIDER", "LLM_PROVIDER", "AGENTIC_VOICE", "AGENTIC_CLAUDE_BIN"] as const;
const prevEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
afterAll(async () => {
  for (const stop of stops.reverse()) await stop();
  for (const k of ENV_KEYS) {
    if (prevEnv[k] === undefined) delete process.env[k];
    else process.env[k] = prevEnv[k];
  }
});

test("typed 'you can close': the daemon ends the turn with closed_by_request and the overlay closes its window on it", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "typed-close-realio-"));
  stops.push(() => rmSync(dataDir, { recursive: true, force: true }));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = "none";
  process.env.LLM_PROVIDER = "llm";
  process.env.AGENTIC_VOICE = "0"; // typed only: no voice session exists
  process.env.AGENTIC_CLAUDE_BIN = join(dataDir, "no-claude-here");

  const done = (stop: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason: stop, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } });
  // The brain: an ordinary answer first, then the user asks to close.
  const rounds: ModelEvent[][] = [
    [{ type: "text", delta: "Four." }, done("end")],
    [{ type: "tool_call", call: { id: "e1", name: "end_conversation", input: {} } }, done("tool_use")],
    [{ type: "text", delta: "Bye!" }, done("end")],
  ];
  let round = 0;
  const offered: string[][] = [];
  const brainModel: ModelClient = {
    ref: { provider: "test", model: "scripted" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      offered.push((req.tools ?? []).map((t) => t.name));
      for (const e of rounds[Math.min(round++, rounds.length - 1)]!) yield e;
    },
  };
  const { startDaemon } = await import("../../../../packages/daemon/src/index.js");
  const daemon = startDaemon(0, undefined, undefined, null, { brainModel });
  stops.push(() => daemon.stop(true));
  const token = new TokenStore(dataDir).token();

  const frames: string[] = [];
  let opened!: () => void;
  const open = new Promise<void>((r) => { opened = r; });
  const factory = (url: string): WebSocketLike => {
    const s = new WebSocket(url.replace(/:\d+$/, `:${daemon.port}`), { headers: { Origin: "tauri://localhost" }, protocols: [token] });
    s.addEventListener("open", opened);
    s.addEventListener("message", (e: MessageEvent) => { if (typeof e.data === "string") frames.push(e.data); });
    return {
      send: (d) => s.send(d),
      close: () => s.close(),
      addEventListener: (t, cb) => s.addEventListener(t, (e: unknown) => cb({ data: (e as MessageEvent)?.data })),
    };
  };
  const mgr = new ConnectionManager(factory, token);
  stops.push(() => mgr.dismiss());
  mgr.connect();
  await open;

  const typed = (reason: string): boolean => closesWindow({ reason, spoken: false, voiceActive: false });

  // An ordinary typed turn: the tool is offered (voice is off), the window stays.
  const first = await mgr.runSession("what is two plus two?", { onShowText: () => undefined });
  expect(offered[0]).toContain("end_conversation");
  expect(typed(first.reason)).toBe(false);

  // "you can close": the goodbye is shown, then the turn's end closes the window.
  let shown = "";
  const second = await mgr.runSession("you can close now", { onShowText: (c) => { shown = c; } });
  expect(shown).toBe("Bye!");
  expect(second.reason).toBe("closed_by_request");
  expect(typed(second.reason)).toBe(true);
  // The same end on a turn the overlay sent as spoken closes nothing (voice_end owns that).
  expect(closesWindow({ reason: second.reason, spoken: true, voiceActive: true })).toBe(false);

  // The frame is legal for the frozen envelope: an overlay that does not know the reason reads
  // an ordinary session_end.
  const endFrame = frames.map((f) => JSON.parse(f) as { type: string; reason?: string }).find((m) => m.reason === "closed_by_request");
  expect(parseEnvelope(endFrame).kind).toBe("ok");
}, 10_000);

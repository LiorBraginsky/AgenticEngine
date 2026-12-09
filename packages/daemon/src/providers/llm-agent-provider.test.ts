/**
 * The brain loop is vendor-agnostic (Phase 2 S1, ADR-0019 §3): it runs on ANY ModelClient
 * and gates the memory-action loop on the model's `tools` capability, never on an id.
 */
import { afterEach, test, expect, spyOn } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TURN_DEADLINE_MS, createLlmAgentProvider } from "./llm-agent-provider.js";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/types.js";
import { MemoryStore } from "../memory/store.js";
import { WriteGate } from "../memory/write-gate.js";
import { RuleBasedScanner } from "../memory/scanner/memory-scanner.js";
import { MemoryActionPort } from "../memory/memory-action-port.js";
import type { ProviderInput } from "./provider.js";

const START: Extract<ProviderInput, { type: "session_start" }> = { type: "session_start", trigger: "user", text: "remember I like tea", client_session_id: "c" };
const DONE = (stop: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason: stop, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });

function scriptedModel(rounds: ModelEvent[][], tools: boolean) {
  const requests: ModelRequest[] = [];
  let i = 0;
  const client: ModelClient = {
    ref: { provider: "some-other-vendor", model: "m" },
    capabilities: { tools, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone(req));
      for (const e of rounds[Math.min(i++, rounds.length - 1)]!) yield e;
    },
  };
  return { client, requests };
}

const openStores: MemoryStore[] = [];
afterEach(() => {
  for (const s of openStores.splice(0)) s.close();
});

function port() {
  const store = new MemoryStore({ dataDir: mkdtempSync(join(tmpdir(), "llm-agent-")) });
  openStores.push(store);
  const scanner = new RuleBasedScanner();
  return { store, port: new MemoryActionPort(store, new WriteGate(store, scanner), scanner) };
}

test("a non-Anthropic model with tools runs the memory-action loop end to end", async () => {
  const { port: p } = port();
  const { client, requests } = scriptedModel(
    [
      [{ type: "tool_call", call: { id: "t1", name: "memory_remember", input: { fact: "likes tea" } } }, DONE("tool_use")],
      [{ type: "text", delta: "Got " }, { type: "text", delta: "it." }, DONE("end")],
    ],
    true,
  );
  const provider = createLlmAgentProvider({ id: "llm", model: client, memoryActionPort: p });
  expect(provider.supportsMemoryActions).toBe(true);
  const r = await provider.advance({ phase: "done", session_id: "", messages: [], memoryActionSlice: { threadId: "t", ordinalMap: new Map() } }, START);
  expect(r.ok).toBe(true);
  if (r.ok) expect(r.finalText).toBe("Got it.");
  expect(requests).toHaveLength(2);
  expect(requests[0]!.tools?.map((t) => t.name)).toEqual(["memory_forget", "memory_remember"]);
  const last = requests[1]!.messages.at(-1)!;
  expect(last.role).toBe("tool");
  if (last.role === "tool") expect(JSON.parse(last.results[0]!.content)).toMatchObject({ ok: true, action: "remember" });
});

test("a model without tool support never gets tools, even with a port wired", async () => {
  const { port: p } = port();
  const { client, requests } = scriptedModel([[{ type: "text", delta: "hi" }, DONE("end")]], false);
  const provider = createLlmAgentProvider({ id: "llm", model: client, memoryActionPort: p });
  expect(provider.supportsMemoryActions).toBe(false);
  const r = await provider.advance(undefined, START);
  expect(r.ok).toBe(true);
  expect(requests[0]!.tools).toBeUndefined();
});

test("a model error becomes provider_failure with [session_ack, session_end{error}]", async () => {
  const { client } = scriptedModel([[{ type: "error", kind: "rate_limit", detail: "rate limited" }]], true);
  const r = await createLlmAgentProvider({ id: "llm", model: client }).advance(undefined, START);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toEqual({ kind: "provider_failure", detail: "rate limited" });
  expect(r.outbound.map((e) => e.type)).toEqual(["session_ack", "session_end"]);
});

// The overlay gets no envelope until the turn ends and gives up after its 30s handshake
// timeout; the turn must end first, as a typed error the overlay already renders.
test("a model that never answers ends the turn with an error at the turn deadline, and the call is aborted", async () => {
  let sawAbort = false;
  const client: ModelClient = {
    ref: { provider: "some-other-vendor", model: "m" },
    capabilities: { tools: false, streaming: true, promptCaching: false },
    async *stream(_req, signal) {
      await new Promise<void>((resolve) => {
        if (signal?.aborted) return resolve();
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      sawAbort = signal?.aborted === true;
      yield { type: "error", kind: "unavailable", detail: "request aborted" };
    },
  };
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const provider = createLlmAgentProvider({ id: "llm", model: client, turnDeadlineMs: 50 });
    const started = Date.now();
    const r = await provider.advance(undefined, START);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.detail).toBe("the model took too long to answer");
      expect(r.outbound.map((e) => e.type)).toEqual(["session_ack", "session_end"]);
    }
    expect(sawAbort).toBe(true);
  } finally {
    err.mockRestore();
  }
});

test("the default turn deadline ends a turn before the overlay's 30s handshake timeout", () => {
  expect(TURN_DEADLINE_MS).toBeLessThan(30_000);
});

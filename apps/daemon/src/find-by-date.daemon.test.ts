import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryActionPort, MemoryStore, RuleBasedScanner, WriteGate } from "../domains/memory/index.js";
import type { ModelClient, ModelRequest } from "../domains/models/index.js";
import { UNKNOWN_USAGE } from "../domains/models/index.js";
import { createLlmAgentProvider } from "../domains/providers/index.js";

const TIME_ZONE = "Europe/Kyiv";

test("last Tuesday: the model is told today's date, asks for the day with no query, and gets what was said that day", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "find-by-date-"));
  const store = new MemoryStore({ dataDir });
  try {
    const thread = store.createThread();
    const add = store.rawDb().query("INSERT INTO messages (id, session_id, thread_id, role, content, turn_index, created_at) VALUES (?,'s',?,'user',?,?,?)");
    add.run("m1", thread, "I chose the blue sofa", 0, Date.parse("2026-12-15T10:00:00Z"));
    add.run("m2", thread, "I sent the sofa back", 1, Date.parse("2026-12-16T10:00:00Z"));
    const scanner = new RuleBasedScanner();
    const ranker = { searchFacts: async () => [], searchArchive: async () => [] };
    const port = new MemoryActionPort(store, new WriteGate(store, scanner), scanner, ranker, { timeZone: () => TIME_ZONE });
    const requests: ModelRequest[] = [];
    const model: ModelClient = {
      ref: { provider: "fake", model: "m" },
      capabilities: { tools: true, streaming: true, promptCaching: false },
      async *stream(req) {
        requests.push(structuredClone({ ...req }));
        if (requests.length === 1) {
          const today = /Today is Monday, (\d{4}-\d{2}-\d{2}) \(time zone Europe\/Kyiv\)/.exec(req.system ?? "")![1]!;
          const lastTuesday = new Date(Date.parse(today) - 6 * 86_400_000).toISOString().slice(0, 10);
          yield { type: "tool_call", call: { id: "c1", name: "memory_search", input: { when: lastTuesday } } };
          yield { type: "done", stopReason: "tool_use", usage: UNKNOWN_USAGE };
          return;
        }
        yield { type: "text", delta: "The blue sofa." };
        yield { type: "done", stopReason: "end", usage: UNKNOWN_USAGE };
      },
    };
    const provider = createLlmAgentProvider({ id: "llm", model, memoryActionPort: port, clock: { now: () => new Date("2026-12-20T22:30:00Z"), timeZone: () => TIME_ZONE } });
    await provider.advance(
      { phase: "done", session_id: "", messages: [], memoryActionSlice: { threadId: thread, ordinalMap: new Map() } },
      { type: "session_start", trigger: "user", text: "what did I choose last Tuesday?", client_session_id: "c" },
    );
    const answer = JSON.stringify(requests[1]!.messages);
    expect([answer.includes("I chose the blue sofa"), answer.includes("2026-12-15"), answer.includes("sent the sofa back")]).toEqual([true, true, false]);
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("a blank date is no date, and a call with neither a query nor a date is told so", async () => {
  const seen: unknown[] = [];
  const port = { canSearch: true, search: async (_ctx: unknown, input: unknown) => { seen.push(input); return { ok: true, action: "search", results: [] }; } } as unknown as MemoryActionPort;
  const calls = [{ query: "sofa", when: " " }, {}];
  const requests: ModelRequest[] = [];
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone({ ...req }));
      const input = calls[requests.length - 1];
      if (input) yield { type: "tool_call", call: { id: `c${requests.length}`, name: "memory_search", input } };
      else yield { type: "text", delta: "ok" };
      yield { type: "done", stopReason: input ? "tool_use" : "end", usage: UNKNOWN_USAGE };
    },
  };
  await createLlmAgentProvider({ id: "llm", model, memoryActionPort: port }).advance(
    { phase: "done", session_id: "", messages: [], memoryActionSlice: { threadId: "t", ordinalMap: new Map() } },
    { type: "session_start", trigger: "user", text: "find it", client_session_id: "c" },
  );
  expect(seen).toStrictEqual([{ query: "sofa", scope: "all" }]);
  expect(JSON.stringify(requests[2]!.messages)).toContain("nothing_to_search");
});

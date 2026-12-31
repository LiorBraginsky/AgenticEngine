import { expect, test } from "bun:test";
import { type ModelClient, type ModelRequest, UNKNOWN_USAGE } from "../models/index.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import { RECORDS_HEADING, renderRecordsSection } from "./records-block.js";

test("lines of past days stand with what changes each turn, never in the cached part, and no lines add nothing", async () => {
  const requests: ModelRequest[] = [];
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone(req));
      yield { type: "text", delta: "ok" };
      yield { type: "done", stopReason: "end", usage: UNKNOWN_USAGE };
    },
  };
  const agent = createLlmAgentProvider({ id: "llm", model, clock: { now: () => new Date(Date.UTC(2026, 2, 6, 10)), timeZone: () => "UTC" } });
  const records = [{ day: "2026-01-02", text: "Named the cafe Grain." }];
  for (const more of [{ records }, {}]) {
    await agent.advance({ phase: "done", session_id: "", messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }], ...more }, { type: "session_start", trigger: "user", text: "hi", client_session_id: "c" });
  }
  const [found, none] = requests;
  expect(found!.system.slice(found!.lastingSystemChars)).toContain(renderRecordsSection(records));
  expect(found!.system.slice(0, found!.lastingSystemChars)).toBe(none!.system.slice(0, none!.lastingSystemChars));
  expect(renderRecordsSection(records)).toContain("- 2026-01-02: Named the cafe Grain.");
  expect(none!.system).not.toContain(RECORDS_HEADING);
});

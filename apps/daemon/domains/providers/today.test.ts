import { expect, test } from "bun:test";
import type { ModelClient, ModelRequest } from "../models/index.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import { COMPOSED_SYSTEM_PROMPT } from "./system-prompt.js";
import type { Clock } from "./today.js";

const LATE_IN_KYIV = new Date("2026-12-23T22:30:00Z");
const clockIn = (timeZone: string, now: Date = LATE_IN_KYIV): Clock => ({ now: () => now, timeZone: () => timeZone });

async function promptWith(clock?: Clock): Promise<string> {
  const requests: ModelRequest[] = [];
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: false, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(req);
      yield { type: "text", delta: "ok" };
      yield { type: "done", stopReason: "end", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } };
    },
  };
  const provider = createLlmAgentProvider({ id: "llm", model, ...(clock ? { clock } : {}) });
  await provider.advance(
    { phase: "done", session_id: "", messages: [{ role: "user", content: "[remembered] likes tea" }], rememberedCount: 1 },
    { type: "session_start", trigger: "user", text: "what day is it?", client_session_id: "c" },
  );
  return requests[0]!.system;
}

test("the prompt says the date, the weekday and the zone, with no open commitments, before the facts", async () => {
  const system = await promptWith(clockIn("Europe/Kyiv"));
  expect(system).toStartWith(`${COMPOSED_SYSTEM_PROMPT}\n\nToday is Thursday, 2026-12-24 (time zone Europe/Kyiv).\n\n`);
  expect(system).toEndWith("1. likes tea");
});

test("the same moment is another day in another zone", async () => {
  expect(await promptWith(clockIn("America/Los_Angeles"))).toContain("Today is Wednesday, 2026-12-23 (time zone America/Los_Angeles).");
});

test("the text does not change within a day, so a cached prompt stays usable", async () => {
  const morning = await promptWith(clockIn("Europe/Kyiv", new Date("2026-12-24T05:00:00Z")));
  expect(await promptWith(clockIn("Europe/Kyiv", new Date("2026-12-24T21:59:00Z")))).toBe(morning);
});

test("without a clock of its own the provider uses this computer's date and zone", async () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const system = await promptWith();
  expect(system).toMatch(/Today is [A-Z][a-z]+day, \d{4}-\d{2}-\d{2} \(time zone /);
  expect(system).toContain(`(time zone ${zone}).`);
});

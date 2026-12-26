import { expect, test } from "bun:test";
import type { ModelClient, ModelRequest } from "../models/index.js";
import type { ReplyLanguage } from "./provider.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import { REPLY_LANGUAGE_SECTION } from "./this-turn.js";

async function requestFor(tools: boolean, trigger: "user" | "cron", language?: ReplyLanguage): Promise<ModelRequest> {
  const requests: ModelRequest[] = [];
  const client: ModelClient = {
    ref: { provider: "any-vendor", model: "m" },
    capabilities: { tools, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push({ ...req, messages: [...req.messages] });
      yield { type: "text", delta: "ok" };
      yield { type: "done", stopReason: "end", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } };
    },
  };
  await createLlmAgentProvider({ id: "llm", model: client }).advance(
    { phase: "done", session_id: "", messages: [], rememberedCount: 0 },
    { type: "session_start", trigger, text: "Which colour do I like?", client_session_id: "c" },
    { language: () => Promise.resolve(language) },
  );
  return requests[0]!;
}

for (const tools of [true, false]) {
  test(`the language rule reaches a model ${tools ? "with" : "without"} tools, and the user's words stay as they were`, async () => {
    const request = await requestFor(tools, "user");
    expect(request.system).toContain(REPLY_LANGUAGE_SECTION);
    expect(request.messages).toStrictEqual([{ role: "user", content: "Which colour do I like?" }]);
  });
}

test("a turn the user did not start has no latest message to take a language from", async () => {
  expect((await requestFor(true, "cron")).system).not.toContain(REPLY_LANGUAGE_SECTION);
});

test("in a spoken conversation the model is told the language it is held in, not to follow the latest message", async () => {
  const { system } = await requestFor(true, "user", { conversation: "uk", offer: undefined });
  expect(system).not.toContain(REPLY_LANGUAGE_SECTION);
  expect(system).toContain("This spoken conversation is in Ukrainian.");
  expect(system).not.toContain("would they like");
});

test("a change of language is offered in the language of the conversation", async () => {
  const { system } = await requestFor(true, "user", { conversation: "de", offer: "pl" });
  expect(system).toContain("a question, in German: would they like to go on in Polish?");
});

test("the part of the instructions that is cached stays the same whatever language the conversation is held in", async () => {
  const requests = await Promise.all(([undefined, { conversation: "uk", offer: undefined }, { conversation: "uk", offer: "ru" }] satisfies (ReplyLanguage | undefined)[]).map((language) => requestFor(true, "user", language)));
  const fixed = requests.map((r) => r.system.slice(0, r.fixedSystemChars));
  expect(new Set(fixed).size).toBe(1);
  expect(new Set(requests.map((r) => r.system)).size).toBe(3);
});

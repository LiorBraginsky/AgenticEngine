import { expect, test } from "bun:test";
import type { ModelClient, ModelRequest } from "../models/index.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import { REPLY_LANGUAGE_SECTION } from "./this-turn.js";

async function requestFor(tools: boolean, trigger: "user" | "cron"): Promise<ModelRequest> {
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

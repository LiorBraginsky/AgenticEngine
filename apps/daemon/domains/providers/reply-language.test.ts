import { expect, test } from "bun:test";
import type { ModelClient, ModelRequest } from "../models/index.js";
import type { ReplyLanguage } from "./provider.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import { REPLY_LANGUAGE_SECTION, renderReplyLanguage } from "./this-turn.js";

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
  const requests = await Promise.all(([undefined, { conversation: "uk", offer: undefined }, { conversation: "uk", offer: "ru" }, { conversation: "uk", offer: undefined, add: "ru" }] satisfies (ReplyLanguage | undefined)[]).map((language) => requestFor(true, "user", language)));
  const fixed = requests.map((r) => r.system.slice(0, r.fixedSystemChars));
  expect(new Set(fixed).size).toBe(1);
  expect(new Set(requests.map((r) => r.system)).size).toBe(4);
});

test("three phrases in a language that is not added: Engine answers first, then asks, and leaves the adding to the button", () => {
  const system = renderReplyLanguage({ conversation: "uk", offer: undefined, add: "ru" });
  expect(system).toContain("First answer them in Ukrainian, then make the last sentence of this reply a question, in Ukrainian: would they like to add Russian");
  expect(system).toContain("Only that button adds it, so call no tool for it, and never say that it is added.");
  expect(system).not.toContain("go on in Russian");
});

test("a turn without that question gets the same words as before", () => {
  const held = [
    "# Language of your reply",
    "This spoken conversation is in Ukrainian. Write the whole reply in Ukrainian, also when the latest message mixes in or is written in another language: people mix languages, and the transcript can take one language for another. Do not remark on it.",
    "Use another language only when the user asks for it, agrees to your offer to change, or has a standing rule that says so. Then write the whole reply in that language, and say in it that you go on in it.",
  ];
  const offer = "The user's last two phrases were in Polish. Answer in Ukrainian, then make the last sentence of this reply a question, in Ukrainian: would they like to go on in Polish? Leave the question out if they have just asked for a language.";
  expect(renderReplyLanguage(undefined)).toBe(REPLY_LANGUAGE_SECTION);
  expect(renderReplyLanguage({ conversation: "uk", offer: undefined })).toBe(held.join("\n"));
  expect(renderReplyLanguage({ conversation: "uk", offer: "pl" })).toBe([...held, offer].join("\n"));
});

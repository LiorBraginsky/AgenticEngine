import { expect, test } from "bun:test";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/index.js";
import { NOTHING_RAN_TEXT } from "./empty-claim.js";
import type { EngineToolPort } from "./engine-tools.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";

const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const say = (text: string): ModelEvent[] => [{ type: "text", delta: text }, { type: "done", stopReason: "end", usage }];
const calls = (name: string): ModelEvent[] => [{ type: "tool_call", call: { id: "t1", name, input: {} } }, { type: "done", stopReason: "tool_use", usage }];
const down: ModelEvent[] = [{ type: "error", kind: "rate_limit", detail: "slow down" }];
const CLAIM = "Запустив три завдання.";

async function turn(replies: ModelEvent[][], judge: ModelEvent[][], claimsWithoutCalls = true) {
  const asked: ModelRequest[] = [];
  const judged: ModelRequest[] = [];
  const ran: string[] = [];
  const spoken: string[] = [];
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false, ...(claimsWithoutCalls ? { claimsWithoutCalls: true } : {}) },
    async *stream(req) {
      const check = (req.tools ?? []).length === 0;
      (check ? judged : asked).push(structuredClone(req));
      yield* (check ? judge : replies).shift() ?? say("(asked too often)");
    },
  };
  const engineToolPort: EngineToolPort = {
    tools: () => ["start", "look"].map((name) => ({ name, description: "d", inputSchema: { type: "object" } })),
    handles: () => true,
    onlyReads: (name) => name === "look",
    call: async (name) => (ran.push(name), { content: '{"ok":true}' }),
  };
  const r = await createLlmAgentProvider({ id: "llm", model, engineToolPort }).advance(
    undefined,
    { type: "session_start", trigger: "user", text: "Зроби три завдання", client_session_id: "c" },
    { onReplyText: (ev) => { if (ev.type === "delta") spoken.push(ev.text); } },
  );
  return { text: r.ok ? r.finalText : undefined, ran, asked, judged, spoken: spoken.join("|") };
}

test("a reply that claims an action no call made sends the model back to make the call", async () => {
  const t = await turn([say(CLAIM), calls("start"), say("Запустив усі три.")], [say("yes")]);
  expect(t.ran).toEqual(["start"]);
  expect(t.text).toBe("Запустив усі три.");
  expect(t.asked[1]!.messages.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("nothing ran") });
  expect(t.judged).toHaveLength(1);
});

test("a claim made twice is never the answer: the person is told that nothing ran, and does not hear the second claim", async () => {
  const t = await turn([say(CLAIM), say("Уже запустив!")], [say("yes"), say("Yes.")]);
  expect(t.ran).toEqual([]);
  expect(t.text).toBe(NOTHING_RAN_TEXT);
  expect(t.spoken).toBe(CLAIM);
});

test("an honest second reply is given as it is", async () => {
  const t = await turn([say(CLAIM), say("Не можу цього зробити.")], [say("yes"), say("no")]);
  expect(t.text).toBe("Не можу цього зробити.");
});

test("a reply that claims nothing, or a check that fails, leaves the reply alone", async () => {
  for (const verdict of [say("no"), say("yes and no"), down]) {
    const t = await turn([say("Привіт.")], [verdict]);
    expect([t.text, t.asked.length]).toEqual(["Привіт.", 1]);
  }
});

test("a claim after a look only is checked, a claim after a real call is not", async () => {
  const looked = await turn([calls("look"), say(CLAIM), calls("start"), say("Готово.")], [say("yes")]);
  expect(looked.ran).toEqual(["look", "start"]);
  const acted = await turn([calls("start"), say(CLAIM)], []);
  expect([acted.text, acted.judged.length]).toEqual([CLAIM, 0]);
});

test("a model that is not known to do this costs no check", async () => {
  const t = await turn([say(CLAIM)], [], false);
  expect([t.text, t.judged.length]).toEqual([CLAIM, 0]);
});

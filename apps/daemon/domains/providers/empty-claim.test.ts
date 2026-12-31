import { expect, test } from "bun:test";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/index.js";
import { withNothingRan } from "./empty-claim.js";
import type { EngineToolPort } from "./engine-tools.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";

const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const say = (text: string): ModelEvent[] => [{ type: "text", delta: text }, { type: "done", stopReason: "end", usage }];
const calls = (name: string): ModelEvent[] => [{ type: "tool_call", call: { id: "t1", name, input: {} } }, { type: "done", stopReason: "tool_use", usage }];
const down: ModelEvent[] = [{ type: "error", kind: "rate_limit", detail: "slow down" }];
const CLAIM = "Запустив три завдання.";

async function turn(replies: ModelEvent[][], judge: ModelEvent[][], { name = "grok-4.7", screen }: { name?: string; screen?: string } = {}) {
  const asked: ModelRequest[] = [];
  const judged: ModelRequest[] = [];
  const ran: string[] = [];
  const tainted: boolean[] = [];
  const spoken: string[] = [];
  const model: ModelClient = {
    ref: { provider: "fake", model: name },
    capabilities: { tools: true, streaming: true, promptCaching: false },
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
    readAhead: async () => screen,
    call: async (name, _input, engineTurn) => (ran.push(name), tainted.push(engineTurn.untrustedSeen), { content: '{"ok":true}' }),
  };
  const r = await createLlmAgentProvider({ id: "llm", model, engineToolPort }).advance(
    undefined,
    { type: "session_start", trigger: "user", text: "Зроби три завдання", client_session_id: "c" },
    { onReplyText: (ev) => { if (ev.type === "delta") spoken.push(ev.text); } },
  );
  return { text: r.ok ? r.finalText : undefined, ran, tainted, asked, judged, spoken: spoken.join("|") };
}

test("a reply that claims an action no call made sends the model back to make the call", async () => {
  const t = await turn([say(CLAIM), calls("start"), say("Запустив усі три.")], [say("yes")]);
  expect(t.ran).toEqual(["start"]);
  expect(t.text).toBe("Запустив усі три.");
  expect(t.asked[1]!.messages.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("nothing was started") });
  expect(t.judged).toHaveLength(1);
});

test("a claim made twice is not left standing: the person is told that nothing ran, and does not hear the second claim", async () => {
  const t = await turn([say(CLAIM), say("Уже запустив!")], [say("yes"), say("Yes.")]);
  expect(t.ran).toEqual([]);
  expect(t.text).toBe(withNothingRan(CLAIM));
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

test("when the second ask fails, the reply is kept and the person is told that nothing ran", async () => {
  const t = await turn([say(CLAIM), down], [say("yes")]);
  expect(t.text).toBe(withNothingRan(CLAIM));
});

test("a false alarm costs nothing but time: the model repeats its reply and no action runs", async () => {
  const t = await turn([say("Ще працює."), say("Ще працює.")], [say("yes"), say("no")]);
  expect([t.text, t.ran]).toEqual(["Ще працює.", []]);
  expect(t.asked[1]!.messages.at(-1)).toMatchObject({ content: expect.stringContaining("make no call") });
});

test("a turn that called a tool is not checked", async () => {
  for (const name of ["start", "look"]) {
    const t = await turn([calls(name), say(CLAIM)], []);
    expect([t.text, t.judged.length]).toEqual([CLAIM, 0]);
  }
});

test("the call made after a claim is as trusted as one made at once: a screen read ahead is left out", async () => {
  const t = await turn([say(CLAIM), calls("start"), say("Готово.")], [say("yes")], { screen: "SCREEN TEXT" });
  expect(t.tainted).toEqual([false]);
  expect(JSON.stringify(t.asked[0]!.messages)).toContain("SCREEN TEXT");
  expect(JSON.stringify(t.asked[1]!.messages)).not.toContain("SCREEN TEXT");
});

test("a model that is not known to do this costs no check", async () => {
  const t = await turn([say(CLAIM)], [], { name: "m" });
  expect([t.text, t.judged.length]).toEqual([CLAIM, 0]);
});

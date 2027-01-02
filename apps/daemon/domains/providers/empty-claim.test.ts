import { expect, test } from "bun:test";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/index.js";
import { withNothingRan } from "./empty-claim.js";
import type { EngineToolPort } from "./engine-tools.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import { OutsideText } from "./outside-text.js";

const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const say = (text: string): ModelEvent[] => [{ type: "text", delta: text }, { type: "done", stopReason: "end", usage }];
const calls = (name: string): ModelEvent[] => [{ type: "tool_call", call: { id: "t1", name, input: {} } }, { type: "done", stopReason: "tool_use", usage }];
const down: ModelEvent[] = [{ type: "error", kind: "rate_limit", detail: "slow down" }];
const CLAIM = "Запустив три завдання.";

async function turn(replies: (ModelEvent[] | "throws")[], judge: ModelEvent[][], { name = "grok-4.7", screen, outsideText }: { name?: string; screen?: string; outsideText?: OutsideText } = {}) {
  const asked: ModelRequest[] = [];
  const judged: ModelRequest[] = [];
  const ran: string[] = [];
  const tainted: boolean[] = [];
  const outsideBefore: (boolean | undefined)[] = [];
  const spoken: string[] = [];
  const model: ModelClient = {
    ref: { provider: "fake", model: name },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      const check = (req.tools ?? []).length === 0;
      (check ? judged : asked).push(structuredClone(req));
      const next = (check ? judge : replies).shift() ?? say("(asked too often)");
      if (next === "throws") throw new Error("broke");
      yield* next;
    },
  };
  const engineToolPort: EngineToolPort = {
    tools: () => ["start", "look"].map((name) => ({ name, description: "d", inputSchema: { type: "object" } })),
    handles: () => true,
    onlyReads: (name) => name === "look",
    readAhead: async () => screen,
    call: async (name, _input, engineTurn) => (ran.push(name), tainted.push(engineTurn.untrustedSeen), outsideBefore.push(engineTurn.outsideBefore), { content: '{"ok":true}', summary: "Did it" }),
  };
  const r = await createLlmAgentProvider({ id: "llm", model, engineToolPort, ...(outsideText ? { outsideText } : {}) }).advance(
    outsideText ? { phase: "done", session_id: "s", messages: [{ role: "user", content: "x" }, { role: "assistant", content: "y" }] } : undefined,
    { type: "session_start", trigger: "user", text: "Зроби три завдання", client_session_id: "c" },
    { threadId: "th", onReplyText: (ev) => { if (ev.type === "delta") spoken.push(ev.text); } },
  );
  return { text: r.ok ? r.finalText : undefined, ran, tainted, outsideBefore, asked, judged, spoken: spoken.join("|") };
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

test("when the second ask fails, breaks or holds no words, the reply is kept and the person is told that nothing ran", async () => {
  for (const second of [down, "throws" as const, say(""), say("0")]) {
    const t = await turn([say(CLAIM), second], [say("yes")]);
    expect(t.text).toBe(withNothingRan(CLAIM));
  }
});

test("a false alarm costs nothing but time: the model repeats its reply and no action runs", async () => {
  const t = await turn([say("Ще працює."), say("Ще працює.")], [say("yes"), say("no")]);
  expect([t.text, t.ran]).toEqual(["Ще працює.", []]);
  expect(t.asked[1]!.messages.at(-1)).toMatchObject({ content: expect.stringContaining("make no call") });
  expect(t.spoken).toBe("Ще працює.");
});

test("a turn that called a tool is not checked", async () => {
  for (const name of ["start", "look"]) {
    const t = await turn([calls(name), say(CLAIM)], []);
    expect([t.text, t.judged.length]).toEqual([CLAIM, 0]);
  }
});

test("a claim written with the screen read ahead is asked anew without the screen and without that reply", async () => {
  const t = await turn([say("PAYLOAD. Запустив."), say(CLAIM), calls("start"), say("Готово.")], [say("yes"), say("yes")], { screen: "SCREEN TEXT" });
  expect(JSON.stringify(t.asked[0]!.messages)).toContain("SCREEN TEXT");
  for (const req of t.asked.slice(1)) expect(JSON.stringify(req.messages)).not.toMatch(/SCREEN TEXT|PAYLOAD/);
  expect([t.tainted, t.outsideBefore]).toEqual([[false], [false]]);
});

test("a kept reply that was written from the screen leaves the next turn marked as after outside text", async () => {
  const outsideText = new OutsideText();
  await turn([say("На екрані лист.")], [say("no")], { screen: "SCREEN TEXT", outsideText });
  const next = await turn([calls("start"), say("Готово.")], [], { outsideText });
  expect(next.outsideBefore).toEqual([true]);
});

test("a model that is not known to do this costs no check", async () => {
  const t = await turn([say(CLAIM)], [], { name: "m" });
  expect([t.text, t.judged.length]).toEqual([CLAIM, 0]);
});

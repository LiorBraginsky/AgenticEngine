import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryActionPort, MemoryStore, RuleBasedScanner, WriteGate } from "../memory/index.js";
import type { ModelClient, ModelEvent, ModelToolDef } from "../models/index.js";
import type { AutomaticFacts } from "./asked-to-save.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import type { ReplyTextEvent, SessionMessage } from "./provider.js";

const THREAD = "3c1d2e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const say: ModelEvent[] = [{ type: "text", delta: "Done." }, { type: "done", stopReason: "end", usage }];
const remember = (input: Record<string, unknown>): ModelEvent[] => [{ type: "tool_call", call: { id: crypto.randomUUID(), name: "memory_remember", input } }, { type: "done", stopReason: "tool_use", usage }];
const cleanups: Array<() => void> = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); });

function engine(tools = true) {
  const dir = mkdtempSync(join(tmpdir(), "asked-to-save-"));
  const store = new MemoryStore({ dataDir: dir });
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }), () => store.close());
  const scanner = new RuleBasedScanner();
  const world = { facts: "off" as AutomaticFacts, duringCall: (): void => {} };
  const asked: { system: string; tools: ModelToolDef[] }[] = [];
  let script: ModelEvent[][] = [];
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools, streaming: true, promptCaching: false },
    async *stream(req) {
      asked.push({ system: req.system ?? "", tools: [...(req.tools ?? [])] });
      world.duringCall();
      yield* script.shift() ?? say;
    },
  };
  const agent = createLlmAgentProvider({ id: "llm", model, automaticFacts: () => world.facts, memoryActionPort: new MemoryActionPort(store, new WriteGate(store, scanner), scanner) });
  async function turn(text: string, save?: Record<string, unknown>, ordinals: string[] = [], trigger: "user" | "cron" = "user", before: SessionMessage[] = []) {
    script = save === undefined ? [] : [remember(save)];
    const heard: ReplyTextEvent[] = [];
    const slice = { threadId: THREAD, ordinalMap: new Map(ordinals.map((id, i) => [i + 1, id])) };
    const r = await agent.advance(
      { phase: "done", session_id: "s", messages: before, memoryActionSlice: slice },
      { type: "session_start", trigger, text, client_session_id: "c" },
      { threadId: THREAD, onReplyText: (ev) => heard.push(ev) },
    );
    expect(r.ok).toBe(true);
    return { reply: r.nextState.messages.at(-1), heard };
  }
  return { world, turn, asked, store, facts: () => store.readDistilledFacts(10).map((f) => f.fact) };
}

for (const [what, request] of [["no request", undefined], ["words the person did not say", "remember this"], ["the fact itself", "мій кіт Рудий"], ["the whole mention", "Мій кіт Рудий сьогодні спить"], ["an empty one", " "]] as const) {
  test(`automatic facts off, ${what} given as the request: nothing is saved, shown or kept`, async () => {
    const e = engine();
    const { reply, heard } = await e.turn("Мій кіт Рудий сьогодні спить", { fact: "Її кіт Рудий, мій улюбленець, спить", ...(request === undefined ? {} : { request }) });
    expect(e.facts()).toEqual([]);
    expect(reply?.actions?.map((a) => [a.tool, a.outcome, a.label])).toStrictEqual([["memory_remember", "failed", undefined]]);
    expect(heard[0]).toEqual({ type: "round_end", toolUse: true, tools: [], unsaved: true });
    expect(e.store.readMemoryActionEvents(THREAD).map((ev) => [ev.outcome, ev.fact_text])).toEqual([["refused-not_asked", ""]]);
  });
}

for (const [said, request] of [["Запамʼятай: мій кіт Рудий", "запам'ятай"], ["Zapamiętaj, że mój kot to Rudy", "Zapamiętaj"], ["так", "так"]] as const) {
  test(`automatic facts off, the person asks or agrees with "${said}": the fact is saved`, async () => {
    const e = engine();
    const { reply } = await e.turn(said, { fact: "Has a cat called Rudy", request });
    expect(e.facts()).toEqual(["Has a cat called Rudy"]);
    expect(reply?.actions?.[0]?.label).toMatchObject({ kind: "remembered" });
  });
}

test("automatic facts off: a fact is changed only on request too, and the reply that changed it points at it", async () => {
  const e = engine();
  await e.turn("remember my bank is Mono", { fact: "Bank: Mono", request: "remember" });
  const id = e.store.readDistilledFacts(1)[0]!.id;
  const change = { fact: "Bank: Privat", replaces_ordinal: 1, expected_text: "Bank: Mono" };
  await e.turn("my bank is Privat", change, [id]);
  expect(e.facts()).toEqual(["Bank: Mono"]);
  const { reply } = await e.turn("change it, my bank is Privat", { ...change, request: "change it" }, [id]);
  expect(e.facts()).toEqual(["Bank: Privat"]);
  expect(reply?.actions?.[0]?.label).toEqual({ kind: "remembered", place: "Memory", summary: "Changed a fact", factId: id });
});

test("the asking word may stand in the fact, and the ask may be one message back but no further", async () => {
  const e = engine();
  await e.turn("Remember to call mom on Sundays", { fact: "Remember to call mom on Sundays", request: "Remember" });
  const birthday = { fact: "Sister's birthday: May 5", request: "Remember" };
  const ask: SessionMessage[] = [{ role: "user", content: "Remember my sister's birthday" }, { role: "assistant", content: "When is it?" }];
  await e.turn("May 5", birthday, [], "user", [...ask, { role: "user", content: "wait" }, { role: "assistant", content: "Sure." }]);
  expect(e.facts()).toEqual(["Remember to call mom on Sundays"]);
  await e.turn("May 5", birthday, [], "user", ask);
  expect(e.facts().sort()).toEqual(["Remember to call mom on Sundays", "Sister's birthday: May 5"]);
});

for (const [said, request] of [["Запам'ятай подзвонити мамі", "Запам'ятай"], ["Запам’ятай подзвонити мамі", "Запам’ятай"], ["覚えて、母に電話する", "覚えて"]] as const) {
  test(`one asking word is enough though it stands in the fact: ${said}`, async () => {
    const e = engine();
    await e.turn(said, { fact: said, request });
    expect(e.facts()).toEqual([said]);
  });
}

for (const [said, fact] of [["my cat is Rudy", "User's cat is named Rudy"], ["I live in Kyiv now", "Lives in Kyiv"], ["I'm vegetarian", "User is vegetarian"], ["Я живу в Києві", "Живе в Києві"]] as const) {
  test(`a mention given as its own request is not an ask: ${said}`, async () => {
    const e = engine();
    await e.turn(said, { fact, request: said });
    expect(e.facts()).toEqual([]);
  });
}

test("a mention without spaces is not one asking word", async () => {
  const e = engine();
  await e.turn("我的猫叫小白，今天很可爱", { fact: "用户的猫叫小白", request: "我的猫叫小白" });
  expect(e.facts()).toEqual([]);
});

test("an ask that was already served does not allow the next save", async () => {
  const e = engine();
  const served: SessionMessage[] = [
    { role: "user", content: "remember my bank is Mono" },
    { role: "assistant", content: "Done.", actions: [{ tool: "memory_remember", outcome: "done" }] },
  ];
  await e.turn("my cat is Rudy", { fact: "Cat: Rudy", request: "remember" }, [], "user", served);
  await e.turn("my cat is Rudy", { fact: "Cat: Rudy", request: "remember" }, [], "user", served.slice(0, 1));
  expect(e.facts()).toEqual([]);
});

test("a turn the person did not start asks for nothing", async () => {
  const e = engine();
  await e.turn("remember my bank is Mono", { fact: "Bank: Mono", request: "remember" }, [], "cron");
  expect(e.facts()).toEqual([]);
});

test("the switch counts at once: off during the model's call refuses its save, on again saves without a request", async () => {
  const e = engine();
  e.world.facts = "on";
  e.world.duringCall = () => { e.world.facts = "off"; };
  await e.turn("my cat is Rudy", { fact: "Cat: Rudy" });
  expect(e.facts()).toEqual([]);
  e.world.duringCall = () => {};
  e.world.facts = "on";
  await e.turn("my cat is Rudy", { fact: "Cat: Rudy" });
  expect(e.facts()).toEqual(["Cat: Rudy"]);
});

test("the model is told the truth about the switch, with and without tools", async () => {
  const [withTools, without] = [engine(), engine(false)];
  for (const [e, promise] of [[withTools, "ONLY when the user asks"], [without, "you cannot save it"]] as const) {
    for (const facts of ["off", null] as const) {
      e.world.facts = facts;
      await e.turn("hello");
      expect(e.asked.at(-1)!.system).toContain("Automatic memory is OFF");
      expect(e.asked.at(-1)!.system).toContain(promise);
      expect(e.asked.at(-1)!.system).not.toContain("captured automatically");
    }
    e.world.facts = "on";
    await e.turn("hello");
    expect(e.asked.at(-1)!.system).toContain("captured automatically");
    expect(e.asked.at(-1)!.system).not.toContain("Automatic memory is OFF");
  }
  const needs = withTools.asked.map((a) => a.tools.find((t) => t.name === "memory_remember")!.inputSchema["required"]);
  expect(needs).toEqual([["fact", "request"], ["fact"], ["fact"]]);
});

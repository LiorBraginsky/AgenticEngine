import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryActionPort, MemoryStore, RuleBasedScanner, WriteGate } from "../memory/index.js";
import type { ModelClient, ModelEvent, ModelToolDef } from "../models/index.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import type { ReplyTextEvent } from "./provider.js";
import type { AutomaticFacts } from "./system-prompt.js";

const THREAD = "3c1d2e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const say: ModelEvent[] = [{ type: "text", delta: "Done." }, { type: "done", stopReason: "end", usage }];
const remember = (input: Record<string, unknown>): ModelEvent[] => [{ type: "tool_call", call: { id: crypto.randomUUID(), name: "memory_remember", input } }, { type: "done", stopReason: "tool_use", usage }];
const cleanups: Array<() => void> = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); });

function engine(tools = true) {
  const dir = mkdtempSync(join(tmpdir(), "facts-off-"));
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
  async function turn(text: string, save?: Record<string, unknown> | ModelEvent[], ordinals: string[] = []) {
    script = save === undefined ? [] : [Array.isArray(save) ? save : remember(save)];
    const heard: ReplyTextEvent[] = [];
    const slice = { threadId: THREAD, ordinalMap: new Map(ordinals.map((id, i) => [i + 1, id])) };
    const r = await agent.advance(
      { phase: "done", session_id: "s", messages: [], memoryActionSlice: slice },
      { type: "session_start", trigger: "user", text, client_session_id: "c" },
      { threadId: THREAD, onReplyText: (ev) => heard.push(ev) },
    );
    expect(r.ok).toBe(true);
    return { reply: r.nextState.messages.at(-1), heard };
  }
  return { world, turn, asked, store, facts: () => store.readDistilledFacts(10).map((f) => f.fact) };
}

for (const [said, input] of [
  ["Мій кіт Рудий сьогодні спить", { fact: "Кіт: Рудий" }],
  ["Запамʼятай: мій кіт Рудий", { fact: "Кіт: Рудий", request: "Запамʼятай" }],
  ["remember my cat is Rudy", { fact: "Cat: Rudy", request: "remember" }],
] as const) {
  test(`facts off, the model tries to save after "${said}": nothing is saved, shown, spoken or kept`, async () => {
    const e = engine();
    const { reply, heard } = await e.turn(said, input);
    expect(e.facts()).toEqual([]);
    expect(reply?.actions?.map((a) => [a.tool, a.outcome, a.label])).toStrictEqual([["memory_remember", "failed", undefined]]);
    expect(heard[0]).toEqual({ type: "round_end", toolUse: true, tools: [], unsaved: true });
    expect(e.store.readMemoryActionEvents(THREAD).map((ev) => [ev.outcome, ev.fact_text])).toEqual([["refused-switched_off", ""]]);
  });
}

test("facts off: a remembered fact is not changed on request either, and can still be forgotten", async () => {
  const e = engine();
  e.world.facts = "on";
  await e.turn("my bank is Mono", { fact: "Bank: Mono" });
  const id = e.store.readDistilledFacts(1)[0]!.id;
  e.world.facts = "off";
  await e.turn("change it, my bank is Privat", { fact: "Bank: Privat", replaces_ordinal: 1, expected_text: "Bank: Mono" }, [id]);
  expect(e.facts()).toEqual(["Bank: Mono"]);
  await e.turn("forget my bank", [{ type: "tool_call", call: { id: "f", name: "memory_forget", input: { ordinal: 1, expected_text: "Bank: Mono" } } }, { type: "done", stopReason: "tool_use", usage }], [id]);
  expect(e.facts()).toEqual([]);
});

test("the switch counts at once: off during the model's call refuses its save, on again saves", async () => {
  const e = engine();
  e.world.facts = "on";
  e.world.duringCall = () => { e.world.facts = "off"; };
  await e.turn("remember my cat is Rudy", { fact: "Cat: Rudy" });
  expect(e.facts()).toEqual([]);
  e.world.duringCall = () => {};
  e.world.facts = "on";
  await e.turn("my cat is Rudy", { fact: "Cat: Rudy" });
  expect(e.facts()).toEqual(["Cat: Rudy"]);
});

test("the model gets no tool to save with facts off, and is told what to answer to a request", async () => {
  for (const e of [engine(), engine(false)]) {
    const told = async (facts: AutomaticFacts) => {
      e.world.facts = facts;
      await e.turn("hello");
      const { system, tools } = e.asked.at(-1)!;
      return { system, saves: tools.some((t) => t.name === "memory_remember"), forgets: tools.some((t) => t.name === "memory_forget") };
    };
    const off = await told("off");
    expect(off.saves).toBe(false);
    expect(off.system).toContain("turn it on in Settings, on the Memory page");
    expect(off.system).not.toContain("captured automatically");
    expect(off.system).not.toContain("to remember a new one");
    const unanswered = await told(null);
    expect(unanswered.system).toContain("Automatic memory is OFF");
    expect(unanswered.system).toContain(unanswered.saves ? "ONLY when the user asks" : "you cannot save it");
    expect(unanswered.system).not.toContain("captured automatically");
    expect(unanswered.saves).toBe(unanswered.forgets);
    expect(off.forgets).toBe(unanswered.forgets);
    expect((await told("on")).system).toContain("captured automatically");
  }
});

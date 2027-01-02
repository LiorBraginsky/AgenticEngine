import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryActionPort, MemoryStore, RuleBasedScanner, WriteGate } from "../memory/index.js";
import type { ModelClient, ModelEvent, ModelMessage } from "../models/index.js";
import type { AutomaticFacts } from "./system-prompt.js";
import type { EngineToolPort } from "./engine-tools.js";
import { createLlmAgentProvider, MEMORY_CORRECTION_TEXT } from "./llm-agent-provider.js";

const THREAD = "3c1d2e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const say = (text: string): ModelEvent[] => [{ type: "text", delta: text }, { type: "done", stopReason: "end", usage }];
const call = (...calls: [name: string, input: unknown][]): ModelEvent[] => [
  ...calls.map(([name, input]): ModelEvent => ({ type: "tool_call", call: { id: crypto.randomUUID(), name, input } })),
  { type: "done", stopReason: "tool_use", usage },
];
const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); });

const settle = async (): Promise<void> => {
  for (let i = 0; i < 200; i++) await Promise.resolve();
};

function spokenTurn(script: ModelEvent[][], opts: { facts?: string[]; text?: string; slowReply?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "held-write-"));
  const store = new MemoryStore({ dataDir: dir });
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }), () => store.close());
  const scanner = new RuleBasedScanner();
  const ids = (opts.facts ?? []).map((fact) =>
    store.insertFact({ fact, canonical: fact.toLowerCase(), provenance: "thread:t", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: [] }, "test"));
  const heard: string[] = [];
  const reminders: unknown[] = [];
  const asked: ModelMessage[][] = [];
  const world = { automatic: "on" as AutomaticFacts, broken: false };
  let replyMayEnd: () => void = () => {};
  const replyEnd = opts.slowReply ? new Promise<void>((r) => (replyMayEnd = r)) : undefined;
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      asked.push(structuredClone(req.messages));
      const events = script.shift() ?? say("(nothing left)");
      if (events.length === 0) throw new Error("connection lost");
      if (asked.length > 1) await replyEnd;
      yield* events;
    },
  };
  const engineToolPort: EngineToolPort = {
    tools: () => [{ name: "remind", description: "d", inputSchema: { type: "object" } }],
    handles: (n) => n === "remind",
    call: async (_n, input) => (reminders.push(input), { content: '{"ok":true}', summary: "Did it" }),
  };
  let decide: (kept: boolean) => void = () => {};
  const window = new Promise<boolean>((r) => (decide = r));
  const turn = createLlmAgentProvider({ id: "llm", model, engineToolPort, automaticFacts: () => { if (world.broken) throw new Error("settings lost"); return world.automatic; }, memoryActionPort: new MemoryActionPort(store, new WriteGate(store, scanner), scanner) }).advance(
    { phase: "done", session_id: "s", messages: [], memoryActionSlice: { threadId: THREAD, ordinalMap: new Map(ids.map((id, i) => [i + 1, id])) } },
    { type: "session_start", trigger: "user", text: opts.text ?? "remember my cat is Rudy", client_session_id: "c" },
    { threadId: THREAD, turnKept: () => window, onReplyText: (ev) => { if (ev.type === "delta") heard.push(ev.text); } },
  );
  return {
    turn, heard, asked, reminders, world, ids, store,
    facts: () => store.readDistilledFacts(20).map((f) => f.fact).sort(),
    traces: () => store.readMemoryActionEvents(THREAD).map((e) => [e.action, e.outcome]),
    replyMayEnd: () => replyMayEnd(),
    phraseEnded: () => decide(true),
    phraseWentOn: () => decide(false),
  };
}

const RUDY = call(["memory_remember", { fact: "Cat: Rudy" }]);

test("the reply to a save is spoken while the phrase may still go on, and the fact is written only once the phrase has ended", async () => {
  const t = spokenTurn([RUDY, say("Got it.")]);
  await settle();
  expect(t.heard).toEqual(["Got it."]);
  expect([t.facts(), t.traces()]).toEqual([[], []]);
  t.phraseEnded();
  const r = await t.turn;
  expect([t.facts(), t.traces()]).toEqual([["Cat: Rudy"], [["remember", "applied"]]]);
  expect(r.ok && r.finalText).toBe("Got it.");
  const label = r.nextState.messages.at(-1)?.actions?.[0]?.label;
  expect(label).toMatchObject({ kind: "remembered", factId: t.store.readDistilledFacts(1)[0]!.id });
});

test("the person goes on after the reply was heard: nothing was written, changed or forgotten, and no trace is left", async () => {
  const t = spokenTurn(
    [call(["memory_remember", { fact: "City: Lviv", replaces_ordinal: 1, expected_text: "City: Kyiv" }], ["memory_forget", { ordinal: 2, expected_text: "Tea" }], ["memory_remember", { fact: "Cat: Rudy" }]), say("Done.")],
    { facts: ["City: Kyiv", "Tea"] },
  );
  await settle();
  expect(t.heard).toEqual(["Done."]);
  t.phraseWentOn();
  const r = await t.turn;
  expect(r.outbound.at(-1)).toMatchObject({ type: "session_end", reason: "cancelled" });
  expect(r.nextState.messages).toEqual([]);
  expect([t.facts(), t.traces(), t.store.readReplacedFacts(t.ids[0]!)]).toEqual([["City: Kyiv", "Tea"], [], []]);
});

test("the model hears a refusal at once, and it is recorded once", async () => {
  const t = spokenTurn([call(["memory_remember", { fact: "Tea" }]), say("Already noted.")], { facts: ["Tea"] });
  await settle();
  expect(t.heard).toEqual(["Already noted."]);
  expect(JSON.stringify(t.asked[1])).toContain("duplicate");
  t.phraseEnded();
  await t.turn;
  expect([t.facts(), t.traces()]).toEqual([["Tea"], [["remember", "refused-duplicate"]]]);
});

test("memory changed under the reply: the real outcome goes to the model, and its corrected reply is the one kept", async () => {
  const t = spokenTurn([call(["memory_forget", { ordinal: 1, expected_text: "Tea" }]), say("Forgotten."), say("I could not forget it: it was changed.")], { facts: ["Tea"] });
  await settle();
  expect(t.heard).toEqual(["Forgotten."]);
  t.store.editFactById(t.ids[0]!, "Green tea", { actor: "user" });
  t.phraseEnded();
  const r = await t.turn;
  expect(t.facts()).toEqual(["Green tea"]);
  expect(JSON.stringify(t.asked[2])).toContain("stale_target");
  expect(r.ok && r.finalText).toBe("I could not forget it: it was changed.");
});

test("automatic memory turned off before the phrase ended: the held save is refused", async () => {
  const t = spokenTurn([RUDY, say("Got it."), say("I did not save it.")], { text: "my cat is Rudy" });
  await settle();
  t.world.automatic = "off";
  t.phraseEnded();
  const r = await t.turn;
  expect(t.facts()).toEqual([]);
  expect(r.ok && r.finalText).toBe("I did not save it.");
});

test("a tool other than memory still waits for the end of the phrase, also after a held save", async () => {
  const t = spokenTurn([RUDY, call(["remind", { what: "feed" }]), say("Both done.")]);
  await settle();
  expect([t.heard, t.reminders, t.facts()]).toEqual([[], [], []]);
  t.phraseEnded();
  await t.turn;
  expect([t.heard, t.reminders, t.facts()]).toEqual([["Both done."], [{ what: "feed" }], ["Cat: Rudy"]]);
});

const BROKEN: ModelEvent[] = [{ type: "error", kind: "unavailable", detail: "down" }];

test("the model breaks off while a save is held: the turn waits for the phrase, and a phrase that went on ends cancelled", async () => {
  const t = spokenTurn([RUDY, BROKEN]);
  let ended = false;
  void t.turn.then(() => (ended = true));
  await settle();
  expect(ended).toBe(false);
  t.phraseWentOn();
  const r = await t.turn;
  expect(r.outbound.at(-1)).toMatchObject({ reason: "cancelled" });
  expect([r.nextState.messages, t.facts()]).toEqual([[], []]);
  const kept = spokenTurn([RUDY, BROKEN]);
  kept.phraseEnded();
  expect((await kept.turn).ok).toBe(false);
  expect(kept.facts()).toEqual(["Cat: Rudy"]);
});

for (const [how, broken] of [["reports an error", BROKEN], ["throws", []]] as const) {
  test(`the corrected reply cannot be made, the model ${how}: Engine takes the confirmation back in its own words`, async () => {
    const t = spokenTurn([call(["memory_forget", { ordinal: 1, expected_text: "Tea" }]), say("Forgotten."), [...broken]], { facts: ["Tea"] });
    await settle();
    t.store.editFactById(t.ids[0]!, "Green tea", { actor: "user" });
    t.phraseEnded();
    const r = await t.turn;
    expect(r.ok && r.finalText).toBe(MEMORY_CORRECTION_TEXT);
  });
}

test("the fact was pinned by the user meanwhile: a second fact beside it is not passed off as a change", async () => {
  const t = spokenTurn([call(["memory_remember", { fact: "City: Lviv", replaces_ordinal: 1, expected_text: "City: Kyiv" }]), say("Changed."), say("Saved beside your own note.")], { facts: ["City: Kyiv"] });
  await settle();
  t.store.editFactById(t.ids[0]!, "City: Kyiv", { actor: "user" });
  t.phraseEnded();
  const r = await t.turn;
  expect(r.ok && r.finalText).toBe("Saved beside your own note.");
});

test("a refused change may be tried again, also when the model repeats its call id", async () => {
  const again = (expected_text: string): ModelEvent[] => [{ type: "tool_call", call: { id: "call_0", name: "memory_forget", input: { ordinal: 1, expected_text } } }, { type: "done", stopReason: "tool_use", usage }];
  const t = spokenTurn([again("Coffee"), again("Tea"), say("Forgotten.")], { facts: ["Tea"] });
  t.phraseEnded();
  await t.turn;
  expect([t.facts(), t.traces()]).toEqual([[], [["forget", "refused-stale_target"], ["forget", "applied"]]]);
});

test("the real write breaks while the model is still speaking: the turn ends as failed, and nothing escapes it", async () => {
  const t = spokenTurn([RUDY, say("Got it.")], { slowReply: true });
  await settle();
  t.world.broken = true;
  t.phraseEnded();
  await new Promise((r) => setImmediate(r));
  t.replyMayEnd();
  const r = await t.turn;
  expect(r.ok).toBe(false);
  expect(t.facts()).toEqual([]);
});

test("a save refused after an empty reply and a second ask is still corrected when the correction itself fails", async () => {
  const t = spokenTurn([RUDY, say(""), say("Got it."), [...BROKEN]], { text: "my cat is Rudy" });
  await settle();
  expect(t.heard).toEqual(["Got it."]);
  t.world.automatic = "off";
  t.phraseEnded();
  const r = await t.turn;
  expect(t.facts()).toEqual([]);
  expect(r.ok && r.finalText).toBe(MEMORY_CORRECTION_TEXT);
});

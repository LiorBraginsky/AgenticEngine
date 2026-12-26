import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeTurnRecords } from "./action-records.js";
import { applyFactOp } from "./apply-fact-op.js";
import type { EmbeddingProvider } from "./embedding/embedding-provider.js";
import { HybridRanker } from "./embedding/hybrid-ranker.js";
import { encodeVector } from "./embedding/vector-codec.js";
import { BLOCK_CHARS_MAX, FactsBlocks, LOCAL_BLOCK_CHARS_MAX } from "./facts-block.js";
import { FOUND_CHARS_MAX } from "./facts-for-turn.js";
import { MemoryActionPort } from "./memory-action-port.js";
import { DumbTailProvider } from "./providers/dumb-tail-provider.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { MemoryStore } from "./store.js";
import { SwappableMemoryProvider } from "./swappable-memory-provider.js";
import { ThreadLifecycle } from "./thread-lifecycle.js";
import { WriteGate } from "./write-gate.js";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); });

const ALLERGY = "I am allergic to penicillin";

const FACTS_CHARS_MAX = BLOCK_CHARS_MAX + FOUND_CHARS_MAX;

function talk(embedding: EmbeddingProvider | null = null, model = { blockChars: BLOCK_CHARS_MAX }) {
  const dataDir = mkdtempSync(join(tmpdir(), "facts-for-turn-"));
  const store = new MemoryStore({ dataDir });
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }), () => store.close());
  store.setFactRanker(new HybridRanker(store, embedding));
  const scanner = new RuleBasedScanner();
  const clock = { now: 1_000_000 };
  const gate = new WriteGate(store, scanner);
  const port = new MemoryActionPort(store, gate, scanner);
  const lifecycle = new ThreadLifecycle(store, gate, new SwappableMemoryProvider(new DumbTailProvider()), undefined, undefined, new FactsBlocks(() => model.blockChars, () => clock.now));
  const threadId = store.createThread();
  const noticed = (count: number, about: (i: number) => string = (i) => `Colleague number ${i} plays chess on Saturdays`, savedBy = "smart"): string[] =>
    Array.from({ length: count }, (_, i) =>
      store.insertFact({ fact: about(i), canonical: about(i).toLowerCase(), topics: [], provenance: "thread:t", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }, savedBy));
  const remember = (fact: string) => port.remember({ threadId, ordinalMap: new Map(), actionsUsed: 0 }, { fact });
  const turn = async (text: string) => {
    const begun = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text, thread_id: threadId });
    const facts = begun.priorMessages.slice(0, begun.injectedFactIds.length).map((m) => m.content.replace("[remembered] ", ""));
    const forget = (fact: string) =>
      port.forget({ threadId, ordinalMap: new Map(begun.injectedFactIds.map((id, i) => [i + 1, id])), actionsUsed: 0 }, { ordinal: facts.indexOf(fact) + 1, expected_text: fact });
    const lasting = facts.slice(0, begun.lastingCount);
    const sent = JSON.stringify(begun.priorMessages.slice(0, begun.lastingCount));
    return { facts, lasting, sent, atEnd: facts.slice(lasting.length), ids: begun.injectedFactIds, forget };
  };
  return { store, clock, lifecycle, port, threadId, noticed, remember, turn };
}

test("while everything Engine knows is short, every fact is in every turn", async () => {
  const t = talk();
  t.noticed(40);
  expect((await t.turn("hello")).facts).toHaveLength(40);
});

test("a fact the person just asked to remember is in the next turn, also when many facts were edited by hand", async () => {
  const t = talk();
  for (const id of t.noticed(200)) t.store.editFactById(id, `${t.store.readFactById(id)!.fact}, corrected`, { actor: "user" });
  expect(t.remember(ALLERGY)).toMatchObject({ ok: true, message: "Remembered." });
  expect((await t.turn("hello")).facts).toContain(ALLERGY);
});

test("a question that does not name it still gets what the person asked to remember, under two thousand newer facts", async () => {
  const t = talk();
  t.remember(ALLERGY);
  t.noticed(2_000);
  expect((await t.turn("which medicine for a headache?")).facts).toContain(ALLERGY);
});

test("what the person asked to remember keeps its place after Engine made the fact more exact by itself", async () => {
  const t = talk();
  const saved = t.remember(ALLERGY);
  if (!saved.ok || saved.action === "search") throw new Error("not saved");
  const record = { kind: "remembered" as const, place: "Memory", summary: "Remembered a fact", outcome: "done" as const, link: saved.factId!, count: 1 };
  writeTurnRecords(t.store.rawDb(), { replyId: "reply", records: [record], userIds: [], replaced: [], now: Date.now() });
  applyFactOp(t.store, { op: "replace", fact: `${ALLERGY} and nuts`, canonical: "", topics: [], provenance: "thread:t", targetId: saved.factId!, expectedTargetText: ALLERGY }, "smart");
  t.noticed(300);
  expect((await t.turn("which medicine for a headache?")).facts).toContain(`${ALLERGY} and nuts`);
});

test("an old fact Engine only noticed is in the turn whose question is about it", async () => {
  const t = talk();
  t.noticed(1, () => "Sister Olena gets married in Odesa on a Saturday in June");
  t.noticed(300);
  expect((await t.turn("when is Olena in Odesa?")).facts).toContain("Sister Olena gets married in Odesa on a Saturday in June");
  expect((await t.turn("hello")).facts).not.toContain("Sister Olena gets married in Odesa on a Saturday in June");
});

test("a fact that shares no word with the question is found by meaning", async () => {
  const model = "by-topic";
  const vector = (text: string): Float32Array => new Float32Array(/peanut|snack/.test(text) ? [1, 0] : [0, 1]);
  const t = talk({ id: "topics", modelId: model, dims: 2, embed: async (texts) => texts.map(vector) });
  const ids = [...t.noticed(1, () => "Has a peanut allergy"), ...t.noticed(300)];
  for (const id of ids) t.store.upsertFactEmbedding(id, model, 2, encodeVector(vector(t.store.readFactById(id)!.fact)));
  expect((await t.turn("suggest a snack")).facts).toContain("Has a peanut allergy");
});

test("the facts of a turn stay within one total size, and their ids stand in the same order", async () => {
  const t = talk();
  t.noticed(300, (i) => `Asked to keep note ${i} about the summer house`, "agent");
  t.noticed(1_000);
  const { facts, ids } = await t.turn("tell me about the summer house and chess");
  expect(facts.join("\n").length).toBeLessThanOrEqual(FACTS_CHARS_MAX);
  expect(facts.length).toBeGreaterThan(40);
  expect(ids.map((id) => t.store.readFactById(id)!.fact)).toEqual(facts);
});

test("an old fact can be forgotten by voice, at once or after Engine asked which one", async () => {
  const t = talk();
  t.noticed(1, () => "Collects vinyl records");
  t.noticed(1, () => "Drives a blue Volvo");
  t.noticed(300);
  expect((await t.turn("forget that I collect vinyl")).forget("Collects vinyl records")).toMatchObject({ ok: true, message: "Forgotten." });
  t.store.appendMessages(t.threadId, [
    { role: "user", content: "clean up what you know about me" },
    { role: "assistant", content: "Shall I forget that you drive a blue Volvo?" },
  ], "s");
  const yes = await t.turn("yes please");
  expect(yes.facts).not.toContain("Collects vinyl records");
  expect(yes.forget("Drives a blue Volvo")).toMatchObject({ ok: true, message: "Forgotten." });
});

test("a turn does not wait for a search by meaning that is not ready: the words of the question choose", async () => {
  const t = talk({ id: "loading", modelId: "loading", dims: 2, embed: () => new Promise(() => {}) });
  t.noticed(1, () => "Collects vinyl records");
  t.noticed(300);
  expect((await t.turn("which vinyl do I have?")).facts).toContain("Collects vinyl records");
});

test("a fact deleted while the facts were being chosen is not in the turn", async () => {
  let onSearch = (): void => {};
  const t = talk({ id: "slow", modelId: "slow", dims: 2, embed: async () => { onSearch(); return null; } });
  const [gone] = t.noticed(1, () => "Collects vinyl records");
  t.noticed(300);
  onSearch = () => { t.store.forgetFactById(gone!); };
  expect((await t.turn("which vinyl do I have?")).facts).not.toContain("Collects vinyl records");
});

test("a very long note the person asked to keep is used, cut with a mark, and can still be forgotten", async () => {
  const t = talk();
  const note = `Boat manual: ${"check the ropes and the engine oil. ".repeat(180)}`.trim();
  expect(note.length).toBeGreaterThan(BLOCK_CHARS_MAX);
  expect(t.remember(note)).toMatchObject({ ok: true });
  const turn = await t.turn("what does the boat manual say?");
  expect(turn.facts).toHaveLength(1);
  expect(turn.facts[0]).toStartWith("Boat manual: check the ropes");
  expect(turn.facts[0]).toMatch(/… \[cut here: \d+ more characters are saved in Memory\]$/);
  expect(turn.forget(turn.facts[0]!)).toMatchObject({ ok: true, message: "Forgotten." });
});

test("a long note shown cut can be corrected in the conversation, and the part not shown stays", async () => {
  const t = talk();
  const note = `Boat manual: ${"check the ropes and the engine oil. ".repeat(60)}The key is under the bench.`;
  t.remember(note);
  t.noticed(300);
  const turn = await t.turn("what does the boat manual say?");
  const shown = turn.facts.find((f) => f.startsWith("Boat manual"))!;
  expect(shown).toContain("[cut here:");
  const correct = (fact: string) =>
    t.port.remember({ threadId: t.threadId, ordinalMap: new Map([[1, turn.ids[turn.facts.indexOf(shown)]!]]), actionsUsed: 0 }, { fact, replaces_ordinal: 1, expected_text: shown });
  expect(correct("Boat manual: check the ropes only")).toMatchObject({ ok: false, message: expect.stringContaining("[cut here]") });
  expect(correct(shown.replace("Boat manual", "Yacht manual"))).toMatchObject({ ok: true, message: "Remembered." });
  const saved = t.store.readInjectableFacts(1_000).map((f) => f.fact);
  expect(saved).toContain(note.replace("Boat manual", "Yacht manual"));
  expect(saved).not.toContain(note);
});

test("a longer note just asked for is in the next turn too, also when many facts were edited by hand", async () => {
  const t = talk();
  for (const id of t.noticed(200)) t.store.editFactById(id, `${t.store.readFactById(id)!.fact}, corrected`, { actor: "user" });
  const note = `Door code ${"and which key to turn first ".repeat(25)}`.trim();
  t.remember(note);
  expect((await t.turn("hello")).facts).toContain(note);
});

test("long facts that fit the question do not push out what the person asked to remember", async () => {
  const t = talk();
  t.remember(ALLERGY);
  t.noticed(8, (i) => `Headache diary ${i}: ${"slept badly and drank coffee. ".repeat(180)}`);
  const { facts } = await t.turn("which medicine for a headache?");
  expect(facts).toContain(ALLERGY);
  expect(facts.some((f) => f.startsWith("Headache diary"))).toBe(true);
});

test("the newest fact is in the turn, however many facts fit the question or were asked for", async () => {
  for (const savedBy of ["smart", "agent"]) {
    const t = talk({ id: "same", modelId: "same", dims: 2, embed: async (texts) => texts.map(() => new Float32Array([1, 0])) });
    for (const id of t.noticed(300, (i) => `Summer house note ${i}`, savedBy)) t.store.upsertFactEmbedding(id, "same", 2, encodeVector(new Float32Array([1, 0])));
    t.noticed(1, () => "Moved to Lviv today");
    expect((await t.turn("tell me about the summer house")).facts).toContain("Moved to Lviv today");
  }
});

test("newer facts leave room for everything the person asked to remember, up to the whole size", async () => {
  const t = talk();
  const kept = t.noticed(40, (i) => `Asked to keep note ${i} about the garden`, "agent");
  t.noticed(400);
  const { ids } = await t.turn("hello");
  expect(kept.filter((id) => !ids.includes(id))).toEqual([]);
});

test("more than twenty facts can be found by meaning for one question", async () => {
  const vector = (text: string): Float32Array => new Float32Array(/peanut|snack/.test(text) ? [1, 0] : [0, 1]);
  const t = talk({ id: "topics", modelId: "topics", dims: 2, embed: async (texts) => texts.map(vector) });
  const about = t.noticed(30, (i) => `Dish ${i} has peanuts`);
  for (const id of [...about, ...t.noticed(300)]) t.store.upsertFactEmbedding(id, "topics", 2, encodeVector(vector(t.store.readFactById(id)!.fact)));
  const { ids } = await t.turn("suggest a snack");
  expect(about.filter((id) => !ids.includes(id))).toEqual([]);
});

const MINUTE = 60_000;

test("a whole life of ordinary facts is in every turn, not only the ones that fit the question", async () => {
  const t = talk();
  t.noticed(95);
  const { lasting, atEnd } = await t.turn("hello");
  expect(lasting).toHaveLength(95);
  expect(atEnd).toEqual([]);
});

test("a fact saved during the conversation stands at the end and leaves the lasting facts as they were, until the talk pauses", async () => {
  const t = talk();
  t.noticed(40);
  const first = await t.turn("hello");
  t.remember(ALLERGY);
  for (let i = 0; i < 3; i++) {
    t.clock.now += 4 * MINUTE;
    const next = await t.turn("and then?");
    expect(next.lasting).toEqual(first.lasting);
    expect(next.atEnd).toEqual([ALLERGY]);
  }
  t.clock.now += 5 * MINUTE;
  const later = await t.turn("hello again");
  expect(later.lasting).toHaveLength(41);
  expect(later.lasting).toContain(ALLERGY);
  expect(later.atEnd).toEqual([]);
});

test("a forgotten or corrected fact leaves the lasting facts in the very next turn", async () => {
  const t = talk();
  const [corrected] = t.noticed(1, () => "Drives a blue Volvo");
  t.noticed(1, () => "Collects vinyl records");
  t.noticed(40);
  const first = await t.turn("forget the vinyl");
  expect(first.lasting).toContain("Collects vinyl records");
  expect(first.forget("Collects vinyl records")).toMatchObject({ ok: true });
  expect((await t.turn("and now?")).facts).not.toContain("Collects vinyl records");
  t.store.editFactById(corrected!, "Drives a red Volvo", { actor: "user" });
  const { facts } = await t.turn("and my car?");
  expect(facts).toContain("Drives a red Volvo");
  expect(facts).not.toContain("Drives a blue Volvo");
});

test("when there are more facts than fit, the question changes only a few found ones at the end, none of them twice", async () => {
  const t = talk();
  t.noticed(60, (i) => `Summer house note ${i}`);
  t.noticed(1, () => "Collects vinyl records of Ukrainian jazz from the seventies, mostly first presses");
  t.noticed(300);
  const house = await t.turn("tell me about the summer house");
  const vinyl = await t.turn("which vinyl do I have?");
  expect(vinyl.lasting).toEqual(house.lasting);
  expect(house.atEnd.filter((f) => f.startsWith("Summer house note")).length).toBeGreaterThan(10);
  expect(house.atEnd.join("").length).toBeLessThanOrEqual(FOUND_CHARS_MAX);
  expect(vinyl.atEnd).toContain("Collects vinyl records of Ukrainian jazz from the seventies, mostly first presses");
  for (const { ids } of [house, vinyl]) expect(new Set(ids).size).toBe(ids.length);
});

test("a small local model gets fewer lasting facts, and changing the model changes them at once", async () => {
  const model = { blockChars: LOCAL_BLOCK_CHARS_MAX };
  const t = talk(null, model);
  t.noticed(300);
  const small = (await t.turn("hello")).lasting;
  expect(small.join("\n").length).toBeLessThanOrEqual(LOCAL_BLOCK_CHARS_MAX);
  model.blockChars = BLOCK_CHARS_MAX;
  expect((await t.turn("hello")).lasting.length).toBeGreaterThan(2 * small.length);
});

test("many facts saved in one conversation move to the lasting ones instead of growing the end without limit", async () => {
  const t = talk();
  t.noticed(10);
  await t.turn("hello");
  t.noticed(60, (i) => `Bought item number ${i} for the new kitchen`);
  const { lasting, atEnd } = await t.turn("hello");
  expect(lasting).toHaveLength(70);
  expect(atEnd).toEqual([]);
});

test("a long note shown whole can be corrected in the conversation", async () => {
  const t = talk();
  const note = `Boat manual: ${"check the ropes and the engine oil. ".repeat(60)}`.trim();
  t.remember(note);
  const turn = await t.turn("what does the boat manual say?");
  expect(turn.facts).toEqual([note]);
  const corrected = t.port.remember(
    { threadId: t.threadId, ordinalMap: new Map([[1, turn.ids[0]!]]), actionsUsed: 0 },
    { fact: "Boat manual: check the ropes only", replaces_ordinal: 1, expected_text: note },
  );
  expect(corrected).toMatchObject({ ok: true, message: "Remembered." });
  expect((await t.turn("and now?")).facts).toEqual(["Boat manual: check the ropes only"]);
});

test("lasting facts are sent letter for letter the same while the talk goes on, also when one is saved again unchanged", async () => {
  const t = talk();
  const [id] = t.noticed(3);
  t.store.rawDb().query("UPDATE distilled_facts SET derived_at = ?").run(Date.UTC(2020, 0, 15));
  const first = await t.turn("hello");
  expect(first.sent).toContain("2020-01");
  t.store.editFactById(id!, t.store.readFactById(id!)!.fact, { actor: "user" });
  expect((await t.turn("and then?")).sent).toBe(first.sent);
});

test("the pause is counted from the end of the last reply, not from its question", async () => {
  const t = talk();
  t.noticed(5);
  await t.turn("do a long piece of work");
  t.remember(ALLERGY);
  t.clock.now += 6 * MINUTE;
  t.lifecycle.endTurn(t.threadId, "s", []);
  expect((await t.turn("thanks")).atEnd).toEqual([ALLERGY]);
});

test("a small local model does not get a long list at the end either", async () => {
  const t = talk(null, { blockChars: LOCAL_BLOCK_CHARS_MAX });
  t.noticed(100);
  await t.turn("hello");
  t.noticed(25, (i) => `Bought item number ${i} for the new kitchen`);
  const { facts } = await t.turn("hello");
  expect(facts.join("\n").length).toBeLessThanOrEqual(LOCAL_BLOCK_CHARS_MAX + FOUND_CHARS_MAX);
});

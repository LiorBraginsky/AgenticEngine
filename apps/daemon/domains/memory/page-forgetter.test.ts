import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeTurnRecords } from "./action-records.js";
import { ConversationPages } from "./conversation-page.js";
import { encodeVector } from "./embedding/vector-codec.js";
import { MemoryActionPort } from "./memory-action-port.js";
import { PageForgetter } from "./page-forgetter.js";
import type { PageLine } from "./page-lines.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { MemoryStore } from "./store.js";
import { WriteGate } from "./write-gate.js";

const cleanups: (() => unknown)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); });

const MEANINGS: [RegExp, number[]][] = [[/peanut|арахіс/i, [1, 0, 0]], [/lisbon/i, [0, 1, 0]]];
const vectorOf = (text: string): Float32Array => new Float32Array(MEANINGS.find(([about]) => about.test(text))?.[1] ?? [0, 0, 1]);
const byMeaning = { modelId: "test", embed: (texts: string[]) => Promise.resolve(texts.map(vectorOf)) };
const NOW = Date.parse("2026-03-05T09:00:00Z");

function setup(embedding: ConstructorParameters<typeof PageForgetter>[0]["embedding"]) {
  const dataDir = mkdtempSync(join(tmpdir(), "page-forgetter-"));
  const store = new MemoryStore({ dataDir });
  cleanups.push(() => { store.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const db = store.rawDb();
  const pages = ConversationPages.open(db, () => store.purgeErasedText())!;
  const main = store.createThread();
  const world = { on: true };
  const turns = new Map<string, number>();
  const say = (content: string, { thread = main, role = "user", session = "s", at = NOW }: { thread?: string; role?: "user" | "assistant"; session?: string; at?: number } = {}): string => {
    const id = crypto.randomUUID();
    const turn = turns.get(thread) ?? 0;
    turns.set(thread, turn + 1);
    db.query("INSERT INTO messages (id, session_id, thread_id, role, content, turn_index, created_at) VALUES (?,?,?,?,?,?,?)").run(id, session, thread, role, content, turn, at);
    db.query("INSERT INTO message_embeddings (message_id, vector, dims, model_id, created_at) VALUES (?,?,?,?,?)").run(id, encodeVector(vectorOf(content)), 3, "test", NOW);
    return id;
  };
  const forgetter = new PageForgetter({ pages, store, embedding, setting: () => ({ on: world.on, since: world.on ? NOW : null }) });
  const work: Promise<void>[] = [];
  const gate = new WriteGate(store, new RuleBasedScanner(), (id, fact) => void work.push(forgetter.forget(id, fact)));
  const page = (texts: string[]): void => {
    const messageId = say("covered");
    pages.save(main, { throughTurn: turns.get(main)! - 1, lines: texts.map((text): PageLine => ({ id: crypto.randomUUID(), section: "details", text, messageId, day: "2026-03-05" })) }, "m", NOW);
  };
  const lines = (): string[] | undefined => pages.read(main)?.lines.map((l) => l.text);
  const toRead = (thread = main): string[] => pages.messages(thread, { afterTurn: pages.read(thread)?.throughTurn ?? -1, throughTurn: 1_000, since: 0, max: 100 }).map((m) => m.text);
  const saveFact = (fact: string): string => store.insertFact({ fact, provenance: `thread:${main}`, authored_by: "machine", canonical: "x", topics: [], scope: "global", expiry: null, confidence: 1 }, "v");
  const erase = (id: string): void => gate.forgetFactById(id, { actor: "human", authored_by: "human" });
  const settled = async (): Promise<void> => { await Promise.all(work); };
  const forget = (fact: string): Promise<void> => { erase(saveFact(fact)); return settled(); };
  return { db, erase, forget, forgetter, lines, page, saveFact, say, settled, store, toRead, world };
}

test("a forgotten fact leaves the page and the messages the page has not read yet, in another language and another thread too", async () => {
  const w = setup(byMeaning);
  const other = w.store.createThread();
  w.page(["No peanuts at dinner.", "Trip to Lisbon in May."]);
  w.say("У мене алергія на арахіс.");
  w.say("Book Lisbon");
  w.say("Peanuts make me ill", { thread: other });
  await w.forget("Allergic to peanuts");
  expect(w.lines()).toStrictEqual(["Trip to Lisbon in May."]);
  expect(w.toRead()).toStrictEqual(["Book Lisbon"]);
  expect(w.toRead(other)).toStrictEqual([]);
});

test("one sentence of a long message is enough, when it shares a word with the fact", async () => {
  const w = setup(byMeaning);
  w.say("Lisbon is lovely in May.\nBy the way, peanuts make me ill.");
  await w.forget("Allergic to peanuts");
  expect(w.toRead()).toStrictEqual([]);
});

test("the message that asked to forget and its reply never feed the page, and what is said later does", async () => {
  const w = setup(byMeaning);
  await w.forget("Allergic to peanuts");
  w.say("Hello");
  w.say("Hi", { role: "assistant" });
  w.say("Forget that I can't eat peanuts");
  const reply = w.say("Done, peanuts are forgotten", { role: "assistant" });
  writeTurnRecords(w.db, { replyId: reply, records: [{ kind: "forgot", place: "Memory", summary: "Forgot a fact", outcome: "done", count: 1 }], userIds: [], replaced: [], now: NOW });
  w.say("Add peanuts to the party list");
  expect(w.toRead()).toStrictEqual(["Hello", "Hi", "Add peanuts to the party list"]);
});

test("when the reply after a forgetting failed, the message that asked is still left out, and a refused forgetting hides nothing", async () => {
  const w = setup(byMeaning);
  w.db.query("INSERT INTO memory_action_events (id, thread_id, action, outcome, fact_text, actor, created_at) VALUES ('e', (SELECT thread_id FROM threads LIMIT 1), 'forget', 'applied', '', 'agent', ?)").run(NOW);
  w.say("Forget that I can't eat peanuts");
  w.say("Are you there?");
  const reply = w.say("I can't remove that one", { role: "assistant" });
  writeTurnRecords(w.db, { replyId: reply, records: [{ kind: "forgot", place: "Memory", summary: "Forgot a fact", outcome: "failed", count: 1 }], userIds: [], replaced: [], now: NOW });
  expect(w.toRead()).toStrictEqual(["Are you there?", "I can't remove that one"]);
});

test("an answered forgetting does not hide a later message whose reply failed, and news from Engine does not count as its answer", async () => {
  const w = setup(byMeaning);
  const applied = (at: number): unknown => w.db.query("INSERT INTO memory_action_events (id, thread_id, action, outcome, fact_text, actor, created_at) VALUES (?, (SELECT thread_id FROM threads LIMIT 1), 'forget', 'applied', '', 'agent', ?)").run(`e${at}`, at);
  applied(NOW);
  w.say("Forget the cat");
  const reply = w.say("Done", { role: "assistant" });
  writeTurnRecords(w.db, { replyId: reply, records: [{ kind: "forgot", place: "Memory", summary: "Forgot a fact", outcome: "done", count: 1 }], userIds: [], replaced: [], now: NOW });
  w.page([]);
  w.say("The trip is moved to June", { at: NOW + 1 });
  w.say("Hello?", { at: NOW + 2 });
  applied(NOW + 3);
  w.say("Forget that I can't eat peanuts", { at: NOW + 4 });
  w.say("Your task is ready", { role: "assistant", session: "news", at: NOW + 5 });
  expect(w.toRead()).toStrictEqual(["The trip is moved to June", "Hello?", "Your task is ready"]);
});

test("a fact that much of the conversation is about is still found, with and without a language model", async () => {
  for (const embedding of [byMeaning, null]) {
    const w = setup(embedding);
    w.page(["Allergic to peanuts", "Trip to Lisbon in May."]);
    for (let i = 0; i < 40; i++) w.say(i % 5 < 2 ? "Lisbon in May. I am allergic to peanuts." : "Lisbon in May.");
    await w.forget("Allergic to peanuts");
    expect(w.lines()).toStrictEqual(["Trip to Lisbon in May."]);
    expect(new Set(w.toRead())).toStrictEqual(new Set(["Lisbon in May."]));
  }
});

test("stopping ends a long search quickly, and what it had not read yet is decided by its words", async () => {
  let asked = 0;
  const w = setup({ ...byMeaning, embed: (texts) => { asked++; return byMeaning.embed(texts); } });
  w.page(["No peanuts at dinner.", "Trip to Lisbon in May."]);
  w.erase(w.saveFact("Allergic to peanuts"));
  await w.forgetter.stop();
  expect(asked).toBeLessThanOrEqual(1);
  expect(w.lines()).toStrictEqual(["Trip to Lisbon in May."]);
});

test("a forgetting that was taken back changes nothing, and the real one after it is done once", async () => {
  let asked = 0;
  const w = setup({ ...byMeaning, embed: (texts) => { asked++; return byMeaning.embed(texts); } });
  w.page(["No peanuts at dinner."]);
  const id = w.saveFact("Allergic to peanuts");
  const port = new MemoryActionPort(w.store, new WriteGate(w.store, new RuleBasedScanner()), new RuleBasedScanner());
  port.rehearse(() => w.erase(id));
  await w.settled();
  expect(w.lines()).toStrictEqual(["No peanuts at dinner."]);
  expect(asked).toBe(0);

  port.rehearse(() => w.erase(id));
  w.erase(id);
  await w.settled();
  expect(w.lines()).toStrictEqual([]);
  expect(asked).toBe(2);
});

test("with summaries off nothing is searched", async () => {
  let asked = 0;
  const w = setup({ ...byMeaning, embed: (texts) => { asked++; return byMeaning.embed(texts); } });
  w.world.on = false;
  w.say("Peanuts make me ill");
  await w.forget("Allergic to peanuts");
  expect(asked).toBe(0);
});

test("a long conversation is searched without reading its messages again, and other work goes on meanwhile", async () => {
  let asked = 0;
  const w = setup({ ...byMeaning, embed: (texts) => { asked++; return byMeaning.embed(texts); } });
  w.page(["A quiet room.", "Trip to Lisbon in May.", "No peanuts at dinner."]);
  for (let i = 0; i < 150; i++) w.say(`Note ${i}. Nothing special.`);
  let ticks = 0;
  const beat = setInterval(() => { ticks++; }, 0);
  cleanups.push(() => clearInterval(beat));
  await w.forget("Allergic to peanuts");
  expect(asked).toBe(4);
  expect(ticks).toBeGreaterThan(0);
});

test("without a language model of its own the words decide", async () => {
  for (const embedding of [null, { modelId: "test", embed: () => Promise.resolve(null) }]) {
    const w = setup(embedding);
    w.page(["Поїздка до Львова в січні.", "Музика під час роботи."]);
    await w.forget("Їде до Львову 14 січня");
    expect(w.lines()).toStrictEqual(["Музика під час роботи."]);
  }
});

test("when the language model of its own fails, the words decide", async () => {
  const w = setup({ ...byMeaning, embed: () => Promise.reject(new Error("no peanuts")) });
  w.page(["No peanuts at dinner.", "Trip to Lisbon in May."]);
  await w.forget("Allergic to peanuts");
  expect(w.lines()).toStrictEqual(["Trip to Lisbon in May."]);
});

test("how near a line has to be to the forgotten fact: less when they share a word", async () => {
  const near = (cos: number): Float32Array => new Float32Array([cos, Math.sqrt(1 - cos * cos), 0]);
  const vectors = new Map([["Allergic to peanuts", near(1)], ["No nuts for me.", near(0.4)], ["Trip to Lisbon in May.", near(0.32)], ["No peanuts at dinner.", near(0.32)], ["A film about peanuts.", near(0.2)]]);
  const w = setup({ modelId: "test", embed: (texts) => Promise.resolve(texts.map((t) => vectors.get(t)!)) });
  w.page([...vectors.keys()].slice(1));
  await w.forget("Allergic to peanuts");
  expect(w.lines()).toStrictEqual(["Trip to Lisbon in May.", "A film about peanuts."]);
});

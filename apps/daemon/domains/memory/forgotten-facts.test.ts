import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@agentic/kernel";
import { ConsolidationHook } from "./consolidation-hook.js";
import { registerDistiller } from "./distiller-registration.js";
import { Hatch } from "./hatch.js";
import { MemoryActionPort } from "./memory-action-port.js";
import type { FactOp, MemoryProvider } from "./memory-provider.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { MemoryStore } from "./store.js";
import { WriteGate } from "./write-gate.js";

const PERSON = { actor: "user", authored_by: "human" } as const;
const WORD = "canarybird";
const cleanups: Array<() => void> = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); });

function newDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "forgotten-facts-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function engine(dir = newDir()) {
  const store = new MemoryStore({ dataDir: dir });
  cleanups.push(() => store.close());
  const scanner = new RuleBasedScanner();
  const gate = new WriteGate(store, scanner);
  const hook = new ConsolidationHook(store);
  let ops: FactOp[] = [];
  const provider: MemoryProvider = {
    id: "scripted",
    distill: async (s, threadId) => ({ threadId, ops, candidateIds: [], distilledThroughMarker: s.readThreadMarker(threadId), distilledThroughTurn: s.maxTurnIndex(threadId) }),
    retrieve: async () => ({ messages: [], injectedFactIds: [] }),
  };
  registerDistiller(hook, store, provider, scanner);
  const thread = store.createThread();
  return {
    dir, store, thread,
    window: new Hatch(store, gate),
    port: new MemoryActionPort(store, gate, scanner),
    ctx: (ids: string[] = []) => ({ threadId: thread, ordinalMap: new Map(ids.map((id, i) => [i + 1, id])), actionsUsed: 0 }),
    facts: () => store.readDistilledFacts(20).map((f) => f.fact),
    async takeOut(fact: string, canonical: string): Promise<void> {
      ops = [{ op: "new", fact, canonical, topics: [] }];
      store.appendMessages(thread, [{ role: "user", content: "and one more thing" }], "s");
      await hook.dismiss([thread]);
    },
  };
}

function onDisk(dir: string): string[] {
  return ["memory.sqlite", "memory.sqlite-wal"].filter((f) => existsSync(join(dir, f)) && readFileSync(join(dir, f)).includes(WORD));
}

test("a fact deleted in the Memory window is not taken out of the conversation again, in other words of the same key or in another language", async () => {
  const e = engine();
  await e.takeOut("Має канарку", "user has a canary");
  expect(e.facts()).toEqual(["Має канарку"]);
  e.window.forgetFactById(e.store.readDistilledFacts(1)[0]!.id, PERSON);

  await e.takeOut("Має канарку", "owns a bird");
  await e.takeOut("має  канарку.", "owns a bird");
  await e.takeOut("Has a canary", "user has canary");
  expect(e.facts()).toEqual([]);
  await e.takeOut("Has a dog", "user has a dog");
  expect(e.facts()).toEqual(["Has a dog"]);
});

test("a fact that ends inside quotes stays deleted, and comes back when asked for", async () => {
  const e = engine();
  for (const fact of ['Favourite film is "Dune."', "Знає фразу 'Привіт.'", 'Says ""Hi!"."']) {
    const { factId } = e.port.remember(e.ctx(), { fact }) as { factId: string };
    e.window.forgetFactById(factId, PERSON);
    await e.takeOut(fact, "some other key");
    expect(e.facts()).toEqual([]);
    expect(e.port.remember(e.ctx(), { fact })).toMatchObject({ ok: true, action: "reassert" });
    expect(e.store.forgottenCount()).toBe(0);
    e.store.deleteFactById(e.store.readDistilledFacts(1)[0]!.id);
  }
});

test("a deleted fact's earlier wording is kept where another fact says the same", () => {
  const e = engine();
  const { factId } = e.port.remember(e.ctx(), { fact: "Lives in Berlin" }) as { factId: string };
  e.port.remember(e.ctx([factId]), { fact: "Lives in Paris", replaces_ordinal: 1, expected_text: "Lives in Berlin" });
  e.port.remember(e.ctx(), { fact: "Lives in Berlin" });
  e.window.forgetFactById(factId, PERSON);
  expect(e.facts()).toEqual(["Lives in Berlin"]);
  expect(e.store.readMemoryActionEvents(e.thread).map((ev) => ev.fact_text)).toEqual(["Lives in Berlin", "[forgotten]", "Lives in Berlin"]);
});

test("a list fact and a fact in another language take their first wording with them", async () => {
  const e = engine();
  const list = (e.port.remember(e.ctx(), { fact: `Has a ${WORD}; feeds it daily` }) as { factId: string }).factId;
  e.store.appendToFactById(list, "has a dog", "has a bird and a dog");
  e.window.forgetFactById(list, PERSON);
  await e.takeOut("Тримає пташку", `feeds a ${WORD}`);
  expect(e.port.remember(e.ctx(), { fact: `Feeds a ${WORD}` })).toMatchObject({ code: "duplicate" });
  for (const f of e.store.readDistilledFacts(5)) e.window.forgetFactById(f.id, PERSON);
  expect(e.store.readMemoryActionEvents(e.thread).map((ev) => ev.fact_text).join()).not.toContain(WORD);
});

test("a deleted fact stays deleted after a restart", async () => {
  const first = engine();
  await first.takeOut("Has a canary", "user has a canary");
  first.window.forgetFactById(first.store.readDistilledFacts(1)[0]!.id, PERSON);
  const again = engine(first.dir);
  await again.takeOut("Has a canary", "user has a canary");
  expect(again.facts()).toEqual([]);
});

test("asked to remember it again, Engine does", () => {
  const e = engine();
  const { factId } = e.port.remember(e.ctx(), { fact: "Has a canary" }) as { factId: string };
  e.window.forgetFactById(factId, PERSON);
  expect(e.port.remember(e.ctx(), { fact: "Has a canary" })).toMatchObject({ ok: true, action: "reassert" });
  expect(e.facts()).toEqual(["Has a canary"]);
  expect(e.store.forgottenCount()).toBe(0);
});

const DELETED_BY = {
  "the person": (e: ReturnType<typeof engine>, id: string): void => e.window.forgetFactById(id, PERSON),
  "the model": (e: ReturnType<typeof engine>, id: string, text: string): void => {
    expect(e.port.forget(e.ctx([id]), { ordinal: 1, expected_text: text, reason: `no ${WORD} any more` })).toMatchObject({ ok: true });
  },
};
for (const [by, remove] of Object.entries(DELETED_BY)) {
  test(`the text of a fact deleted by ${by}, and its earlier wording, leave the database file`, async () => {
    const e = engine();
    const { factId } = e.port.remember(e.ctx(), { fact: `Has a ${WORD}` }) as { factId: string };
    const now = `Has a ${WORD} called Kiki`;
    e.port.remember(e.ctx([factId]), { fact: now, replaces_ordinal: 1, expected_text: `Has a ${WORD}` });
    e.port.remember(e.ctx(), { fact: "Has a dog" });
    expect(e.store.readFactById(factId)?.fact).toBe(now);

    remove(e, factId, now);
    const end = Date.now() + 8_000;
    while (onDisk(e.dir).length > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
    expect(onDisk(e.dir)).toEqual([]);
    expect(e.facts()).toEqual(["Has a dog"]);
    expect(e.store.readMemoryActionEvents(e.thread).filter((ev) => ev.fact_text === "Has a dog")).toHaveLength(1);
  }, 15_000);
}

test("the messages of the conversation are not touched", () => {
  const e = engine();
  e.store.appendMessages(e.thread, [{ role: "user", content: "I have a canary" }], "s");
  const { factId } = e.port.remember(e.ctx(), { fact: "I have a canary" }) as { factId: string };
  e.window.forgetFactById(factId, PERSON);
  expect(e.store.readThreadTail(e.thread, 5).map((m) => m.content)).toEqual(["I have a canary"]);
});

for (const canonicalColumn of [true, false]) {
  test(`texts an older build kept become fingerprints when the store opens (${canonicalColumn ? "with" : "without"} the match key column)`, async () => {
    const dir = newDir();
    const before = engine(dir);
    const remember = (fact: string, ids: string[] = [], swap = {}): string => (before.port.remember(before.ctx(ids), { fact, ...swap }) as { factId: string }).factId;
    remember("Has a dog");
    const moved = remember("Lives in Berlin");
    remember("Lives in Paris", [moved], { replaces_ordinal: 1, expected_text: "Lives in Berlin" });
    const grown = remember("Speaks Polish");
    before.store.appendToFactById(grown, "speaks Czech", "speaks polish czech");
    before.store.deleteFactById(remember(`Was deleted in the window: ${WORD}`));
    before.store.close();
    const old = openDb(join(dir, "memory.sqlite"));
    old.exec(`CREATE TABLE forgotten_facts (id TEXT PRIMARY KEY, normalized_text TEXT NOT NULL, raw_text TEXT NOT NULL, ${canonicalColumn ? "canonical TEXT, " : ""}
      provenance TEXT, actor TEXT, reason TEXT, authored_by TEXT NOT NULL, created_at INTEGER NOT NULL);`);
    old.query("INSERT INTO replaced_facts (id, fact_id, replaced_text, actor, reason, created_at) VALUES ('r', 'gone', ?, 'agent', NULL, 5)").run(`Feeds a ${WORD}`);
    old.query(`INSERT INTO forgotten_facts (id, normalized_text, raw_text, ${canonicalColumn ? "canonical, " : ""}authored_by, created_at) VALUES ('a', ?, ?, ${canonicalColumn ? "'keeps a bird', " : ""}'machine', 7)`)
      .run(`has a ${WORD}`, `Has a ${WORD}.`);
    for (const [id, action, text] of [["1", "remember", `Has a ${WORD}`], ["2", "forget", `Has a ${WORD}.`], ["4", "remember", `Feeds a ${WORD}`]] as const) {
      old.query("INSERT INTO memory_action_events (id, thread_id, action, outcome, fact_text, actor, created_at) VALUES (?, 't', ?, 'applied', ?, 'agent', ?)").run(id, action, text, Number(id));
    }
    old.close();

    const e = engine(dir);
    expect(onDisk(dir)).toEqual([]);
    expect(e.store.forgottenCount()).toBe(1);
    expect(e.store.readMemoryActionEvents("t").map((ev) => ev.fact_text)).toEqual(["[forgotten]", "[forgotten]", "[forgotten]"]);
    expect(e.store.readMemoryActionEvents(before.thread).map((ev) => ev.fact_text)).toEqual(["Has a dog", "Lives in Berlin", "Lives in Paris", "Speaks Polish", "[forgotten]"]);
    expect(e.store.readReplacedFacts(moved).map((r) => r.replaced_text)).toEqual(["Lives in Berlin"]);
    await e.takeOut(`Has a ${WORD}`, "something else");
    if (canonicalColumn) await e.takeOut("Тримає пташку", "keeps a bird");
    expect(e.facts().toSorted()).toEqual(["Has a dog", "Lives in Paris", "Speaks Polish; speaks Czech"]);
    expect(engine(dir).store.forgottenCount()).toBe(1);
  });
}

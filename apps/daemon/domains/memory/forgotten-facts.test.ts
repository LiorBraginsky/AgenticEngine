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

for (const by of ["the person", "the model"] as const) {
  test(`the text of a fact deleted by ${by}, and its earlier wording, leave the database file`, async () => {
    const e = engine();
    const { factId } = e.port.remember(e.ctx(), { fact: `Has a ${WORD}` }) as { factId: string };
    const now = `Has a ${WORD} called Kiki`;
    e.port.remember(e.ctx([factId]), { fact: now, replaces_ordinal: 1, expected_text: `Has a ${WORD}` });
    e.port.remember(e.ctx(), { fact: "Has a dog" });
    expect(e.store.readFactById(factId)?.fact).toBe(now);

    if (by === "the person") e.window.forgetFactById(factId, PERSON);
    else expect(e.port.forget(e.ctx([factId]), { ordinal: 1, expected_text: now, reason: `no ${WORD} any more` })).toMatchObject({ ok: true });
    if (by === "the person") expect(onDisk(e.dir)).toEqual([]);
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
    const old = openDb(join(dir, "memory.sqlite"));
    old.exec(`CREATE TABLE forgotten_facts (id TEXT PRIMARY KEY, normalized_text TEXT NOT NULL, raw_text TEXT NOT NULL, ${canonicalColumn ? "canonical TEXT, " : ""}
      provenance TEXT, actor TEXT, reason TEXT, authored_by TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE memory_action_events (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, action TEXT NOT NULL, outcome TEXT NOT NULL, fact_text TEXT NOT NULL, actor TEXT NOT NULL, created_at INTEGER NOT NULL);`);
    old.query(`INSERT INTO forgotten_facts (id, normalized_text, raw_text, ${canonicalColumn ? "canonical, " : ""}authored_by, created_at) VALUES ('a', ?, ?, ${canonicalColumn ? "'keeps a bird', " : ""}'machine', 7)`)
      .run(`has a ${WORD}`, `Has a ${WORD}.`);
    for (const [id, action, text] of [["1", "remember", `Has a ${WORD}`], ["2", "forget", `Has a ${WORD}.`], ["3", "remember", "Has a dog"]] as const) {
      old.query("INSERT INTO memory_action_events VALUES (?, 't', ?, 'applied', ?, 'agent', ?)").run(id, action, text, Number(id));
    }
    old.close();

    const e = engine(dir);
    expect(onDisk(dir)).toEqual([]);
    expect(e.store.forgottenCount()).toBe(1);
    expect(e.store.readMemoryActionEvents("t").map((ev) => ev.fact_text)).toEqual(["[forgotten]", "[forgotten]", "Has a dog"]);
    await e.takeOut(`Has a ${WORD}`, "something else");
    if (canonicalColumn) await e.takeOut("Тримає пташку", "keeps a bird");
    expect(e.facts()).toEqual([]);
    expect(engine(dir).store.forgottenCount()).toBe(1);
  });
}

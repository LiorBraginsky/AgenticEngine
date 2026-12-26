import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeAnthropicOpts, type FakeAnthropicClient } from "../../../../test-setup/model-fakes/fake-anthropic-fetch.js";
import { messageDays, savedMonths } from "./fact-dates.js";
import { HybridRanker } from "./embedding/hybrid-ranker.js";
import { factsForTurn } from "./facts-for-turn.js";
import { MemoryActionPort } from "./memory-action-port.js";
import { SmartDistillerProvider } from "./providers/smart-distiller-provider.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { MemoryStore } from "./store.js";
import { WriteGate } from "./write-gate.js";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); });

const JANUARY = Date.parse("2026-01-14T12:00:00Z");
const LATE = Date.parse("2026-01-31T23:30:00Z");
const TRIP = "Flies to Berlin tomorrow";

function open() {
  const dataDir = mkdtempSync(join(tmpdir(), "fact-dates-"));
  const store = new MemoryStore({ dataDir });
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }), () => store.close());
  const scanner = new RuleBasedScanner();
  const port = new MemoryActionPort(store, new WriteGate(store, scanner), scanner, new HybridRanker(store, null));
  const save = (fact: string, at: number): string => {
    const id = store.insertFact({ fact, canonical: fact.toLowerCase(), topics: [], provenance: "thread:t", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }, "smart");
    store.rawDb().query("UPDATE distilled_facts SET derived_at = ? WHERE id = ?").run(at, id);
    return id;
  };
  const act = (id: string) => ({ threadId: "t", ordinalMap: new Map([[1, id]]), actionsUsed: 0 });
  return { store, port, save, act };
}

test("the distiller sees the local day each message was written on, and is told to write absolute dates", async () => {
  const { store } = open();
  const thread = store.createThread();
  store.appendMessages(thread, [{ role: "user", content: "I fly to Berlin tomorrow" }, { role: "assistant", content: "Have a good trip" }], "s");
  store.rawDb().query("UPDATE messages SET created_at = ?").run(JANUARY);
  const asked: { system?: unknown; messages?: unknown }[] = [];
  const client = { messages: { create: async (body: { system?: unknown; messages?: unknown }) => { asked.push(body); return { stop_reason: "end_turn", content: [{ type: "text", text: "[]" }] }; } } } as unknown as FakeAnthropicClient;
  await new SmartDistillerProvider(fakeAnthropicOpts(client)).distill(store, thread);
  const sent = JSON.stringify(asked[0]!.messages);
  expect(sent).toMatch(/\[user\|[0-9a-f-]{36}\|2026-01-1[45] (Wed|Thu)\] I fly to Berlin tomorrow/);
  expect(sent).toMatch(/\[assistant\|[0-9a-f-]{36}\|2026-01-1[45] (Wed|Thu)\] Have a good trip/);
  expect(JSON.stringify(asked[0]!.system)).toContain("absolute date");
});

test("days and months are those of the person's own time zone", () => {
  const { store, save } = open();
  const thread = store.createThread();
  store.appendMessages(thread, [{ role: "user", content: "hi" }], "s");
  store.rawDb().query("UPDATE messages SET created_at = ?").run(LATE);
  const id = save(TRIP, LATE);
  expect([...messageDays(store, thread, "Europe/Kyiv").values()]).toStrictEqual(["2026-02-01 Sun"]);
  expect([...messageDays(store, thread, "America/New_York").values()]).toStrictEqual(["2026-01-31 Sat"]);
  expect([savedMonths(store, "Europe/Kyiv").get(id), savedMonths(store, "UTC").get(id)]).toStrictEqual(["2026-02", "2026-01"]);
});

test("a fact goes into a turn with the month it was saved", async () => {
  const { store, save } = open();
  save(TRIP, JANUARY);
  expect((await factsForTurn(store, "t", "hello")).messages).toEqual([{ role: "user", content: `[remembered] ${TRIP}`, saved: "2026-01" }]);
});

for (const shown of [TRIP, `${TRIP} [saved 2026-01]`, `1. ${TRIP} [saved 2026-01].`]) {
  test(`a fact is found by its text with or without the month: ${shown}`, () => {
    const { store, port, save, act } = open();
    const replaced = save(TRIP, JANUARY);
    expect(port.remember(act(replaced), { fact: "Flew to Berlin [saved 2026-01]", replaces_ordinal: 1, expected_text: shown })).toMatchObject({ ok: true });
    expect(store.readDistilledFacts(10).map((f) => f.fact)).toStrictEqual(["Flew to Berlin"]);
    const gone = save(TRIP, JANUARY);
    expect(port.forget(act(gone), { ordinal: 1, expected_text: shown })).toMatchObject({ ok: true });
    expect(store.readFactById(gone)).toBeNull();
  });
}

test("a fact that itself ends like the mark is still found, and other text is still refused", () => {
  const { store, port, save, act } = open();
  const odd = save("Wrote the note [saved 2026-01]", JANUARY);
  expect(port.forget(act(odd), { ordinal: 1, expected_text: "Something else [saved 2026-01]" })).toMatchObject({ ok: false, code: "stale_target" });
  expect(port.forget(act(odd), { ordinal: 1, expected_text: "Wrote the note [saved 2026-01]" })).toMatchObject({ ok: true });
  expect(store.readFactById(odd)).toBeNull();
});

test("a fact found by a search says the month it was saved", async () => {
  const { port, save, act } = open();
  const id = save(TRIP, JANUARY);
  expect(await port.search(act(id), { query: "Berlin", scope: "facts" })).toMatchObject({ ok: true, results: [{ kind: "fact", source: "remembered fact, saved in 2026-01", text: TRIP }] });
});

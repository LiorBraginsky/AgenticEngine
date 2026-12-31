import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeTurnRecords } from "./action-records.js";
import { EmbeddingDrain } from "./embedding/embedding-drain.js";
import { FixtureEmbeddingProvider } from "./embedding/fixture-embedding-provider.js";
import type { PeriodKind, PeriodLine } from "./period-records.js";
import { fittingRecords, recordSearch } from "./records-for-turn.js";
import { MemoryStore } from "./store.js";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); });

const MEANINGS: [RegExp, number[]][] = [[/кав|cafe/i, [1, 0, 0]], [/lisbon|trip/i, [0, 1, 0]]];
const vectorOf = (text: string): Float32Array => {
  const sum = MEANINGS.filter(([about]) => about.test(text)).reduce((v, [, m]) => v.map((x, i) => x + m[i]!), [0, 0, 0]);
  return new Float32Array(sum.some((x) => x > 0) ? sum : [0, 0, 1]);
};
const byMeaning = { id: "test", modelId: "test", dims: 3, embed: (texts: string[]) => Promise.resolve(texts.map(vectorOf)) };

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "records-for-turn-"));
  const store = new MemoryStore({ dataDir });
  cleanups.push(() => { store.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const records = store.periodRecords!;
  const save = (kind: PeriodKind, lines: PeriodLine[], replaces: string[] = []): string =>
    records.save({ kind, label: lines[0]!.day, fromMs: Date.parse(lines[0]!.day), toMs: Date.parse(lines[0]!.day) + 1, tz: "UTC", model: "m", lines }, 1, replaces);
  const kept = (): number => (store.rawDb().query("SELECT COUNT(*) AS n FROM period_line_embeddings").get() as { n: number }).n;
  return { store, records, save, kept, drain: () => new EmbeddingDrain(store, byMeaning).drain() };
}
const on = (): { on: boolean; since: number } => ({ on: true, since: 0 });
const CAFE = { day: "2026-01-02", text: "Named the cafe Grain." };
const TRIP = { day: "2026-01-03", text: "Trip to Lisbon in May." };

test("a line of a past day is found by its meaning, in another language too, and small talk finds nothing", async () => {
  const w = setup();
  w.save("day", [CAFE, TRIP]);
  await w.drain();
  const thread = w.store.createThread();
  const search = recordSearch({ store: w.store, embedding: byMeaning, setting: on });
  expect(await search(thread, "як ми тоді назвали нашу кав'ярню?")).toStrictEqual([CAFE]);
  expect(await search(thread, "tell me something funny please")).toStrictEqual([]);
});

test("a short reply is searched together with what it answers", async () => {
  const w = setup();
  w.save("day", [CAFE, TRIP]);
  await w.drain();
  const thread = w.store.createThread();
  w.store.appendMessages(thread, [{ role: "user", content: "Hello" }, { role: "assistant", content: "Shall we go on with the trip?" }], "s");
  expect(await recordSearch({ store: w.store, embedding: byMeaning, setting: on })(thread, "так")).toStrictEqual([TRIP]);
});

test("nothing is searched while summaries are off, without a model, or when the model is too slow", async () => {
  const w = setup();
  w.save("day", [CAFE]);
  await w.drain();
  const thread = w.store.createThread();
  let asked = 0;
  const counting = { ...byMeaning, embed: (texts: string[]) => { asked++; return byMeaning.embed(texts); } };
  expect(await recordSearch({ store: w.store, embedding: counting, setting: () => ({ on: false, since: null }) })(thread, "the cafe")).toStrictEqual([]);
  expect(asked).toBe(0);
  expect(await recordSearch({ store: w.store, embedding: null, setting: on })(thread, "the cafe")).toStrictEqual([]);
  expect(await recordSearch({ store: w.store, embedding: { modelId: "test", embed: () => new Promise(() => {}) }, setting: on, waitMs: 1 })(thread, "the cafe")).toStrictEqual([]);
  expect(await recordSearch({ store: w.store, embedding: { modelId: "test", embed: () => Promise.reject(new Error("x")) }, setting: on })(thread, "the cafe")).toStrictEqual([]);
});

test("a record of a time when a reply used a tool is not recalled by itself, because outside text may be in it", async () => {
  const w = setup();
  const at = Date.parse(CAFE.day);
  w.records.save({ kind: "day", label: CAFE.day, fromMs: at, toMs: at + 86_400_000, tz: "UTC", model: "m", lines: [CAFE] }, 1);
  await w.drain();
  const thread = w.store.createThread();
  const search = recordSearch({ store: w.store, embedding: byMeaning, setting: on });
  const [reply] = w.store.appendMessages(thread, [{ role: "assistant", content: "Found a page" }], "s");
  w.store.rawDb().query("UPDATE messages SET created_at = ?").run(at + 1);
  const use = (kind: "recalled" | "tool"): void => writeTurnRecords(w.store.rawDb(), { replyId: reply!, records: [{ kind, place: "Web", summary: "Searched", outcome: "done", count: 1 }], userIds: [], replaced: [], now: at });
  use("recalled");
  expect(await search(thread, "what about that cafe of ours?")).toStrictEqual([CAFE]);
  use("tool");
  expect(await search(thread, "what about that cafe of ours?")).toStrictEqual([]);
});

test("search data is made for days and weeks, goes with its line, and is never kept for a line that is gone", async () => {
  const w = setup();
  const day = w.save("day", [CAFE, TRIP]);
  w.save("month", [{ day: "2025-11-01", text: "An old cafe." }]);
  expect(w.records.vectors.pending("test", 10).map((p) => p.text)).toStrictEqual([CAFE.text, TRIP.text]);
  await w.drain();
  expect(w.kept()).toBe(2);
  const [waiting] = w.records.vectors.pending("newer model", 1);
  w.save("week", [CAFE], [day]);
  expect(w.kept()).toBe(0);
  expect(w.records.vectors.save(waiting!.id, "test", 3, new Uint8Array(12), CAFE.text)).toBe("skipped");
  await w.drain();
  expect(w.kept()).toBe(1);
});

test("search data of another model is not compared and is made again", async () => {
  const w = setup();
  w.save("day", [CAFE]);
  await new EmbeddingDrain(w.store, new FixtureEmbeddingProvider({ modelId: "earlier" })).drain();
  const search = recordSearch({ store: w.store, embedding: byMeaning, setting: on });
  const thread = w.store.createThread();
  expect(await search(thread, "what about that cafe of ours?")).toStrictEqual([]);
  await w.drain();
  expect(w.kept()).toBe(1);
  expect(await search(thread, "what about that cafe of ours?")).toStrictEqual([CAFE]);
});

test("at most three lines and 600 characters, oldest first, without days that are still in view and without repeats", () => {
  const line = (day: number, text: string): PeriodLine => ({ day: `2026-01-0${day}`, text });
  expect(fittingRecords([line(4, "a"), line(2, "b"), line(3, "b"), line(1, "c"), line(1, "d")], undefined)).toStrictEqual([line(1, "c"), line(2, "b"), line(4, "a")]);
  expect(fittingRecords([line(4, "a"), line(3, "b"), line(2, "c")], "2026-01-03")).toStrictEqual([line(2, "c")]);
  expect(fittingRecords([line(1, "x".repeat(400)), line(2, "y".repeat(201)), line(3, "z".repeat(200))], undefined).map((l) => l.day)).toStrictEqual(["2026-01-01", "2026-01-03"]);
});

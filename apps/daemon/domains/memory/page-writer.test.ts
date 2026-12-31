import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ModelClient, type ModelEvent, type ModelRequest, UNKNOWN_USAGE } from "../models/index.js";
import { ConversationPages } from "./conversation-page.js";
import type { SummariesSetting } from "./day-records.js";
import { PAGE_MESSAGES_MAX, PAGE_TRIES_MAX, PageWriter } from "./page-writer.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { MemoryStore } from "./store.js";

const START = Date.parse("2026-03-05T09:00:00Z");
const cleanups: (() => unknown)[] = [];
beforeEach(() => { const quiet = spyOn(console, "error").mockImplementation(() => {}); cleanups.push(() => quiet.mockRestore()); });
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); });

type Reply = string | { cut: string; stopReason: "max_tokens" | "other" } | "throws" | { error: "unavailable" | "too_long" | "bad_request" };

function setup(reply: (asked: string, call: number) => Reply | Promise<Reply>) {
  const dataDir = mkdtempSync(join(tmpdir(), "page-writer-"));
  const store = new MemoryStore({ dataDir });
  cleanups.push(() => { store.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const db = store.rawDb();
  const erased = { times: 0 };
  const pages = ConversationPages.open(db, () => { erased.times++; })!;
  const thread = store.createThread();
  const world: { setting: SummariesSetting } = { setting: { on: true, since: START } };
  const asked: string[] = [];
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: {} as ModelClient["capabilities"],
    async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
      const m = req.messages[0]!;
      asked.push(m.role === "user" ? m.content : "");
      const r = await reply(asked.at(-1)!, asked.length);
      if (r === "throws") throw new Error("lost");
      if (typeof r === "object" && "error" in r) { yield { type: "error", kind: r.error, detail: "" }; return; }
      yield { type: "text", delta: typeof r === "string" ? r : r.cut };
      yield { type: "done", stopReason: typeof r === "string" ? "end" : r.stopReason, usage: UNKNOWN_USAGE };
    },
  };
  let turn = 0;
  const say = (content: string, role: "user" | "assistant" = "user", at = START + turn * 60_000, to = thread): string => {
    const id = crypto.randomUUID();
    db.query("INSERT INTO messages (id, session_id, thread_id, role, content, turn_index, created_at) VALUES (?,?,?,?,?,?,?)").run(id, "s", to, role, content, turn++, at);
    return id;
  };
  const writer = new PageWriter({ pages, scanner: new RuleBasedScanner(), setting: () => world.setting, model: () => model, now: () => START, timeZone: () => "UTC" });
  return { asked, db, erased, store, pages, say, thread, world, writer, texts: () => pages.read(thread)?.lines.map((l) => l.text) };
}

test("each update reads only the messages the page does not cover yet, and changes only the lines the model names", async () => {
  const w = setup((_, call) => (call === 1 ? "topic #1| Trip to Lisbon\ndecided #3| Flat in Alfama" : "L2 change #1| Flat in Estrela, Alfama is noisy"));
  w.say("Let's plan Lisbon");
  w.say("Alfama or Estrela?", "assistant");
  const chosen = w.say("Alfama");
  w.say("still visible");
  expect(await w.writer.cover(w.thread, 2)).toBe("saved");
  expect(w.asked[0]).not.toContain("still visible");
  const first = w.pages.read(w.thread)!;
  expect(first.throughTurn).toBe(2);
  expect(first.lines[1]).toMatchObject({ messageId: chosen, day: "2026-03-05" });

  expect(await w.writer.cover(w.thread, 3)).toBe("saved");
  expect(w.asked[1]).toContain("2| decided, 2026-03-05: Flat in Alfama");
  expect(w.asked[1]).toContain("still visible");
  expect(w.asked[1]).not.toContain("Let's plan Lisbon");
  expect(w.pages.read(w.thread)!.lines[0]).toStrictEqual(first.lines[0]!);
  expect(w.texts()).toStrictEqual(["Trip to Lisbon", "Flat in Estrela, Alfama is noisy"]);

  expect(await w.writer.cover(w.thread, 3)).toBe("up_to_date");
  expect(w.asked).toHaveLength(2);
});

test.each<[string, Reply]>([
  ["no answer", { error: "unavailable" }],
  ["an answer in another form", "They talked about a trip."],
  ["an answer cut by its length", { cut: "L1 remove #1\ndecided #1| Fl", stopReason: "max_tokens" }],
  ["an answer cut for another reason", { cut: "decided #1| Do not", stopReason: "other" }],
  ["an answer where no change can be taken", "decided #99| Alfama"],
  ["a client that breaks", "throws"],
])("%s leaves the page and what it covers as they were", async (_, bad) => {
  const w = setup((__, call) => (call === 1 ? "topic #1| Trip" : bad));
  w.say("one");
  w.say("two");
  await w.writer.cover(w.thread, 0);
  const before = w.pages.read(w.thread);
  expect(await w.writer.cover(w.thread, 1)).toBe("failed");
  expect(w.pages.read(w.thread)).toStrictEqual(before!);
});

test("with summaries off nothing is asked, and turning them off during the call saves nothing", async () => {
  const w = setup(() => { w.world.setting = { on: false, since: START }; return "topic #1| Trip"; });
  w.say("one");
  w.world.setting = { on: false, since: null };
  expect(await w.writer.cover(w.thread, 0)).toBe("off");
  expect(w.asked).toHaveLength(0);
  w.world.setting = { on: true, since: START };
  expect(await w.writer.cover(w.thread, 0)).toBe("off");
  expect(w.pages.read(w.thread)).toBeUndefined();
});

test("a line the person deletes during the call does not come back", async () => {
  const w = setup((_, call) => {
    if (call === 2) w.pages.removeLines([w.pages.read(w.thread)!.lines[0]!.id]);
    return call === 1 ? "topic #1| Trip" : "L1 change #1| Trip again";
  });
  w.say("one");
  w.say("two");
  await w.writer.cover(w.thread, 0);
  expect(await w.writer.cover(w.thread, 1)).toBe("changed_meanwhile");
  expect(w.texts()).toStrictEqual([]);
});

test("a message forgotten during the call does not reach the page", async () => {
  const w = setup(() => { w.pages.skipMessages([secret]); return "details #1| PIN is 4417"; });
  const secret = w.say("PIN is 4417");
  expect(await w.writer.cover(w.thread, 0)).toBe("changed_meanwhile");
  expect(w.pages.read(w.thread)).toBeUndefined();
});

test("a line goes when its message is forgotten, corrected or skipped, and the model does not see it again", async () => {
  const w = setup((_, call) => (call === 1 ? "details #1| PIN is 4417\ndetails #2| Room 12\ndetails #3| Gate B\ntopic #4| Trip" : "none"));
  const [pin, room, gate] = [w.say("PIN is 4417"), w.say("Room 12"), w.say("Gate B")];
  w.say("Trip");
  w.say("next");
  await w.writer.cover(w.thread, 3);
  w.db.query("INSERT INTO mutations (id, target_message_id, kind, authored_by, created_at) VALUES ('t', ?, 'tombstone', 'human', 1)").run(pin);
  w.db.query("INSERT INTO mutations (id, target_message_id, kind, replacement_content, authored_by, created_at) VALUES ('c', ?, 'correction', 'Room 14', 'human', ?)").run(room, START + 1);
  expect(w.erased.times).toBe(0);
  w.pages.skipMessages([gate]);
  expect(w.erased.times).toBe(1);
  expect(w.texts()).toStrictEqual(["Trip"]);
  await w.writer.cover(w.thread, 4);
  for (const text of ["4417", "Room 12", "Gate B"]) expect(w.asked[1]).not.toContain(text);
  expect(w.db.query("SELECT count(*) AS n FROM conversation_page_lines").get()).toStrictEqual({ n: 1 });
});

test("the model never sees forgotten, skipped or older than the switch, and sees a correction", async () => {
  const w = setup(() => "none");
  w.say("before the switch", "user", START - 1);
  const forgotten = w.say("a secret");
  w.db.query("INSERT INTO mutations (id, target_message_id, kind, authored_by, created_at) VALUES ('t', ?, 'tombstone', 'human', 1)").run(forgotten);
  const wrong = w.say("Room 12");
  w.db.query("INSERT INTO mutations (id, target_message_id, kind, replacement_content, authored_by, created_at) VALUES ('c', ?, 'correction', 'Room 14', 'human', 1)").run(wrong);
  w.pages.skipMessages([w.say("I like jazz")]);
  expect(await w.writer.cover(w.thread, 3)).toBe("saved");
  for (const text of ["before the switch", "a secret", "jazz", "Room 12"]) expect(w.asked[0]).not.toContain(text);
  expect(w.asked[0]).toContain("Room 14");
});

test("a long past is read in parts from its start, and no message is passed over", async () => {
  const w = setup(() => "none");
  const count = PAGE_MESSAGES_MAX + 5;
  for (let i = 0; i < count; i++) w.say(`note <${i}> ${"x".repeat(i % 2 === 0 ? 10 : 900)}`);
  const outcomes: string[] = [];
  do outcomes.push(await w.writer.cover(w.thread, count - 1)); while (outcomes.at(-1) === "partly_saved");
  expect(outcomes.at(-1)).toBe("saved");
  expect(outcomes.length).toBeGreaterThan(1);
  for (let i = 0; i < count; i++) expect(w.asked.filter((a) => a.includes(`note <${i}>`))).toHaveLength(1);
});

test("more short messages than one part takes are all read", async () => {
  const w = setup(() => "none");
  for (let i = 0; i < PAGE_MESSAGES_MAX + 5; i++) w.say(`<${i}>`);
  expect(await w.writer.cover(w.thread, 1_000)).toBe("partly_saved");
  expect(w.pages.read(w.thread)!.throughTurn).toBe(PAGE_MESSAGES_MAX - 1);
  expect(await w.writer.cover(w.thread, 1_000)).toBe("saved");
  expect(w.asked[1]).toContain(`<${PAGE_MESSAGES_MAX + 4}>`);
});

test("a part the model keeps refusing is asked with less text each time and then left out", async () => {
  const w = setup((asked) => (asked.includes("poison") ? { error: "too_long" } : "topic #1| Trip"));
  w.say(`poison ${"x".repeat(2_000)}`);
  for (let i = 0; i < 20; i++) w.say(`${i} ${"x".repeat(2_000)}`);
  const outcomes: string[] = [];
  for (let i = 0; i < PAGE_TRIES_MAX; i++) outcomes.push(await w.writer.cover(w.thread, 20));
  expect(outcomes).toStrictEqual([...Array.from({ length: PAGE_TRIES_MAX - 1 }, () => "failed"), "partly_saved"]);
  expect(w.asked.at(-1)!.length).toBeLessThan(w.asked[0]!.length / 3);
  expect(await w.writer.cover(w.thread, 20)).toBe("partly_saved");
  expect(w.texts()).toStrictEqual(["Trip"]);
});

test.each<[string, Reply]>([
  ["a refused request", { error: "bad_request" }],
  ["an answer in another form", "They talked."],
  ["no change that can be taken", "decided #99| Alfama"],
  ["an answer that empties the page", "L1 remove #1\nL2 remove #1\nL3 remove #1"],
])("after enough tries with %s the part is left out and the page stays", async (_, bad) => {
  const w = setup((__, call) => (call === 1 ? "topic #1| Trip\ndetails #1| Room 12\nopen #1| Who drives" : bad));
  w.say("one");
  w.say("two");
  await w.writer.cover(w.thread, 0);
  const before = w.pages.read(w.thread)!;
  for (let i = 1; i < PAGE_TRIES_MAX; i++) expect(await w.writer.cover(w.thread, 1)).toBe("failed");
  expect(await w.writer.cover(w.thread, 1)).toBe("saved");
  expect(w.pages.read(w.thread)).toStrictEqual({ throughTurn: 1, lines: before.lines });
});

test("messages that came between the tries are not left out with the refused part", async () => {
  const w = setup((asked) => (asked.includes("poison") ? { error: "too_long" } : "topic #1| Trip"));
  w.say("poison");
  for (let i = 1; i < PAGE_TRIES_MAX; i++) await w.writer.cover(w.thread, 0);
  w.say("later");
  expect(await w.writer.cover(w.thread, 1)).toBe("partly_saved");
  expect(w.pages.read(w.thread)!.throughTurn).toBe(0);
  expect(await w.writer.cover(w.thread, 1)).toBe("saved");
  expect(w.texts()).toStrictEqual(["Trip"]);

  const other = setup((asked) => (asked.includes("poison") ? { error: "too_long" } : "they talked"));
  const skipped = other.say("poison");
  for (let i = 1; i < PAGE_TRIES_MAX; i++) await other.writer.cover(other.thread, 0);
  other.pages.skipMessages([skipped]);
  other.say("later");
  expect(await other.writer.cover(other.thread, 1)).toBe("failed");
});

test("when a part of the answer is lost, no line is removed on its word", async () => {
  const w = setup((_, call) => (call === 1 ? "decided #1| Flat in Alfama" : "L1 remove #1\ndecision #1| Flat in Estrela\ndetails #1| Room 12"));
  w.say("Alfama");
  w.say("Estrela");
  await w.writer.cover(w.thread, 0);
  expect(await w.writer.cover(w.thread, 1)).toBe("saved");
  expect(w.texts()).toStrictEqual(["Flat in Alfama", "Room 12"]);
});

test("a short page can lose its last line", async () => {
  const w = setup((_, call) => (call === 1 ? "topic #1| Trip\nopen #1| Who drives" : "L1 remove #1\nL2 remove #1"));
  w.say("one");
  w.say("two");
  await w.writer.cover(w.thread, 0);
  expect(await w.writer.cover(w.thread, 1)).toBe("saved");
  expect(w.texts()).toStrictEqual([]);
});

test("a quarantined message hides its line, a correction made before the page does not", async () => {
  const w = setup(() => "details #1| Room 14\ndetails #2| Gate B");
  const [room, gate] = [w.say("Room 12"), w.say("Gate B")];
  w.db.query("INSERT INTO mutations (id, target_message_id, kind, replacement_content, authored_by, created_at) VALUES ('c', ?, 'correction', 'Room 14', 'human', ?)").run(room, START - 1);
  await w.writer.cover(w.thread, 1);
  expect(w.texts()).toStrictEqual(["Room 14", "Gate B"]);
  w.db.query("INSERT INTO quarantine_markers (id, target_id, rule, created_at) VALUES ('q', ?, 'r', 1)").run(gate);
  expect(w.texts()).toStrictEqual(["Room 14"]);
});

test("without a connection nothing is ever left out", async () => {
  const w = setup(() => ({ error: "unavailable" }));
  w.say("one");
  for (let i = 0; i <= PAGE_TRIES_MAX; i++) expect(await w.writer.cover(w.thread, 0)).toBe("failed");
  expect(w.pages.read(w.thread)).toBeUndefined();
});

test("the page is not emptied by one answer", async () => {
  const w = setup((_, call) => (call === 1 ? "topic #1| Trip\ndetails #1| Room 12\nopen #1| Who drives" : "L1 remove #1\nL2 remove #1\nL3 remove #1"));
  w.say("one");
  w.say("two");
  await w.writer.cover(w.thread, 0);
  expect(await w.writer.cover(w.thread, 1)).toBe("failed");
  expect(w.texts()).toHaveLength(3);
});

test("a line gets the day of its message, and what the assistant said is no decision", async () => {
  const w = setup(() => "decided #1| Flat in Alfama\ndecided #2| Book the tour\ndetails #2| Tram 28");
  w.say("Alfama", "user", START + 86_400_000);
  w.say("Shall I book the tour? Take tram 28", "assistant", START + 2 * 86_400_000);
  await w.writer.cover(w.thread, 1);
  expect(w.pages.read(w.thread)!.lines.map((l) => [l.text, l.day])).toStrictEqual([["Flat in Alfama", "2026-03-06"], ["Tram 28", "2026-03-07"]]);
});

test("two conversations keep separate pages", async () => {
  const w = setup((asked) => (asked.includes("lisbon") ? "topic #1| Lisbon" : "topic #1| Garden"));
  const other = w.store.createThread();
  w.say("lisbon");
  w.say("garden", "user", START, other);
  await w.writer.cover(w.thread, 1);
  expect(w.pages.read(w.thread)!.throughTurn).toBe(0);
  await w.writer.cover(other, 1);
  expect(w.asked[1]).not.toContain("lisbon");
  expect(w.texts()).toStrictEqual(["Lisbon"]);
  expect(w.pages.read(other)!.lines.map((l) => l.text)).toStrictEqual(["Garden"]);
});

test("an empty conversation is not covered ahead, and covering ends at the last message", async () => {
  const w = setup(() => "none");
  expect(await w.writer.cover(w.thread, 0)).toBe("up_to_date");
  w.pages.skipMessages([w.say("skipped")]);
  expect(await w.writer.cover(w.thread, 50)).toBe("saved");
  expect(w.pages.read(w.thread)).toStrictEqual({ throughTurn: 0, lines: [] });
  expect(w.asked).toHaveLength(0);
});

test("a second update waits for the first, and a stopped or restarted one saves nothing", async () => {
  const stop = new AbortController();
  const w = setup(async (_, call) => {
    if (call === 1) { expect(await w.writer.cover(w.thread, 0)).toBe("busy"); stop.abort(); }
    else w.world.setting = { on: true, since: START - 5 };
    return "topic #1| Trip";
  });
  w.say("one");
  expect(await w.writer.cover(w.thread, 0, stop.signal)).toBe("failed");
  expect(await w.writer.cover(w.thread, 0)).toBe("off");
  expect(w.asked).toHaveLength(2);
  expect(w.pages.read(w.thread)).toBeUndefined();
});

test("clearing removes the page of every conversation", async () => {
  const w = setup(() => "topic #1| Trip");
  w.say("one");
  await w.writer.cover(w.thread, 0);
  const erased = w.erased.times;
  w.pages.clear();
  expect(w.erased.times).toBe(erased + 1);
  expect(w.pages.read(w.thread)).toBeUndefined();
  expect(w.db.query("SELECT count(*) AS n FROM conversation_page_lines").get()).toStrictEqual({ n: 0 });
});

test("a database of a newer Engine gets no page", () => {
  const w = setup(() => "none");
  w.db.exec("PRAGMA user_version = 99;");
  expect(ConversationPages.open(w.db, () => {})).toBeNull();
});

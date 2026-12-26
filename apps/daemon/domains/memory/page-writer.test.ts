import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ModelClient, type ModelEvent, type ModelRequest, UNKNOWN_USAGE } from "../models/index.js";
import { ConversationPages } from "./conversation-page.js";
import type { SummariesSetting } from "./day-records.js";
import { PAGE_MESSAGES_MAX, PageWriter } from "./page-writer.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { MemoryStore } from "./store.js";

const START = Date.parse("2026-03-05T09:00:00Z");
const cleanups: (() => unknown)[] = [];
beforeEach(() => { const quiet = spyOn(console, "error").mockImplementation(() => {}); cleanups.push(() => quiet.mockRestore()); });
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); });

type Reply = string | { cut: string } | { error: "unavailable" };

function setup(reply: (asked: string, call: number) => Reply | Promise<Reply>) {
  const dataDir = mkdtempSync(join(tmpdir(), "page-writer-"));
  const store = new MemoryStore({ dataDir });
  cleanups.push(() => { store.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const db = store.rawDb();
  const pages = ConversationPages.open(db)!;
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
      if (typeof r === "object" && "error" in r) { yield { type: "error", kind: r.error, detail: "" }; return; }
      yield { type: "text", delta: typeof r === "string" ? r : r.cut };
      yield { type: "done", stopReason: typeof r === "string" ? "end" : "max_tokens", usage: UNKNOWN_USAGE };
    },
  };
  let turn = 0;
  const say = (content: string, role: "user" | "assistant" = "user", at = START + turn * 60_000): string => {
    const id = crypto.randomUUID();
    db.query("INSERT INTO messages (id, session_id, thread_id, role, content, turn_index, created_at) VALUES (?,?,?,?,?,?,?)").run(id, "s", thread, role, content, turn++, at);
    return id;
  };
  const writer = new PageWriter({ pages, scanner: new RuleBasedScanner(), setting: () => world.setting, model: () => model, now: () => START, timeZone: () => "UTC" });
  return { asked, db, pages, say, thread, world, writer, texts: () => pages.read(thread)?.lines.map((l) => l.text) };
}

test("each update reads only the messages the page does not cover yet, and changes only the lines the model names", async () => {
  const w = setup((_, call) => (call === 1 ? "+ topic 1| Trip to Lisbon\n+ decided 3| Flat in Alfama" : "= 2 1| Flat in Estrela, Alfama is noisy"));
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
  ["an answer cut in the middle", { cut: "- 1\n+ decided 1| Fl" }],
])("%s leaves the page and what it covers as they were", async (_, bad) => {
  const w = setup((__, call) => (call === 1 ? "+ topic 1| Trip" : bad));
  w.say("one");
  w.say("two");
  await w.writer.cover(w.thread, 0);
  const before = w.pages.read(w.thread);
  expect(await w.writer.cover(w.thread, 1)).toBe("failed");
  expect(w.pages.read(w.thread)).toStrictEqual(before!);
});

test("with summaries off nothing is asked, and turning them off during the call saves nothing", async () => {
  const w = setup(() => { w.world.setting = { on: false, since: START }; return "+ topic 1| Trip"; });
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
    return call === 1 ? "+ topic 1| Trip" : "= 1 1| Trip again";
  });
  w.say("one");
  w.say("two");
  await w.writer.cover(w.thread, 0);
  expect(await w.writer.cover(w.thread, 1)).toBe("changed_meanwhile");
  expect(w.texts()).toStrictEqual([]);
});

test("the model never sees forgotten, skipped or older than the switch, and a long past is not read whole", async () => {
  const w = setup(() => "none");
  w.say("before the switch", "user", START - 1);
  const forgotten = w.say("a secret");
  w.db.query("INSERT INTO mutations (id, target_message_id, kind, authored_by, created_at) VALUES ('t', ?, 'tombstone', 'human', 1)").run(forgotten);
  w.pages.skipMessages([w.say("I like jazz")]);
  for (let i = 0; i < PAGE_MESSAGES_MAX + 5; i++) w.say(`note <${i}>`);
  expect(await w.writer.cover(w.thread, 1_000)).toBe("saved");
  for (const text of ["before the switch", "a secret", "jazz", "note <4>"]) expect(w.asked[0]).not.toContain(text);
  expect(w.asked[0]).toContain("note <5>");
  expect(w.asked[0]).toContain(`note <${PAGE_MESSAGES_MAX + 4}>`);
});

test("clearing removes the page of every conversation", async () => {
  const w = setup(() => "+ topic 1| Trip");
  w.say("one");
  await w.writer.cover(w.thread, 0);
  w.pages.clear();
  expect(w.pages.read(w.thread)).toBeUndefined();
  expect(w.db.query("SELECT count(*) AS n FROM conversation_page_lines").get()).toStrictEqual({ n: 0 });
});

test("a database of a newer Engine gets no page", () => {
  const w = setup(() => "none");
  w.db.exec("PRAGMA user_version = 99;");
  expect(ConversationPages.open(w.db)).toBeNull();
});

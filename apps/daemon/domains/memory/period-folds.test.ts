import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UNKNOWN_USAGE, type ModelClient, type ModelEvent } from "../models/index.js";
import { monthOf, parsePeriod, weekOf } from "./calendar.js";
import { DayRecords, REFUSALS_MAX } from "./day-records.js";
import { firstLines, MONTH_LINES_MAX, WEEK_LINES_MAX } from "./period-folds.js";
import type { PeriodKind } from "./period-records.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { MemoryStore } from "./store.js";

const DAY = 86_400_000;
const at = (iso: string): number => Date.parse(iso);
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

function setup(reply: (content: string, call: number, system: string) => string | null = () => "1| short") {
  const dataDir = mkdtempSync(join(tmpdir(), "period-folds-"));
  const store = new MemoryStore({ dataDir });
  cleanups.push(() => { store.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const records = store.periodRecords!;
  const world = { now: 0, setting: { on: true, since: 0 } };
  const asked: string[] = [];
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: {} as ModelClient["capabilities"],
    async *stream(req): AsyncIterable<ModelEvent> {
      const m = req.messages[0]!;
      const content = m.role === "user" ? m.content : "";
      asked.push(content);
      const text = reply(content, asked.length, req.system ?? "");
      if (text === null) { yield { type: "error", kind: "bad_request", detail: "" }; return; }
      yield { type: "text", delta: text };
      yield { type: "done", stopReason: "end", usage: UNKNOWN_USAGE };
    },
  };
  const worker = new DayRecords({ records, scanner: new RuleBasedScanner(), model: () => model, setting: () => world.setting, now: () => world.now, timeZone: () => "UTC" });
  cleanups.push(() => worker.stop());
  const put = (kind: PeriodKind, label: string, lines: string[], day = label): void => {
    const fromMs = at(`${day}T00:00:00Z`);
    records.save({ kind, label, fromMs, toMs: fromMs + (kind === "week" ? 7 : 1) * DAY, tz: "UTC", model: "m", lines: lines.map((text) => ({ text, day })) }, 1);
  };
  const thread = store.createThread();
  let turn = 0;
  const say = (iso: string, content: string): void => {
    store.rawDb().query("INSERT INTO messages (id, session_id, thread_id, role, content, turn_index, created_at) VALUES (?,'s',?,'user',?,?,?)").run(crypto.randomUUID(), thread, content, turn++, at(iso));
  };
  const eight = (day: string): string[] => Array.from({ length: 8 }, (_, i) => `${day} line ${i + 1}`);
  const run = async (now: string): Promise<void> => { world.now = at(now); await worker.kick(); };
  const kept = (kind: PeriodKind): [string, string[]][] => records.allOf(kind).map((r) => [r.label, records.linesIn(r.id).map((l) => `${l.day} ${l.text}`)]);
  return { store, records, world, asked, put, say, eight, run, kept };
}

test("every day belongs to the week and the month its Thursday is in, the same way a search reads them", () => {
  for (let t = at("2024-12-20T00:00:00Z"); t < at("2033-01-20T00:00:00Z"); t += DAY) {
    const day = new Date(t).toISOString().slice(0, 10);
    const { firstDay, lastDay } = parsePeriod(weekOf(day))!;
    if (day < firstDay || day > lastDay || monthOf(firstDay) !== monthOf(day)) throw new Error(`${day}: ${weekOf(day)} ${firstDay} ${lastDay}`);
  }
  expect(["2026-12-31", "2027-01-03", "2027-01-04", "2029-12-31"].map((d) => [weekOf(d), monthOf(d)])).toEqual([["2026-W53", "2026-12"], ["2026-W53", "2026-12"], ["2027-W01", "2027-01"], ["2030-W01", "2030-01"]]);
});

test("a finished week is made of its days across the new year; the days go, their dates stay on the lines", async () => {
  const w = setup((_content, call) => (call === 1 ? "9| Party\n17| Skiing\n99| invented\n0| zero" : "1| x"));
  for (const day of ["2026-12-28", "2026-12-31", "2027-01-02"]) w.put("day", day, w.eight(day));
  w.put("day", "2027-01-04", ["next week"]);
  await w.run("2027-01-03T23:59:00Z");
  expect([w.asked.length, w.kept("day").length]).toEqual([0, 4]);
  await w.run("2027-01-05T00:00:00Z");
  expect(w.asked[0]).toStartWith("1| 2026-12-28: 2026-12-28 line 1\n");
  expect(w.kept("week")).toEqual([["2026-W53", ["2026-12-31 Party", "2027-01-02 Skiing"]]]);
  expect(w.kept("day").map(([label]) => label)).toEqual(["2027-01-04"]);
  expect(w.store.rawDb().query("SELECT COUNT(*) AS n FROM period_lines").get()).toEqual({ n: 5 });
});

test("the days go only together with saving the week", async () => {
  const w = setup();
  for (const day of ["2026-12-14", "2026-12-15"]) w.put("day", day, w.eight(day));
  w.store.rawDb().run("CREATE TEMP TRIGGER stuck BEFORE DELETE ON main.period_records BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  const failed = await w.run("2026-12-22T00:00:00Z").catch((err: unknown) => err);
  expect(failed).toBeInstanceOf(Error);
  expect([w.kept("day").map(([, lines]) => lines.length), w.kept("week")]).toEqual([[8, 8], []]);
  w.store.rawDb().run("DROP TRIGGER stuck");
  await w.run("2026-12-22T00:00:00Z");
  expect([w.kept("day"), w.kept("week").length]).toEqual([[], 1]);
});

test("a quiet week and a quiet month are kept whole, without a model call", async () => {
  const w = setup();
  w.put("day", "2026-11-03", ["Tooth out"]);
  w.put("day", "2026-11-12", ["Lena called"]);
  await w.run("2026-12-04T00:00:00Z");
  expect(w.asked).toEqual([]);
  expect(w.kept("week")).toEqual([["2026-W45", ["2026-11-03 Tooth out"]], ["2026-W46", ["2026-11-12 Lena called"]]]);
  expect(w.kept("month")).toEqual([["2026-11", ["2026-11-03 Tooth out", "2026-11-12 Lena called"]]]);
});

test("two unusable answers: the week takes the first lines of every day, and no third call is made", async () => {
  const w = setup(() => "Sorry, no.");
  for (const day of ["2026-12-14", "2026-12-15", "2026-12-16"]) w.put("day", day, w.eight(day));
  await w.run("2026-12-22T00:00:00Z");
  await w.run("2026-12-22T01:00:00Z");
  const lines = w.kept("week")[0]![1];
  expect([w.asked.length, lines.length]).toEqual([2, WEEK_LINES_MAX]);
  expect(["14", "15", "16"].map((d) => lines.filter((l) => l.startsWith(`2026-12-${d}`)).length)).toEqual([4, 4, 4]);
  expect(firstLines([[{ text: "a", day: "1" }], [], [{ text: "b", day: "2" }, { text: "c", day: "2" }, { text: "d", day: "2" }]], 3).map((l) => l.text)).toEqual(["a", "b", "c"]);
});

test("a month is made of the weeks whose Thursday is in it, when the last of them is over; the weeks stay", async () => {
  const w = setup((_c, _n, system) => (system.includes(`up to ${MONTH_LINES_MAX}`) ? Array.from({ length: 20 }, (_, i) => `${i + 1}| m${i + 1}`).join("\n") : "bad"));
  for (const [label, monday] of [["2026-W48", "2026-11-23"], ["2026-W49", "2026-11-30"], ["2026-W53", "2026-12-28"], ["2027-W01", "2027-01-04"]] as const) w.put("week", label, w.eight(monday), monday);
  await w.run("2027-01-03T12:00:00Z");
  expect(w.kept("month").map(([label]) => label)).toEqual(["2026-11"]);
  await w.run("2027-01-04T12:00:00Z");
  const [, december] = w.kept("month");
  expect([december![0], december![1].length, december![1][0], w.asked.length]).toEqual(["2026-12", MONTH_LINES_MAX, "2026-11-30 m1", 1]);
  expect(w.kept("week")).toHaveLength(4);
  await w.run("2027-01-04T13:00:00Z");
  expect(w.asked).toHaveLength(1);
});

test("a week that came late to a finished month makes the month again, once", async () => {
  const w = setup();
  w.put("week", "2026-W45", ["first"], "2026-11-02");
  await w.run("2026-12-10T00:00:00Z");
  w.put("day", "2026-11-12", ["late"]);
  await w.run("2026-12-10T01:00:00Z");
  await w.run("2026-12-10T02:00:00Z");
  expect(w.kept("month")).toEqual([["2026-11", ["2026-11-02 first", "2026-11-12 late"]]]);
});

test("switched off during the call: the days stay as they are; switched off before it: no call", async () => {
  const w = setup(() => { w.world.setting = { on: false, since: 0 }; return "1| short"; });
  for (const day of ["2026-12-14", "2026-12-15"]) w.put("day", day, w.eight(day));
  await w.run("2026-12-22T00:00:00Z");
  await w.run("2026-12-22T01:00:00Z");
  expect([w.asked.length, w.kept("day").length, w.kept("week")]).toEqual([1, 2, []]);
});

test("a week the model keeps refusing does not hold up the next one for ever", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const w = setup((content) => (content.includes("2026-12-07") ? null : "1| short"));
    for (const day of ["2026-12-07", "2026-12-08", "2026-12-14", "2026-12-15"]) w.put("day", day, w.eight(day));
    for (let i = 0; i < REFUSALS_MAX; i++) await w.run("2026-12-22T00:00:00Z");
    expect(w.kept("week").map(([label, lines]) => [label, lines.length])).toEqual([["2026-W50", WEEK_LINES_MAX], ["2026-W51", 1]]);
    expect(JSON.stringify(err.mock.calls)).not.toContain("line 1");
  } finally {
    err.mockRestore();
  }
});

test("the same thing done on two days stays on both", async () => {
  const w = setup(() => "1| Went to the gym\n2| Went to the gym\n9| Went to the gym");
  for (const day of ["2026-12-14", "2026-12-16"]) w.put("day", day, w.eight(day));
  await w.run("2026-12-22T00:00:00Z");
  expect(w.kept("week")).toEqual([["2026-W51", ["2026-12-14 Went to the gym", "2026-12-16 Went to the gym"]]]);
});

test("the days of a folded week are not told again", async () => {
  const w = setup();
  w.say("2026-12-01T10:00:00Z", "first");
  w.say("2026-12-03T10:00:00Z", "second");
  await w.run("2026-12-08T00:00:00Z");
  await w.run("2026-12-08T01:00:00Z");
  expect(w.asked).toEqual(["1| 10:00 person: first", "1| 10:00 person: second"]);
  expect(w.kept("week")).toHaveLength(1);
});

test("a clock corrected back into a folded week: what was told is not told again, what comes after is", async () => {
  const w = setup();
  w.say("2026-12-01T10:00:00Z", "told");
  w.say("2026-12-05T10:00:00Z", "said ahead of time");
  await w.run("2026-12-08T00:00:00Z");
  await w.run("2026-12-03T08:00:00Z");
  w.say("2026-12-03T09:00:00Z", "after the correction");
  await w.run("2026-12-04T00:00:00Z");
  expect(w.asked.map((q) => q.split(": ")[1])).toEqual(["told", "said ahead of time", "after the correction"]);
});

test("days still waiting are told before their week is made", async () => {
  const w = setup();
  w.put("day", "2026-12-14", ["Monday"]);
  w.say("2026-12-16T10:00:00Z", "Wednesday");
  await w.run("2026-12-22T00:00:00Z");
  expect(w.kept("week")).toEqual([["2026-W51", ["2026-12-14 Monday", "2026-12-16 short"]]]);
});

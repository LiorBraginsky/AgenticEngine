import { describe, expect, test } from "bun:test";
import type { UsageDayRow } from "@agentic/contracts";
import { spendingOf, thisMonth, timesOf, yearStart, type SpendBy, type SpendSpan } from "./spending-sums.js";

const NOW = new Date(2026, 11, 31, 15, 30);
const names = { model: (r: UsageDayRow) => r.model, service: (r: UsageDayRow) => r.endpoint ?? r.provider };
const row = (day: string, o: Partial<UsageDayRow> & { usd?: number | null } = {}): UsageDayRow => {
  const { usd = 1, ...rest } = o;
  return {
    day, provider: "p", model: "m", endpoint: null, activity: "task", billing: "metered", calls: 1,
    tokens: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, unknownCalls: 0 }, cost: { usd, unknownCalls: usd === null && (o.billing ?? "metered") === "metered" ? 1 : 0 }, ...rest,
  };
};
const look = (rows: readonly UsageDayRow[], by: SpendBy, span: SpendSpan, now = NOW) => spendingOf(rows, { by, span, now, names });
const at = (s: ReturnType<typeof look>, key: string): (number | undefined)[] => s.paid.map((p) => p.usd[s.times.findIndex((t) => t.key === key)]);

describe("the time shown", () => {
  const keys = (span: SpendSpan, now: Date): string[] => timesOf(span, now).map((t) => t.key);

  test("7 days end today and cross a month and a year", () => {
    expect(keys("week", new Date(2027, 0, 2, 0, 0))).toStrictEqual(["2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
  });

  test("a month is the whole calendar month, also a leap February", () => {
    expect([keys("month", NOW).length, keys("month", NOW)[0], keys("month", NOW).at(-1)]).toStrictEqual([31, "2026-12-01", "2026-12-31"]);
    expect([keys("month", new Date(2028, 1, 29)).length, keys("month", new Date(2028, 1, 1)).at(-1)]).toStrictEqual([29, "2028-02-29"]);
  });

  test("a year is twelve months up to this one, and what is asked for starts with the first", () => {
    const year = timesOf("year", new Date(2026, 1, 28));
    expect([year.length, year[0]?.key, year.at(-1)?.key]).toStrictEqual([12, "2025-03", "2026-02"]);
    expect(yearStart(new Date(2026, 1, 28))).toBe(year[0]!.start.getTime());
    expect(yearStart(new Date(2026, 7, 31))).toBe(new Date(2025, 8, 1).getTime());
  });

  test("the days when the clock changes are there once each", () => {
    const zoned = `
      import { timesOf } from "${new URL("./spending-sums.ts", import.meta.url).pathname}";
      const keys = (span, ...now) => timesOf(span, new Date(...now)).map((t) => t.key);
      console.log(JSON.stringify([keys("week", 2026, 9, 27, 0, 30), keys("week", 2026, 2, 30, 23, 30), new Set(keys("month", 2026, 9, 25)).size]));
    `;
    for (const zone of ["Europe/Kyiv", "America/Santiago"]) {
      const { stdout, stderr } = Bun.spawnSync([process.execPath, "-e", zoned], { env: { ...process.env, TZ: zone } });
      expect({ zone, said: stdout.toString() || stderr.toString() }).toEqual({ zone, said: `${JSON.stringify([
        ["2026-10-21", "2026-10-22", "2026-10-23", "2026-10-24", "2026-10-25", "2026-10-26", "2026-10-27"],
        ["2026-03-24", "2026-03-25", "2026-03-26", "2026-03-27", "2026-03-28", "2026-03-29", "2026-03-30"],
        31,
      ])}\n` });
    }
  });

  test("a day before the first or after the last is not counted, and the month in the band is this one only", () => {
    const rows = [row("2026-11-30"), row("2026-12-01"), row("2026-12-31"), row("2027-01-01"), row("2025-12-31")];
    expect([look(rows, "work", "month").all.usd, look(rows, "work", "week").all.usd, look(rows, "work", "year").all.usd]).toStrictEqual([2, 1, 3]);
    expect(thisMonth(rows, NOW).map((r) => r.day)).toStrictEqual(["2026-12-01", "2026-12-31"]);
  });
});

describe("the parts", () => {
  test("kinds of work are always the three, in one order, and a ritual is a task", () => {
    const s = look([row("2026-12-30", { activity: "memory", usd: 1 }), row("2026-12-30", { activity: "ritual", usd: 2 }), row("2026-12-30", { usd: 5 })], "work", "month");
    expect(s.paid.map((p) => [p.name, p.tone, p.sum.usd, p.share])).toStrictEqual([["Tasks", "1", 7, 7 / 8], ["Conversation", "2", null, 0], ["Memory", "3", 1, 1 / 8]]);
    expect(at(s, "2026-12-30")).toStrictEqual([7, 0, 1]);
    expect(look([], "work", "month")).toMatchObject({ all: { calls: 0, usd: null }, unpriced: [], unknownIn: [] });
  });

  test("every view of the same calls has the same sum, for each day too", () => {
    const rows = ["2026-12-05", "2026-12-06"].flatMap((day, d) => Array.from({ length: 8 }, (_, i) => row(day, { model: `m${i}`, provider: `p${i % 7}`, activity: (["task", "conversation", "memory", "ritual"] as const)[i % 4]!, usd: (i + 1) * (d + 1) })));
    for (const by of ["work", "model", "service"] as const) {
      for (const span of ["month", "year"] as const) {
        const s = look(rows, by, span);
        const sum = (values: (number | null)[]): number => values.reduce<number>((n, v) => n + (v ?? 0), 0);
        expect({ by, span, parts: sum(s.paid.map((p) => p.sum.usd)), all: s.all.usd }).toEqual({ by, span, parts: 108, all: 108 });
        for (const [i, t] of s.times.entries()) expect(sum(s.paid.map((p) => p.usd[i]!))).toBe(t.sum.usd ?? 0);
      }
    }
  });

  const colour = (p: { tone: string; shade: number }): string => `${p.tone}/${p.shade}`;
  const colours = (s: ReturnType<typeof look>): Record<string, string> => Object.fromEntries(s.paid.map((p) => [p.name, colour(p)]));

  test("more than five models are the five that cost most and Other, which names the rest", () => {
    const rows = [1, 7, 3, 6, 2, 5, 4].map((usd) => row("2026-12-31", { model: `m${usd}`, usd }));
    const s = look(rows, "model", "month");
    expect(s.paid.map((p) => [p.name, colour(p), p.sum.usd])).toStrictEqual([["m7", "1/0", 7], ["m6", "1/1", 6], ["m5", "1/2", 5], ["m4", "1/3", 4], ["m3", "1/4", 3], ["Other", "other/0", 3]]);
    expect([s.paid.at(-1)?.holds, at(s, "2026-12-31").at(-1)]).toStrictEqual([["m2", "m1"], 3]);
    expect(look(rows.slice(0, 5), "model", "month").paid.map((p) => p.name)).not.toContain("Other");
  });

  test("a company has one colour in both views, and its models are shades of it", () => {
    const rows = [
      row("2026-12-31", { provider: "north", model: "big", usd: 5 }), row("2026-12-31", { provider: "north", model: "small", usd: 1 }),
      row("2026-12-31", { provider: "south", model: "other", usd: 3 }),
    ];
    expect([colours(look(rows, "model", "month")), colours(look(rows, "service", "month"))]).toStrictEqual([{ big: "1/0", other: "2/0", small: "1/1" }, { north: "1/0", south: "2/0" }]);
  });

  test("a company and a model keep their colour when the time shown changes, also with more companies than colours", () => {
    const old = [row("2026-06-01", { provider: "a", model: "a1", usd: 90 }), row("2026-06-01", { provider: "b", model: "b1", usd: 50 })];
    const now = [row("2026-12-31", { provider: "b", model: "b2", usd: 1 }), row("2026-12-31", { provider: "a", model: "a2", usd: 2 }), row("2026-12-31", { provider: "c", model: "c1", usd: 3 })];
    const many = Array.from({ length: 5 }, (_, i) => row("2026-06-01", { provider: `old${i}`, model: `old${i}`, usd: 100 }));
    for (const rows of [[...old, ...now], [...many, ...old, ...now]]) {
      for (const by of ["model", "service"] as const) {
        const [year, month] = [colours(look(rows, by, "year")), colours(look(rows, by, "month"))];
        expect(Object.keys(month).length).toBeGreaterThan(2);
        expect(Object.entries(month).filter(([name, c]) => year[name] !== undefined && year[name] !== c)).toEqual([]);
      }
    }
    expect(colours(look([...old, ...now], "model", "month"))).toStrictEqual({ c1: "3/0", a2: "1/1", b2: "2/1" });
    expect(Object.values(colours(look([...many, ...now], "service", "month"))).toSorted()).toStrictEqual(["other/1", "other/2", "other/3"]);
  });

  test("no two parts shown together look the same, however many models and companies there were in the year", () => {
    const old = Array.from({ length: 9 }, (_, i) => row("2026-06-01", { provider: i < 4 ? "north" : `p${i}`, model: `old${i}`, usd: 100 - i }));
    const now = Array.from({ length: 5 }, (_, i) => row("2026-12-31", { provider: "north", model: `new${i}`, usd: 5 - i }));
    const apart = Array.from({ length: 5 }, (_, i) => row("2026-12-31", { provider: `late${i}`, model: `late${i}`, usd: 5 - i }));
    for (const rows of [[...old, ...now], [...old, ...apart]]) {
      for (const by of ["model", "service"] as const) {
        const seen = look(rows, by, "month").paid.map(colour);
        expect({ by, twice: seen.filter((c, i) => seen.indexOf(c) !== i) }).toEqual({ by, twice: [] });
      }
    }
  });

  test("one model from two places is two models, told apart by the place", () => {
    const s = look([row("2026-12-31", { usd: 2 }), row("2026-12-31", { provider: "compat", endpoint: "mine" })], "model", "month");
    expect(s.paid.map((p) => p.name)).toStrictEqual(["m, p", "m, mine"]);
  });

  test("a model on this Mac, one in a plan and one without a known price are named, but take no colour and no money", () => {
    const rows = [
      row("2026-12-31", { usd: 2 }), row("2026-12-31", { usd: null }),
      row("2026-12-31", { model: "free", billing: "local", endpoint: "box", usd: 0 }), row("2026-12-31", { model: "free2", billing: "local", endpoint: "other", usd: 0 }),
      row("2026-12-31", { model: "plan", billing: "plan", provider: "q", usd: null }), row("2026-12-31", { model: "voice", provider: "v", usd: null }),
    ];
    const models = look(rows, "model", "month");
    expect(models.paid.map((p) => [p.name, p.sum.usd, p.sum.unknownCost])).toStrictEqual([["m", 2, 1]]);
    expect(models.unpriced.map((p) => p.name).sort()).toStrictEqual(["free", "free2", "plan", "voice"]);
    expect([models.all.usd, models.all.unknownCost, models.unknownIn.toSorted()]).toStrictEqual([2, 2, ["m", "voice"]]);
    const services = look(rows, "service", "month");
    expect(services.unpriced.map((p) => [p.key === "local", p.sum.calls])).toContainEqual([true, 2]);
    expect(look(rows, "work", "month").all).toStrictEqual(models.all);
  });
});

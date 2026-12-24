import { expect, test } from "bun:test";
import { localDate, localDayOf, localTime } from "./local-day.js";

const HOUR = 3_600_000;
const at = (iso: string): number => Date.parse(iso);

test("a day runs from local midnight to local midnight, whatever the offset", () => {
  for (const [zone, noon, from] of [
    ["Europe/Kyiv", "2026-12-23T10:00:00Z", "2026-12-22T22:00:00Z"],
    ["Asia/Kathmandu", "2026-12-23T06:00:00Z", "2026-12-22T18:15:00Z"],
    ["Pacific/Kiritimati", "2026-12-22T22:00:00Z", "2026-12-22T10:00:00Z"],
    ["America/Los_Angeles", "2026-12-23T20:00:00Z", "2026-12-23T08:00:00Z"],
  ] as const) {
    expect([zone, localDayOf(at(noon), zone)]).toEqual([zone, { label: "2026-12-23", fromMs: at(from), toMs: at(from) + 24 * HOUR }]);
  }
});

test("the days the clocks change last 23 and 25 hours", () => {
  const spring = localDayOf(at("2026-03-29T09:00:00Z"), "Europe/Kyiv");
  const autumn = localDayOf(at("2026-10-25T09:00:00Z"), "Europe/Kyiv");
  expect([spring.label, (spring.toMs - spring.fromMs) / HOUR]).toEqual(["2026-03-29", 23]);
  expect([autumn.label, (autumn.toMs - autumn.fromMs) / HOUR]).toEqual(["2026-10-25", 25]);
});

test("a day whose midnight is skipped starts at its first existing minute", () => {
  const day = localDayOf(at("2026-04-24T09:00:00Z"), "Africa/Cairo");
  expect([day.label, localTime(day.fromMs, "Africa/Cairo"), (day.toMs - day.fromMs) / HOUR]).toEqual(["2026-04-24", "01:00", 23]);
});

test("the ends belong to the right day", () => {
  const { fromMs, toMs, label } = localDayOf(at("2026-12-23T10:00:00Z"), "Europe/Kyiv");
  expect([fromMs - 1, fromMs, toMs - 1, toMs].map((t) => localDate(t, "Europe/Kyiv"))).toEqual(["2026-12-22", label, label, "2026-12-24"]);
  expect(localDayOf(fromMs, "Europe/Kyiv")).toEqual({ fromMs, toMs, label });
});

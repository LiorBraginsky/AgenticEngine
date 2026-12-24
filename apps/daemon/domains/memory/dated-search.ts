import { capped } from "./action-records.js";
import type { EndedTask } from "./day-records.js";
import { localDate, localDayOf } from "./local-day.js";
import type { FoundPeriodLine, PeriodKind, PeriodRecords } from "./period-records.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const LINES_MAX = 40;
const TASKS_MAX = 10;
const WORDS_BESIDE_LINES_MAX = 8;
const WORDS_ALONE_MAX = 20;
const WORDS_MAX_CHARS = 500;
const WHEN = /^(\d{4})-(?:W(\d{2})|(\d{2})(?:-(\d{2}))?)$/u;

export interface Period {
  kind: PeriodKind;
  firstDay: string;
  lastDay: string;
}

export interface DatedHit {
  kind: "summary" | "task" | "archive";
  date: string;
  source: string;
  text: string;
}

export interface DatedSources {
  records: PeriodRecords;
  endedTasks?: (fromMs: number, toMs: number) => EndedTask[];
  timeZone: string;
}

const isoDay = (utcMs: number): string => new Date(utcMs).toISOString().slice(0, 10);

export function parsePeriod(when: string): Period | undefined {
  const m = WHEN.exec(when.trim());
  if (m === null) return undefined;
  const [year, week, month, day] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (m[2] !== undefined) {
    const jan4 = Date.UTC(year, 0, 4);
    const monday = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * DAY_MS + (week - 1) * 7 * DAY_MS;
    const thursdayYear = new Date(monday + 3 * DAY_MS).getUTCFullYear();
    return week >= 1 && thursdayYear === year ? { kind: "week", firstDay: isoDay(monday), lastDay: isoDay(monday + 6 * DAY_MS) } : undefined;
  }
  if (month < 1 || month > 12) return undefined;
  if (m[4] === undefined) return { kind: "month", firstDay: isoDay(Date.UTC(year, month - 1, 1)), lastDay: isoDay(Date.UTC(year, month, 0)) };
  const only = isoDay(Date.UTC(year, month - 1, day));
  return only === when.trim() ? { kind: "day", firstDay: only, lastDay: only } : undefined;
}

function localMidnights(label: string, timeZone: string): { fromMs: number; toMs: number } {
  const noon = Date.parse(`${label}T12:00:00Z`);
  const days = [noon, noon - 12 * HOUR_MS, noon + 12 * HOUR_MS].map((t) => localDayOf(t, timeZone));
  return days.find((d) => d.label === label) ?? days[0]!;
}

function evenly<T>(items: readonly T[], max: number): T[] {
  if (items.length <= max) return [...items];
  return Array.from({ length: max }, (_, i) => items[Math.floor((i * items.length) / max)]!);
}

function linesOf(period: Period, records: PeriodRecords): FoundPeriodLine[] {
  const all = records.linesBetween(period.firstDay, period.lastDay);
  const months = all.filter((l) => l.kind === "month");
  const closer = all.filter((l) => l.kind !== "month");
  const [first, second] = period.kind === "month" ? [months, closer] : [closer, months];
  return first.length > 0 ? first : second;
}

function closest<T extends { text: string }>(said: readonly T[], query: string, max: number): T[] {
  const words = [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w !== ""))];
  const scored = said.map((m, i) => ({ m, i, score: words.filter((w) => m.text.toLowerCase().includes(w)).length })).filter((s) => s.score > 0);
  if (scored.length === 0) return evenly(said, max);
  return scored.sort((a, b) => b.score - a.score || a.i - b.i).slice(0, max).sort((a, b) => a.i - b.i).map((s) => s.m);
}

export function searchPeriod(period: Period, query: string, { records, endedTasks, timeZone }: DatedSources): DatedHit[] {
  const { fromMs } = localMidnights(period.firstDay, timeZone);
  const { toMs } = localMidnights(period.lastDay, timeZone);
  const lines = linesOf(period, records);
  const said = records.messagesBetween(fromMs, toMs);
  return [
    ...evenly(lines, LINES_MAX).map((l): DatedHit => ({ kind: "summary", date: l.day, source: `my summary of that ${l.kind}`, text: l.text })),
    ...evenly(endedTasks?.(fromMs, toMs) ?? [], TASKS_MAX).map((t): DatedHit => ({ kind: "task", date: localDate(t.endedAt, timeZone), source: `background task: ${t.state}`, text: t.title })),
    ...closest(said, query, lines.length > 0 ? WORDS_BESIDE_LINES_MAX : WORDS_ALONE_MAX).map((m): DatedHit => ({
      kind: "archive",
      date: localDate(m.at, timeZone),
      source: m.role === "user" ? "you said" : "I said",
      text: capped(m.text, WORDS_MAX_CHARS),
    })),
  ];
}

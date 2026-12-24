import { monthOf, type Period } from "./calendar.js";
import type { EndedTask } from "./day-records.js";
import { localDate, localDayOf } from "./local-day.js";
import type { DayMessage, FoundPeriodLine, PeriodRecords } from "./period-records.js";

const HOUR_MS = 3_600_000;
const LINES_MAX = 40;
const TASKS_MAX = 10;
const WORDS_BESIDE_LINES_MAX = 8;
const WORDS_ALONE_MAX = 20;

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
  if (period.kind === "month") {
    const months = records.labelsOf("month");
    return all.filter((l) => l.kind === "month" || !months.has(monthOf(l.day)));
  }
  const closer = all.filter((l) => l.kind !== "month");
  return closer.length > 0 ? closer : all;
}

function matching(said: readonly DayMessage[], query: string, max: number): DayMessage[] {
  const texts = said.map((m) => m.text.toLowerCase());
  const words = [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w !== ""))];
  const scores = said.map(() => 0);
  for (const word of words) {
    const holders = texts.flatMap((text, i) => (text.includes(word) ? [i] : []));
    for (const i of holders) scores[i]! += Math.log((said.length + 1) / holders.length);
  }
  return said
    .map((m, i) => ({ m, i, score: scores[i]! }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, max)
    .sort((a, b) => a.i - b.i)
    .map((s) => s.m);
}

export function searchPeriod(period: Period, query: string, { records, endedTasks, timeZone }: DatedSources): DatedHit[] {
  const { fromMs } = localMidnights(period.firstDay, timeZone);
  const { toMs } = localMidnights(period.lastDay, timeZone);
  const lines = linesOf(period, records);
  const said = records.messagesBetween(fromMs, toMs);
  const max = lines.length > 0 ? WORDS_BESIDE_LINES_MAX : WORDS_ALONE_MAX;
  const matched = matching(said, query, max);
  const aside = query.trim() !== "" && matched.length === 0 ? ", does not match the query" : "";
  return [
    ...evenly(lines, LINES_MAX).map((l): DatedHit => ({ kind: "summary", date: l.day, source: `my summary of that ${l.kind}`, text: l.text })),
    ...evenly(endedTasks?.(fromMs, toMs) ?? [], TASKS_MAX).map((t): DatedHit => ({ kind: "task", date: localDate(t.endedAt, timeZone), source: `background task: ${t.state}`, text: t.title })),
    ...(matched.length > 0 ? matched : evenly(said, max)).map((m): DatedHit => ({
      kind: "archive",
      date: localDate(m.at, timeZone),
      source: `${m.role === "user" ? "you said" : "I said"}${aside}`,
      text: m.text,
    })),
  ];
}

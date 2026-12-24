import type { PeriodKind } from "./period-records.js";

const DAY_MS = 86_400_000;
const WHEN = /^(\d{4})-(?:W(\d{2})|(\d{2})(?:-(\d{2}))?)$/u;

export interface Period {
  kind: PeriodKind;
  firstDay: string;
  lastDay: string;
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

export function monthOf(day: string): string {
  const noon = Date.parse(`${day}T12:00:00Z`);
  const thursday = noon + (3 - ((new Date(noon).getUTCDay() + 6) % 7)) * DAY_MS;
  return isoDay(thursday).slice(0, 7);
}

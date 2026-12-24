const HOUR_MS = 3_600_000;
const LONGEST_DAY_MS = 50 * HOUR_MS;

const formats = new Map<string, Intl.DateTimeFormat>();

function formatOf(timeZone: string): Intl.DateTimeFormat {
  let f = formats.get(timeZone);
  if (f === undefined) {
    f = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    formats.set(timeZone, f);
  }
  return f;
}

function partsOf(ms: number, timeZone: string): (type: Intl.DateTimeFormatPartTypes) => string {
  const parts = formatOf(timeZone).formatToParts(ms);
  return (type) => parts.find((p) => p.type === type)?.value ?? "";
}

export function localDate(ms: number, timeZone: string): string {
  const part = partsOf(ms, timeZone);
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
}

export function localTime(ms: number, timeZone: string): string {
  const part = partsOf(ms, timeZone);
  return `${part("hour")}:${part("minute")}`;
}

function firstMs(after: number, upTo: number, holds: (ms: number) => boolean): number {
  let no = after;
  let yes = upTo;
  while (yes - no > 1) {
    const mid = no + Math.floor((yes - no) / 2);
    if (holds(mid)) yes = mid;
    else no = mid;
  }
  return yes;
}

export interface LocalDay {
  label: string;
  fromMs: number;
  toMs: number;
}

export function localDayOf(ms: number, timeZone: string): LocalDay {
  const label = localDate(ms, timeZone);
  return {
    label,
    fromMs: firstMs(ms - LONGEST_DAY_MS, ms, (t) => localDate(t, timeZone) >= label),
    toMs: firstMs(ms, ms + LONGEST_DAY_MS, (t) => localDate(t, timeZone) > label),
  };
}

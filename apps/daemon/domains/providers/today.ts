export interface Clock {
  now(): Date;
  timeZone(): string;
}

export const systemClock: Clock = {
  now: () => new Date(),
  timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
};

export function renderToday(clock: Clock): string {
  const timeZone = clock.timeZone();
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(clock.now());
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? "";
  return `Today is ${part("weekday")}, ${part("year")}-${part("month")}-${part("day")} (time zone ${timeZone}).`;
}

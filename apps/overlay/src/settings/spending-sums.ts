import { monthName, SPEND_GROUPS, spendGroup, type SpendGroup, type UsageDayRow } from "@agentic/contracts";
import { SHADES, type SeriesTone } from "../ui/index.js";
import { sumUsage, type UsageSum } from "./usage-view.js";

export type SpendBy = "work" | "model" | "service";
export type SpendSpan = "week" | "month" | "year";

const TONES = ["1", "2", "3", "4", "5"] as const satisfies readonly SeriesTone[];
const WEEK_DAYS = 7;
const YEAR_MONTHS = 12;
const OTHER = "Other";
const OTHERS: Colour = { tone: "other", shade: 0 };

export const WORK_NAMES: Readonly<Record<SpendGroup, string>> = { task: "Tasks", conversation: "Conversation", memory: "Memory" };

export interface SpendNames {
  model(row: UsageDayRow): string;
  service(row: UsageDayRow): string;
}

export interface SpendPart {
  key: string;
  name: string;
  service: string;
  sum: UsageSum;
  first?: UsageDayRow;
}

interface Colour {
  tone: SeriesTone;
  shade: number;
}

export interface PaidPart extends SpendPart, Colour {
  share: number;
  usd: number[];
  holds: string[];
}

export interface SpendTime {
  key: string;
  start: Date;
  sum: UsageSum;
}

export interface Spending {
  paid: PaidPart[];
  unpriced: SpendPart[];
  times: SpendTime[];
  all: UsageSum;
  unknownIn: string[];
}

const dayName = (d: Date): string => `${monthName(d)}-${String(d.getDate()).padStart(2, "0")}`;

export const yearStart = (now: Date): number => new Date(now.getFullYear(), now.getMonth() - YEAR_MONTHS + 1, 1).getTime();

export const thisMonth = (rows: readonly UsageDayRow[], now: Date): UsageDayRow[] => rows.filter((r) => r.day.startsWith(`${monthName(now)}-`));

export function timesOf(span: SpendSpan, now: Date): { key: string; start: Date }[] {
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  const starts = (count: number, at: (i: number) => Date): Date[] => Array.from({ length: count }, (_, i) => at(i));
  if (span === "year") return starts(YEAR_MONTHS, (i) => new Date(y, m - YEAR_MONTHS + 1 + i, 1)).map((start) => ({ key: monthName(start), start }));
  const days = span === "week" ? starts(WEEK_DAYS, (i) => new Date(y, m, d - WEEK_DAYS + 1 + i)) : starts(new Date(y, m + 1, 0).getDate(), (i) => new Date(y, m, i + 1));
  return days.map((start) => ({ key: dayName(start), start }));
}

const KEY: Readonly<Record<SpendBy, (r: UsageDayRow) => string>> = {
  work: (r) => spendGroup(r.activity),
  model: (r) => JSON.stringify([r.provider, r.endpoint, r.model, r.billing]),
  service: (r) => (r.billing === "local" ? "local" : JSON.stringify([r.provider, r.endpoint, r.billing])),
};

function grouped(rows: readonly UsageDayRow[], keyOf: (r: UsageDayRow) => string): Map<string, UsageDayRow[]> {
  const by = new Map<string, UsageDayRow[]>();
  for (const r of rows) {
    const own = by.get(keyOf(r));
    if (own) own.push(r);
    else by.set(keyOf(r), [r]);
  }
  return by;
}

const byCost = (a: { sum: UsageSum }, b: { sum: UsageSum }): number => (b.sum.usd ?? 0) - (a.sum.usd ?? 0) || b.sum.calls - a.sum.calls;

const companyOf = (r: UsageDayRow): string => JSON.stringify([r.provider, r.endpoint]);

function costliest(rows: readonly UsageDayRow[], keyOf: (r: UsageDayRow) => string): string[] {
  return [...grouped(rows, keyOf)].map(([key, own]) => ({ key, sum: sumUsage(own) })).filter((p) => p.sum.usd !== null).sort(byCost).map((p) => p.key);
}

function coloursOf(rows: readonly UsageDayRow[], keyOf: (r: UsageDayRow) => string): Map<string, Colour> {
  const byCompany = grouped(rows, companyOf);
  return new Map(costliest(rows, companyOf).flatMap((company, at) => {
    const tone = TONES[at] ?? "other";
    const past = Math.max(0, at - TONES.length + 1);
    return costliest(byCompany.get(company) ?? [], keyOf).map((key, i): [string, Colour] => [key, { tone, shade: Math.min(past + i, SHADES - 1) }]);
  }));
}

function toldApart(shown: readonly string[], colours: ReadonlyMap<string, Colour>, hasRest: boolean): Map<string, Colour> {
  const mark = ({ tone, shade }: Colour): string => `${tone} ${shade}`;
  const taken = new Set(hasRest ? [mark(OTHERS)] : []);
  const given = new Map<string, Colour>();
  const give = (key: string, colour: Colour): void => { taken.add(mark(colour)); given.set(key, colour); };
  const ownOf = (key: string): Colour => colours.get(key) ?? OTHERS;
  for (const key of shown) if (!taken.has(mark(ownOf(key)))) give(key, ownOf(key));
  for (const key of shown.filter((k) => !given.has(k))) {
    const own = ownOf(key);
    const shades = Array.from({ length: SHADES }, (_, i): Colour => ({ tone: own.tone, shade: (own.shade + i) % SHADES }));
    const spare = TONES.map((tone): Colour => ({ tone, shade: 0 }));
    give(key, [...shades, ...spare].find((c) => !taken.has(mark(c))) ?? own);
  }
  return given;
}

function named(rows: ReadonlyMap<string, readonly UsageDayRow[]>, by: SpendBy, names: SpendNames): SpendPart[] {
  const parts = [...rows].flatMap(([key, own]): SpendPart[] => {
    const first = own[0];
    if (first === undefined) return [];
    return [{ key, name: by === "model" ? names.model(first) : names.service(first), service: names.service(first), sum: sumUsage(own), first }];
  });
  const twice = (name: string): boolean => parts.filter((p) => p.name === name).length > 1;
  return parts.map((p) => (by === "model" && twice(p.name) ? { ...p, name: `${p.name}, ${p.service}` } : p));
}

export function spendingOf(rows: readonly UsageDayRow[], { by, span, now, names }: { by: SpendBy; span: SpendSpan; now: Date; names: SpendNames }): Spending {
  const timeOf = (r: UsageDayRow): string => (span === "year" ? r.day.slice(0, monthName(now).length) : r.day);
  const times = timesOf(span, now);
  const keys = new Set(times.map((t) => t.key));
  const inside = rows.filter((r) => keys.has(timeOf(r)));
  const inTime = grouped(inside, timeOf);
  const all = sumUsage(inside);
  const own = grouped(inside, KEY[by]);

  const paid = (part: SpendPart, { tone, shade }: Colour, partKeys: readonly string[], holds: string[] = []): PaidPart => ({
    ...part,
    tone,
    shade,
    holds,
    share: all.usd ? (part.sum.usd ?? 0) / all.usd : 0,
    usd: times.map((t) => sumUsage((inTime.get(t.key) ?? []).filter((r) => partKeys.includes(KEY[by](r)))).usd ?? 0),
  });
  const seen = {
    times: times.map((t) => ({ ...t, sum: sumUsage(inTime.get(t.key) ?? []) })),
    all,
    unknownIn: named(grouped(inside.filter((r) => r.billing === "metered" && r.cost.unknownCalls > 0), KEY.model), "model", names).map((p) => p.name),
  };
  if (by === "work") {
    const works = SPEND_GROUPS.map((g, i) => paid({ key: g, name: WORK_NAMES[g], service: "", sum: sumUsage(own.get(g) ?? []) }, { tone: TONES[i] ?? "other", shade: 0 }, [g]));
    return { ...seen, paid: works, unpriced: [] };
  }

  const parts = named(own, by, names).sort(byCost);
  const priced = parts.filter((p) => p.sum.usd !== null);
  const shown = priced.slice(0, TONES.length);
  const rest = priced.slice(TONES.length);
  const colours = toldApart(shown.map((p) => p.key), coloursOf(rows, KEY[by]), rest.length > 0);
  const restKeys = rest.map((p) => p.key);
  const other = rest.length === 0 ? [] : [paid({ key: "other", name: OTHER, service: "", sum: sumUsage(restKeys.flatMap((k) => own.get(k) ?? [])) }, OTHERS, restKeys, rest.map((p) => p.name))];
  return { ...seen, paid: [...shown.map((p) => paid(p, colours.get(p.key) ?? OTHERS, [p.key])), ...other], unpriced: parts.filter((p) => p.sum.usd === null) };
}

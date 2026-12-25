import type { ModelActivity, UsageRow } from "@agentic/contracts";
import { el } from "../ui/ds.js";
import { block, setting } from "./dom.js";
import { nameOf } from "./index-of-settings.js";

export interface UsageSum {
  calls: number;
  tokens: UsageRow["tokens"];
  usd: number | null;
  unknownCost: number;
  billings: ReadonlySet<UsageRow["billing"]>;
}

const KINDS: Record<ModelActivity, string> = { conversation: "Conversation", task: "Tasks", memory: "Memory", ritual: "Rituals" };
const COLUMNS = ["Model", "Calls", "Sent", "From cache", "Saved to cache", "Received", "Cost"] as const;
const UNITS = ["calls", "sent", "from cache", "saved to cache", "received"] as const;

const plus = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : a + b);

export function sumUsage(rows: readonly UsageRow[]): UsageSum {
  const paid = rows.filter((r) => r.billing === "metered");
  const known = (k: "input" | "output" | "cacheRead" | "cacheWrite"): number | null => rows.reduce<number | null>((n, r) => plus(n, r.tokens[k]), null);
  return {
    calls: rows.reduce((n, r) => n + r.calls, 0),
    tokens: {
      input: known("input"),
      output: known("output"),
      cacheRead: known("cacheRead"),
      cacheWrite: known("cacheWrite"),
      unknownCalls: rows.reduce((n, r) => n + r.tokens.unknownCalls, 0),
    },
    usd: paid.reduce<number | null>((n, r) => plus(n, r.cost.usd), null),
    unknownCost: paid.reduce((n, r) => n + r.cost.unknownCalls, 0),
    billings: new Set(rows.map((r) => r.billing)),
  };
}

const count = (n: number): string => n.toLocaleString("en-US");
export const calls = (n: number): string => `${count(n)} ${n === 1 ? "call" : "calls"}`;

export const aboutUsd = (usd: number): string =>
  usd > 0 && usd < 0.01 ? "Less than $0.01" : `About $${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function costOf({ billings, usd }: UsageSum): string {
  if (billings.has("metered")) return usd === null ? "Cost unknown" : aboutUsd(usd);
  if (billings.has("plan")) return billings.has("local") ? "In your plan or free" : "In your plan";
  return "Free, on this Mac";
}

const missingCost = (s: UsageSum): string | null => (s.usd !== null && s.unknownCost > 0 ? `plus ${calls(s.unknownCost)} with unknown cost` : null);

function missingTokens({ tokens: { unknownCalls, ...known } }: UsageSum): string | null {
  const allBlank = Object.values(known).every((n) => n === null);
  return unknownCalls === 0 || allBlank ? null : `plus ${calls(unknownCalls)} with unknown tokens`;
}

export function tokensOf({ tokens: { input, output, cacheRead, cacheWrite, unknownCalls } }: UsageSum): string {
  const total = [input, output, cacheRead, cacheWrite].reduce(plus, null);
  if (total === null) return "tokens unknown";
  return `${count(total)} tokens${unknownCalls > 0 ? `, ${calls(unknownCalls)} unknown` : ""}`;
}

function grouped<K>(rows: readonly UsageRow[], keyOf: (r: UsageRow) => K): [UsageRow, UsageSum][] {
  const by = new Map<K, UsageRow[]>();
  for (const r of rows) by.set(keyOf(r), [...(by.get(keyOf(r)) ?? []), r]);
  return [...by.values()]
    .flatMap((of): [UsageRow, UsageSum][] => (of[0] ? [[of[0], sumUsage(of)]] : []))
    .sort(([, a], [, b]) => (b.usd ?? 0) - (a.usd ?? 0) || b.calls - a.calls);
}

function total(sum: UsageSum): HTMLElement {
  return el("div", "us-total", [el("strong", undefined, [costOf(sum)]), el("span", undefined, [[missingCost(sum), calls(sum.calls), tokensOf(sum)].filter(Boolean).join(" · ")])]);
}

function kinds(rows: readonly UsageRow[]): HTMLElement {
  const sums = grouped(rows, (r) => r.activity);
  const most = Math.max(...sums.map(([, s]) => s.usd ?? 0));
  const list = el("ul", "us-kinds", sums.map(([{ activity }, s]) => {
    const bar = el("span", "us-track");
    if (s.usd) {
      const fill = el("span", "us-fill");
      fill.style.width = `${(s.usd / most) * 100}%`;
      bar.append(fill);
    }
    const tip = el("span", "us-tip", [`${calls(s.calls)} · ${tokensOf(s)}`]);
    tip.id = `us-tip-${activity}`;
    tip.setAttribute("role", "tooltip");
    const missing = missingCost(s);
    const item = el("li", "us-kind", [el("span", undefined, [KINDS[activity]]), bar, el("span", "us-cost", [costOf(s), missing === null ? null : el("small", undefined, [missing])]), tip]);
    item.tabIndex = 0;
    item.dataset["kind"] = activity;
    item.setAttribute("aria-describedby", tip.id);
    return item;
  }));
  return setting("usage-activity", block(nameOf("usage-activity"), [list]));
}

function models(rows: readonly UsageRow[], sourceOf: (r: UsageRow) => string): HTMLElement {
  const head = el("tr", undefined, COLUMNS.map((name) => {
    const th = el("th", undefined, [name]);
    th.scope = "col";
    th.setAttribute("role", "columnheader");
    return th;
  }));
  const lines = grouped(rows, (r) => JSON.stringify([r.provider, r.endpoint, r.model, r.billing])).map(([row, s]) => {
    const { input, cacheRead, cacheWrite, output } = s.tokens;
    const missing = [missingCost(s), missingTokens(s)].filter((m) => m !== null);
    const name = el("th", undefined, [row.model, el("small", undefined, [sourceOf(row)])]);
    name.scope = "row";
    name.setAttribute("role", "rowheader");
    const numbers = [s.calls, input, cacheRead, cacheWrite, output].map((n, i) => {
      const cell = el("td", undefined, [n === null ? "unknown" : count(n)]);
      cell.dataset["unit"] = i === 0 && n === 1 ? "call" : (UNITS[i] ?? "");
      return cell;
    });
    const cells = [...numbers, el("td", undefined, [costOf(s), ...missing.map((m) => el("small", undefined, [m]))])];
    for (const cell of cells) cell.setAttribute("role", "cell");
    return el("tr", undefined, [name, ...cells]);
  });
  const table = el("table", "us-models", [el("thead", undefined, [head]), el("tbody", undefined, lines)]);
  table.setAttribute("role", "table");
  for (const part of table.querySelectorAll("thead, tbody")) part.setAttribute("role", "rowgroup");
  for (const line of table.querySelectorAll("tr")) line.setAttribute("role", "row");
  const scroll = el("div", "us-scroll", [table]);
  scroll.tabIndex = 0;
  scroll.setAttribute("role", "region");
  scroll.setAttribute("aria-label", "By model");
  return setting("usage-models", block("By model", [scroll]));
}

export function renderUsage(rows: readonly UsageRow[], sourceOf: (r: UsageRow) => string): HTMLElement[] {
  return [total(sumUsage(rows)), kinds(rows), models(rows, sourceOf)];
}

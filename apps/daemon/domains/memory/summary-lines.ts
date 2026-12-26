import { capped } from "./action-records.js";
import type { MemoryScanner } from "./scanner/memory-scanner.js";

const LINE_MAX = 300;
const ANSWER_LINE = /^\s*(?:[-*•]\s*)?(\d{1,6})\s*\|\s*(\S.*)$/u;

const ITEM_MAX_CHARS = 1_200;
const ITEM_MIN_CHARS = 80;

export interface NumberedItem {
  head: string;
  text: string;
}

export function numbered(items: readonly NumberedItem[], budget: number): { text: string; sources: ReadonlySet<number> } {
  const each = Math.min(ITEM_MAX_CHARS, Math.max(ITEM_MIN_CHARS, Math.floor(budget / items.length)));
  const step = Math.max(1, (items.length * each) / budget);
  const rows: string[] = [];
  const sources = new Set<number>();
  for (let i = 0; Math.floor(i) < items.length; i += step) {
    const n = Math.floor(i);
    const { head, text } = items[n]!;
    sources.add(n + 1);
    const flat = text.replace(/\s+/gu, " ").trim();
    rows.push(`${n + 1}| ${head}: ${flat.length > each ? `${flat.slice(0, each)}…` : flat}`);
  }
  return { text: rows.join("\n").toWellFormed(), sources };
}

export interface SummaryLine {
  day: string;
  text: string;
}

export function safeLine(text: string, scanner: MemoryScanner, max = LINE_MAX): string | undefined {
  const line = capped(text, max);
  return line !== "" && scanner.scan({ content: line, scope: "cross-thread", authored_by: "machine" }).ok ? line : undefined;
}

export function parseSummary(answer: string, opts: { sources: ReadonlySet<number>; max: number; cut: boolean; scanner: MemoryScanner; dayOf: (source: number) => string }): SummaryLine[] {
  const rows = answer.split("\n");
  if (opts.cut) rows.pop();
  const out: SummaryLine[] = [];
  for (const row of rows) {
    const m = ANSWER_LINE.exec(row);
    if (m === null) continue;
    const source = Number(m[1]);
    if (!opts.sources.has(source)) continue;
    const text = safeLine(m[2]!, opts.scanner);
    if (text === undefined || out.some((l) => l.text === text && l.day === opts.dayOf(source))) continue;
    out.push({ day: opts.dayOf(source), text });
    if (out.length === opts.max) break;
  }
  return out;
}

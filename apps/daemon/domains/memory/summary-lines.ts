import { capped } from "./action-records.js";
import type { MemoryScanner } from "./scanner/memory-scanner.js";

const LINE_MAX = 300;
const ANSWER_LINE = /^\s*(?:[-*•]\s*)?(\d{1,6})\s*\|\s*(\S.*)$/u;

export interface SummaryLine {
  source: number;
  text: string;
}

export function safeLine(text: string, scanner: MemoryScanner): string | undefined {
  const line = capped(text, LINE_MAX);
  return line !== "" && scanner.scan({ content: line, scope: "cross-thread", authored_by: "machine" }).ok ? line : undefined;
}

export function parseSummary(answer: string, opts: { sources: ReadonlySet<number>; max: number; cut: boolean; scanner: MemoryScanner }): SummaryLine[] {
  const rows = answer.split("\n");
  if (opts.cut) rows.pop();
  const out: SummaryLine[] = [];
  for (const row of rows) {
    const m = ANSWER_LINE.exec(row);
    if (m === null) continue;
    const source = Number(m[1]);
    if (!opts.sources.has(source)) continue;
    const text = safeLine(m[2]!, opts.scanner);
    if (text === undefined || out.some((l) => l.text === text)) continue;
    out.push({ source, text });
    if (out.length === opts.max) break;
  }
  return out;
}

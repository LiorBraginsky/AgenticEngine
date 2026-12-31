import { complete, type ModelClient } from "../models/index.js";
import type { ConversationPage, ConversationPages, PageMessage } from "./conversation-page.js";
import type { SummariesSetting } from "./day-records.js";
import { localDate, localTime } from "./local-day.js";
import { applyChanges, firstThatFit, numberedPage, PAGE_LANGUAGE_REMINDER, PAGE_SYSTEM_PROMPT, type PageLine, type PageSource, parseChanges } from "./page-lines.js";
import type { MemoryScanner } from "./scanner/memory-scanner.js";

export const PAGE_MESSAGES_MAX = 100;
export const PAGE_TRIES_MAX = 6;
const INPUT_BUDGET = 24_000;
const INPUT_BUDGET_MIN = 6_000;
const ANSWER_MAX_TOKENS = 4096;
const WHOLE_PAGE = 3;
const NOTHING_COVERED = -1;

export interface PageWriterOptions {
  pages: ConversationPages;
  scanner: MemoryScanner;
  setting: () => SummariesSetting;
  model: () => ModelClient;
  now?: () => number;
  timeZone?: () => string;
}

export type PageOutcome = "saved" | "partly_saved" | "up_to_date" | "off" | "busy" | "failed" | "changed_meanwhile";

type Asked = { lines: PageLine[]; model: string } | { failed: string; countsAsTry: boolean };

export class PageWriter {
  private readonly running = new Set<string>();
  private readonly tries = new Map<string, { afterTurn: number; upTo: number; times: number }>();

  constructor(private readonly opts: PageWriterOptions) {}

  async cover(threadId: string, throughTurn: number, signal?: AbortSignal, firstAfter = NOTHING_COVERED): Promise<PageOutcome> {
    if (this.running.has(threadId)) return "busy";
    this.running.add(threadId);
    try {
      return await this.coverNext(threadId, throughTurn, signal, firstAfter);
    } catch (err) {
      console.error(`[memory] the conversation page waits for the next try: ${(err as { code?: unknown } | null)?.code ?? "unknown error"}`);
      return "failed";
    } finally {
      this.running.delete(threadId);
    }
  }

  private async coverNext(threadId: string, wanted: number, signal: AbortSignal | undefined, firstAfter: number): Promise<PageOutcome> {
    const { pages, setting } = this.opts;
    const { on, since } = setting();
    if (!on || since === null) return "off";
    const throughTurn = Math.min(wanted, pages.lastTurn(threadId) ?? NOTHING_COVERED);
    const readPage = (): ConversationPage => pages.read(threadId) ?? { throughTurn: this.tries.get(threadId)?.afterTurn ?? firstAfter, lines: [] };
    const before = readPage();
    if (before.throughTurn >= throughTurn) return "up_to_date";
    const readMessages = (): PageMessage[] => pages.messages(threadId, { afterTurn: before.throughTurn, throughTurn, since, max: PAGE_MESSAGES_MAX });
    const waiting = readMessages();
    const now = this.opts.now ?? Date.now;
    if (waiting.length === 0) {
      pages.save(threadId, { throughTurn, lines: before.lines }, "none", now());
      return "saved";
    }

    const tried = this.tries.get(threadId);
    const same = tried?.afterTurn === before.throughTurn && waiting[0]!.turn <= tried.upTo ? tried : undefined;
    const times = same?.times ?? 0;
    const timeZone = this.opts.timeZone?.() ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const items = waiting.map((m) => ({ head: `${localTime(m.at, timeZone)} ${m.role === "user" ? "person" : "assistant"}`, text: m.text }));
    const rows = firstThatFit(items, Math.max(INPUT_BUDGET_MIN, INPUT_BUDGET / 2 ** times));
    const shown = waiting.slice(0, rows.length);
    const all = shown.length === waiting.length && waiting.length < PAGE_MESSAGES_MAX;
    const covered = all ? throughTurn : shown.at(-1)!.turn;

    const asked = await this.ask(before.lines, rows, shown, timeZone, signal);
    if (signal?.aborted) return "failed";
    const after = setting();
    if (!after.on || after.since !== since) return "off";
    if (JSON.stringify([readPage(), readMessages().slice(0, shown.length)]) !== JSON.stringify([before, shown])) return "changed_meanwhile";

    if ("failed" in asked) {
      const upTo = Math.min(covered, same?.upTo ?? covered);
      if (asked.countsAsTry && times + 1 >= PAGE_TRIES_MAX) {
        console.error(`[memory] a part of the conversation was left out of its page: ${asked.failed}`);
        pages.save(threadId, { throughTurn: upTo, lines: before.lines }, "none", now());
        this.tries.delete(threadId);
        return upTo === throughTurn ? "saved" : "partly_saved";
      }
      if (asked.countsAsTry) this.tries.set(threadId, { afterTurn: before.throughTurn, upTo, times: times + 1 });
      console.error(`[memory] the conversation page waits for the next try: ${asked.failed}`);
      return "failed";
    }
    pages.save(threadId, { throughTurn: covered, lines: asked.lines }, asked.model, now());
    this.tries.delete(threadId);
    return all ? "saved" : "partly_saved";
  }

  private async ask(page: readonly PageLine[], rows: readonly string[], shown: readonly PageMessage[], timeZone: string, signal: AbortSignal | undefined): Promise<Asked> {
    const model = this.opts.model();
    const content = `PAGE:\n${numberedPage(page)}\n\nMESSAGES:\n${rows.join("\n")}\n\n${PAGE_LANGUAGE_REMINDER}`;
    const answer = await complete(model, { system: PAGE_SYSTEM_PROMPT, messages: [{ role: "user", content }], maxTokens: ANSWER_MAX_TOKENS }, signal);
    if (!answer.ok) return { failed: answer.kind, countsAsTry: answer.kind === "bad_request" || answer.kind === "too_long" };
    const read = answer.stopReason === "end" ? parseChanges(answer.text, page.length) : undefined;
    if (read === undefined) return { failed: "no usable answer", countsAsTry: true };
    const sources = new Map<number, PageSource>(shown.map((m, i) => [i + 1, { messageId: m.id, day: localDate(m.at, timeZone), person: m.role === "user" }]));
    const { lines, taken, lost } = applyChanges(page, read, { sources, scanner: this.opts.scanner });
    if (taken === 0 && lost > 0) return { failed: "no change could be taken", countsAsTry: true };
    if (page.length >= WHOLE_PAGE && lines.length === 0) return { failed: "the answer empties the page", countsAsTry: true };
    if (lost > 0) console.error(`[memory] the conversation page left out changes from ${lost} messages`);
    return { lines, model: `${model.ref.provider}:${model.ref.model}` };
  }
}

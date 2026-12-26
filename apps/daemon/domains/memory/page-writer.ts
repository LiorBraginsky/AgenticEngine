import { complete, type ModelClient } from "../models/index.js";
import type { ConversationPage, ConversationPages } from "./conversation-page.js";
import type { SummariesSetting } from "./day-records.js";
import { localDate, localTime } from "./local-day.js";
import { applyChanges, numberedPage, PAGE_SYSTEM_PROMPT, type PageSource, parseChanges } from "./page-lines.js";
import type { MemoryScanner } from "./scanner/memory-scanner.js";
import { numbered } from "./summary-lines.js";

export const PAGE_MESSAGES_MAX = 100;
const INPUT_BUDGET = 24_000;
const ANSWER_MAX_TOKENS = 4096;
const NOTHING_COVERED = -1;

export interface PageWriterOptions {
  pages: ConversationPages;
  scanner: MemoryScanner;
  setting: () => SummariesSetting;
  model: () => ModelClient;
  now?: () => number;
  timeZone?: () => string;
}

export type PageOutcome = "saved" | "up_to_date" | "off" | "failed" | "changed_meanwhile";

export class PageWriter {
  constructor(private readonly opts: PageWriterOptions) {}

  async cover(threadId: string, throughTurn: number, signal?: AbortSignal): Promise<PageOutcome> {
    const { pages, scanner, setting } = this.opts;
    const { on, since } = setting();
    if (!on || since === null) return "off";
    const before: ConversationPage = pages.read(threadId) ?? { throughTurn: NOTHING_COVERED, lines: [] };
    if (before.throughTurn >= throughTurn) return "up_to_date";
    const read = (): ReturnType<ConversationPages["messages"]> => pages.messages(threadId, { afterTurn: before.throughTurn, throughTurn, since, max: PAGE_MESSAGES_MAX });
    const messages = read();
    const now = this.opts.now ?? Date.now;
    if (messages.length === 0) {
      pages.save(threadId, { throughTurn, lines: before.lines }, "none", now());
      return "saved";
    }

    const timeZone = this.opts.timeZone?.() ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const items = messages.map((m) => ({ head: `${localTime(m.at, timeZone)} ${m.role === "user" ? "person" : "assistant"}`, text: m.text }));
    const { text, sources: shown } = numbered(items, INPUT_BUDGET);
    const model = this.opts.model();
    const content = `PAGE:\n${numberedPage(before.lines)}\n\nMESSAGES:\n${text}`;
    const answer = await complete(model, { system: PAGE_SYSTEM_PROMPT, messages: [{ role: "user", content }], maxTokens: ANSWER_MAX_TOKENS }, signal);
    if (signal?.aborted) return "failed";
    if (!answer.ok) {
      console.error(`[memory] the conversation page waits for the next try: ${answer.kind}`);
      return "failed";
    }
    const changes = answer.stopReason === "max_tokens" ? undefined : parseChanges(answer.text);
    if (changes === undefined) {
      console.error("[memory] the conversation page waits for the next try: no usable answer");
      return "failed";
    }

    const after = setting();
    if (!after.on || after.since !== since) return "off";
    const current = pages.read(threadId) ?? { throughTurn: NOTHING_COVERED, lines: [] };
    if (JSON.stringify([current, read()]) !== JSON.stringify([before, messages])) return "changed_meanwhile";

    const sources = new Map<number, PageSource>();
    messages.forEach((m, i) => {
      if (shown.has(i + 1)) sources.set(i + 1, { messageId: m.id, day: localDate(m.at, timeZone), person: m.role === "user" });
    });
    pages.save(threadId, { throughTurn, lines: applyChanges(before.lines, changes, { sources, scanner }) }, `${model.ref.provider}:${model.ref.model}`, now());
    return "saved";
  }
}

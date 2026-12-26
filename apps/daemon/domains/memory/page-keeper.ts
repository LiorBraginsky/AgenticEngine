import type { ModelClient } from "../models/index.js";
import type { ConversationPages } from "./conversation-page.js";
import type { SummariesSetting } from "./day-records.js";
import type { PageLine } from "./page-lines.js";
import type { PageForgetter } from "./page-forgetter.js";
import { type PageOutcome, PageWriter } from "./page-writer.js";
import type { MemoryScanner } from "./scanner/memory-scanner.js";

export const DUE = { messages: 70, chars: 24_000, covers: 8_000 };
export const OVERDUE = { messages: 90, chars: 28_000, covers: 12_000 };
export const TOO_LONG = { messages: 110, chars: 32_000, beyondLatest: 16_000 };
export const KEPT = { messages: 50, chars: 16_000 };
const COVERS_MESSAGES = 10;
const LATEST_KEPT = 10;
const FIRST_PAGE_MESSAGES = 100;
const PARTS_MAX = 10;
const REST_AFTER_FAILURE_MS = 10 * 60_000;

export interface PageForTurn {
  lines?: readonly PageLine[];
  tail: number | undefined;
}

export interface PageKeeperOptions {
  pages: ConversationPages;
  scanner: MemoryScanner;
  setting: () => SummariesSetting;
  model: () => ModelClient;
  waits?: () => boolean;
  forgetter?: Pick<PageForgetter, "stop">;
  now?: () => number;
  timeZone?: () => string;
}

export interface Waiting {
  turn: number;
  role: string;
  chars: number;
}

const charsOf = (messages: readonly Waiting[]): number => messages.reduce((sum, m) => sum + m.chars, 0);

const isTooLong = (waiting: readonly Waiting[]): boolean =>
  waiting.length >= TOO_LONG.messages || charsOf(waiting) >= Math.max(TOO_LONG.chars, charsOf(waiting.slice(-LATEST_KEPT)) + TOO_LONG.beyondLatest);

function dueUpTo(waiting: readonly Waiting[], limit: typeof DUE): number | undefined {
  if (waiting.length < limit.messages && charsOf(waiting) < limit.chars) return undefined;
  const throughTurn = coverUpTo(waiting);
  if (throughTurn === undefined || isTooLong(waiting)) return throughTurn;
  const covers = waiting.filter((m) => m.turn <= throughTurn);
  return covers.length >= COVERS_MESSAGES || charsOf(covers) >= limit.covers ? throughTurn : undefined;
}

export function coverUpTo(waiting: readonly Waiting[]): number | undefined {
  let chars = charsOf(waiting);
  let from = 0;
  while (from < waiting.length - LATEST_KEPT && (waiting.length - from > KEPT.messages || chars > KEPT.chars)) chars -= waiting[from++]!.chars;
  if (waiting[from]?.role === "assistant") {
    const before = waiting.slice(0, from).findLastIndex((m) => m.role === "user");
    const after = waiting.findIndex((m, i) => i > from && i <= waiting.length - LATEST_KEPT && m.role === "user");
    if (before > 0 && (after < 0 || !isTooLong(waiting.slice(before)))) from = before;
    else if (after > 0) from = after;
  }
  return waiting[from - 1]?.turn;
}

export class PageKeeper {
  private readonly writer: PageWriter;
  private readonly running = new Map<string, { stop: AbortController; local: boolean; done: Promise<void> }>();
  private readonly restUntil = new Map<string, number>();
  private readonly now: () => number;
  private stopped = false;

  constructor(private readonly opts: PageKeeperOptions) {
    this.writer = new PageWriter(opts);
    this.now = opts.now ?? Date.now;
  }

  forTurn(threadId: string): PageForTurn | undefined {
    const { pages, setting } = this.opts;
    const { on, since } = setting();
    if (!on || since === null) return undefined;
    const page = pages.read(threadId);
    const waiting = pages.waiting(threadId, page?.throughTurn ?? pages.lastTurnBefore(threadId, since) ?? -1, TOO_LONG.messages);
    const tail = isTooLong(waiting) ? undefined : waiting.length;
    return page === undefined ? { tail } : { lines: page.lines, tail: tail && Math.max(tail, LATEST_KEPT) };
  }

  personSpoke(threadId: string): void {
    const run = this.running.get(threadId);
    if (run?.local) run.stop.abort();
  }

  async replied(threadId: string): Promise<void> {
    await this.update(threadId, OVERDUE);
  }

  quiet(threadId: string): Promise<void> {
    return this.update(threadId, DUE);
  }

  settingChanged(): void {
    if (this.on()) return;
    for (const { stop } of this.running.values()) stop.abort();
    this.opts.pages.clear();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const runs = [...this.running.values()];
    for (const { stop } of runs) stop.abort();
    await Promise.all([...runs.map((r) => r.done), this.opts.forgetter?.stop()]);
  }

  private on(): boolean {
    const { on, since } = this.opts.setting();
    return on && since !== null;
  }

  private async update(threadId: string, limit: typeof DUE): Promise<void> {
    const { pages, setting } = this.opts;
    const { on, since } = setting();
    if (this.stopped || !on || since === null || this.opts.waits?.() === true || this.running.has(threadId) || this.now() < (this.restUntil.get(threadId) ?? 0)) return;
    const covered = pages.read(threadId)?.throughTurn ?? pages.lastTurnBefore(threadId, since) ?? -1;
    const throughTurn = dueUpTo(pages.waiting(threadId, covered), limit);
    if (throughTurn === undefined) return;
    const stop = new AbortController();
    const done = this.cover(threadId, throughTurn, stop.signal).finally(() => this.running.delete(threadId));
    this.running.set(threadId, { stop, local: this.opts.model().ref.local === true, done });
    await done;
  }

  private async cover(threadId: string, throughTurn: number, signal: AbortSignal): Promise<void> {
    let outcome: PageOutcome = "partly_saved";
    for (let part = 0; part < PARTS_MAX && outcome === "partly_saved" && !signal.aborted && (part === 0 || this.opts.waits?.() !== true); part++) outcome = await this.writer.cover(threadId, throughTurn, signal, Math.max(-1, throughTurn - FIRST_PAGE_MESSAGES));
    if (outcome === "failed" && !signal.aborted) this.restUntil.set(threadId, this.now() + REST_AFTER_FAILURE_MS);
    else this.restUntil.delete(threadId);
  }
}

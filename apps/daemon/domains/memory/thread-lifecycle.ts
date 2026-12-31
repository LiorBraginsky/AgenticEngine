import type { Envelope } from "@agentic/protocol";
import type { MemoryStore } from "./store.js";
import { isUuidShaped } from "./store.js";
import { currentConversationId } from "./current-conversation.js";
import type { WriteGate } from "./write-gate.js";
import type { SessionMessage } from "./memory-provider.js";
import type { PageForTurn } from "./page-keeper.js";
import { FactsBlocks } from "./facts-block.js";
import type { MemoryProvider } from "./memory-provider.js";
import { memDebug } from "./debug-log.js";
import { saidFromOutsideText } from "./engine-says.js";
import { localDate } from "./local-day.js";
import type { PeriodLine } from "./period-records.js";
import { fittingRecords, type RecordSearch } from "./records-for-turn.js";
import type { PageLine } from "./page-lines.js";
import { REDACTION_MARKER } from "./schema.js";
import { auditActionsByReply, RecalledFactLog, RememberedFactLog, ReplyActionLog, withReplyActions } from "./turn-actions.js";
import type { RememberedFact } from "./memory-provider.js";
import { rememberedFactIds, repliesWithTools, turnRecords, writeTurnRecords, type MessageInput } from "./action-records.js";

type SessionStart = Extract<Envelope, { type: "session_start" }>;

function errorClass(err: unknown): string {
  return err instanceof Error ? err.constructor.name : typeof err;
}

const TOOLS_UNKNOWN_AFTER_MS = 90 * 24 * 60 * 60 * 1000;
const TAIL_MIN = 50;
const TAIL_STEP = 20;
const TAIL_CHARS_MAX = 24_000;
const TAIL_CHARS_STEP = 8_000;
const LATEST_KEPT = 10;

const WHEN_IDLE_TIMEOUT_MS_DEFAULT = 5000;

function tailLength(messages: number): number {
  return messages <= TAIL_MIN ? TAIL_MIN : TAIL_MIN + ((messages - TAIL_MIN) % TAIL_STEP);
}

function tooOld(messages: readonly SessionMessage[]): number {
  const over = messages.reduce((sum, m) => sum + m.content.length, 0) - TAIL_CHARS_MAX;
  if (over <= 0) return 0;
  const drop = Math.ceil(over / TAIL_CHARS_STEP) * TAIL_CHARS_STEP;
  const most = Math.floor(Math.max(0, messages.length - LATEST_KEPT) / LATEST_KEPT) * LATEST_KEPT;
  let dropped = 0;
  let count = 0;
  while (count < most && (dropped < drop || messages[count]!.role === "assistant")) dropped += messages[count++]!.content.length;
  while (count > 0 && messages[count]!.role === "assistant") count--;
  return count;
}

function latestQuestion(messages: readonly SessionMessage[], from: number): number {
  let at = from;
  while (at > 0 && messages[at]?.role === "assistant") at--;
  return at;
}

export interface BegunTurn {
  threadId: string;
  priorMessages: SessionMessage[];
  injectedFactIds: string[];
  lastingCount?: number;
  page?: readonly PageLine[];
  records?: readonly PeriodLine[];
}

export class ThreadLifecycle {
  private readonly sessionToThread = new Map<string, string>();
  private readonly sessionHydratedCount = new Map<string, number>();
  private readonly sessionInput = new Map<string, MessageInput>();
  private readonly replyActions = new ReplyActionLog();
  private readonly recalled = new RecalledFactLog();
  private readonly remembered = new RememberedFactLog();
  private readonly whenIdleTimeoutMs: number;

  constructor(
    private readonly store: MemoryStore,
    private readonly gate: WriteGate,
    private readonly memoryProvider?: MemoryProvider,
    private readonly whenIdle?: () => Promise<void>,
    whenIdleTimeoutMs?: number,
    private readonly blocks = new FactsBlocks(),
    private readonly pageFor?: (threadId: string) => PageForTurn | undefined,
    private readonly searchRecords?: RecordSearch,
  ) {
    this.whenIdleTimeoutMs = whenIdleTimeoutMs ?? WHEN_IDLE_TIMEOUT_MS_DEFAULT;
  }

  async beginTurn(inbound: SessionStart): Promise<BegunTurn> {
    if (!inbound.thread_id) {
      const current = currentConversationId(this.store);
      if (current) return this.continueThread(current, inbound.text);
    }
    const requested = inbound.thread_id;
    const requestedMeta = requested ? this.store.readThreadMeta(requested) : null;
    const requestedForgotten = requestedMeta?.status === "forgotten";
    if (requested && requestedMeta && !requestedForgotten) {
      return this.continueThread(requested, inbound.text);
    }
    const adoptId = requested && isUuidShaped(requested) && !requestedForgotten ? requested : undefined;
    const newThreadId = this.store.createThread(undefined, adoptId);
    if (this.whenIdle) {
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<"timeout">((res) => {
        timeoutHandle = setTimeout(() => res("timeout"), this.whenIdleTimeoutMs);
      });
      const settled = await Promise.race([
        this.whenIdle().then(() => "idle" as const),
        timeoutPromise,
      ]);
      clearTimeout(timeoutHandle);
      if (settled === "timeout") {
        console.error(
          `[lifecycle] whenIdle timed out after ${this.whenIdleTimeoutMs}ms for new thread ${newThreadId} — proceeding with retrieve`,
        );
        memDebug("retrieve", { forThreadId: newThreadId, whenIdleTimedOut: true });
      }
    }
    const slice = this.memoryProvider
      ? await this.memoryProvider.retrieve(this.store, newThreadId, inbound.text, this.blocks)
      : { messages: [], injectedFactIds: [], lastingCount: 0 };
    return { threadId: newThreadId, priorMessages: slice.messages, injectedFactIds: slice.injectedFactIds, ...(slice.lastingCount !== undefined ? { lastingCount: slice.lastingCount } : {}) };
  }

  private async continueThread(threadId: string, said: string | undefined): Promise<BegunTurn> {
    const [slice, nearest] = await Promise.all([
      this.memoryProvider?.retrieve(this.store, threadId, said, this.blocks) ?? { messages: [], injectedFactIds: [], lastingCount: 0 },
      this.searchRecords?.(threadId, said ?? "") ?? [],
    ]);
    const page = this.pageFor?.(threadId);
    const { messages: tail, since } = this.readTail(threadId, page);
    const records = fittingRecords(nearest, since === undefined ? undefined : localDate(since, Intl.DateTimeFormat().resolvedOptions().timeZone));
    return { threadId, priorMessages: [...slice.messages, ...tail], injectedFactIds: slice.injectedFactIds, ...(slice.lastingCount !== undefined ? { lastingCount: slice.lastingCount } : {}), ...(page?.lines === undefined ? {} : { page: page.lines }), ...(records.length > 0 ? { records } : {}) };
  }

  bindSession(sessionId: string, threadId: string, hydratedCount: number, input?: MessageInput): void {
    this.sessionToThread.set(sessionId, threadId);
    this.sessionHydratedCount.set(sessionId, hydratedCount);
    if (input !== undefined) this.sessionInput.set(sessionId, input);
  }

  threadForSession(sessionId: string): string | undefined {
    return this.sessionToThread.get(sessionId);
  }

  endTurn(threadId: string, sessionId: string, finalMessages: SessionMessage[]): void {
    this.blocks.turnEnded(threadId);
    const hydratedCount = this.sessionHydratedCount.get(sessionId) ?? 0;
    const delta = finalMessages.slice(hydratedCount);
    const input = this.sessionInput.get(sessionId);
    const stored: { m: SessionMessage; id: string | undefined }[] = [];
    for (const m of delta) {
      const { actions, recalled, remembered, replaced, ...words } = m;
      const ids = this.gate.appendTurn(threadId, [words], sessionId, {
        actor: m.role === "user" ? "user" : "agent",
        authored_by: m.role === "user" ? "human" : "machine",
      });
      stored.push({ m, id: ids[0] });
      if (m.role === "user" && input !== undefined && ids[0] !== undefined) this.markInput(threadId, ids[0], input);
      if (m.role === "assistant" && actions && ids[0] !== undefined) this.replyActions.record(threadId, ids[0], actions);
      if (m.role === "assistant" && recalled && ids[0] !== undefined) this.recalled.record(ids[0], recalled);
      if (m.role === "assistant" && replaced) this.remembered.dropReplaced(replaced);
      if (m.role === "assistant" && remembered && ids[0] !== undefined) this.remembered.record(ids[0], remembered);
    }
    for (const { m, id } of stored) {
      if (m.role !== "assistant") continue;
      try {
        writeTurnRecords(this.store.rawDb(), { ...(id === undefined ? {} : { replyId: id }), records: turnRecords(m.recalled, m.actions), userIds: [], replaced: m.replaced ?? [], now: Date.now() });
      } catch (err) {
        console.error(`[lifecycle] action records not written for message ${id ?? "(none)"} of thread ${threadId}: ${errorClass(err)}`);
      }
    }
    this.sessionToThread.delete(sessionId);
    this.sessionHydratedCount.delete(sessionId);
    this.sessionInput.delete(sessionId);
  }

  private markInput(threadId: string, id: string, input: MessageInput): void {
    try {
      writeTurnRecords(this.store.rawDb(), { records: [], userIds: [id], input, replaced: [], now: Date.now() });
    } catch (err) {
      console.error(`[lifecycle] input mark not written for message ${id} of thread ${threadId}: ${errorClass(err)}`);
    }
  }

  private readTail(threadId: string, page?: PageForTurn): { messages: SessionMessage[]; since: number | undefined } {
    const count = this.store.countMessages(threadId);
    const needed = page?.tail ?? 0;
    const exact = page?.lines !== undefined && page.tail !== undefined;
    const limit = exact ? needed : Math.max(needed, tailLength(count));
    const meta = this.store.readThreadTailMeta(threadId, limit);
    const entries = this.store.readThreadTail(threadId, limit).map((message, i) => ({ ...meta[i]!, message }));
    const audited = auditActionsByReply(entries, this.store.readMemoryActionEvents(threadId), count <= limit);
    const replyIds = entries.filter((e) => e.message.role === "assistant").map((e) => e.id);
    const saved = rememberedFactIds(this.store.rawDb(), replyIds);
    const logged = this.replyActions.forThread(threadId);
    const withTools = repliesWithTools(this.store.rawDb(), replyIds);
    const fromOutside = saidFromOutsideText(this.store, replyIds);
    const recordsGone = (i: number): boolean =>
      entries[i]!.createdAt < Date.now() - TOOLS_UNKNOWN_AFTER_MS || entries[i - 1]?.message.content === REDACTION_MARKER;
    const messages = withReplyActions(entries, logged, audited, saved).map((m, i): SessionMessage => {
      const { id } = entries[i]!;
      const unknown = m.role === "assistant" && !logged?.has(id) && (fromOutside.has(id) || withTools.has(id) || recordsGone(i));
      return unknown ? { ...m, usedUnknownTools: true } : m;
    });
    const from = exact ? 0 : Math.min(tooOld(messages), latestQuestion(messages, messages.length - needed));
    return { messages: messages.slice(from), since: entries[from]?.createdAt };
  }

  recalledFacts(messageId: string): readonly string[] | undefined {
    return this.recalled.forReply(messageId);
  }

  rememberedFacts(messageId: string): readonly RememberedFact[] | undefined {
    return this.remembered.forReply(messageId);
  }

  forgetSession(sessionId: string): void {
    this.sessionToThread.delete(sessionId);
    this.sessionHydratedCount.delete(sessionId);
    this.sessionInput.delete(sessionId);
  }
}

import type { Envelope } from "@agentic/protocol";
import type { MemoryStore } from "./store.js";
import { isUuidShaped } from "./store.js";
import { currentConversationId } from "./current-conversation.js";
import type { WriteGate } from "./write-gate.js";
import type { SessionMessage } from "./memory-provider.js";
import type { MemoryProvider } from "./memory-provider.js";
import { memDebug } from "./debug-log.js";
import { auditActionsByReply, RecalledFactLog, RememberedFactLog, ReplyActionLog, withReplyActions } from "./turn-actions.js";
import type { RememberedFact } from "./memory-provider.js";
import { turnRecords, writeTurnRecords, type MessageInput } from "./action-records.js";

type SessionStart = Extract<Envelope, { type: "session_start" }>;

/** The class of a thrown value, for a log line that carries no message text. */
function errorClass(err: unknown): string {
  return err instanceof Error ? err.constructor.name : typeof err;
}

/** How many recent messages to hydrate into prior context (architect-time recency window). */
const TAIL_LIMIT = 50;

/**
 * Bounded-wait timeout (ms) for whenIdle before proceeding with retrieve.
 * On timeout: log + proceed anyway (never hang).
 * The default is 5000ms. Pass a custom value to the constructor for tests.
 */
const WHEN_IDLE_TIMEOUT_MS_DEFAULT = 5000;

/**
 * ThreadLifecycle — the SINGLE place the MF-01 behavioral change lives (§7.1).
 * Two-phase, because the daemon does NOT know the provider-minted session_id
 * until AFTER provider.advance():
 *   beginTurn(session_start)   → resolve thread_id (inbound; none ⇒ the current conversation,
 *                               or mint when there is none) + hydrate prior tail.
 *   bindSession(sid, thread, hydratedCount)  → record session_id→thread_id + how many
 *                               messages were hydrated, so endTurn can slice the DELTA only.
 *   endTurn(thread, sid, msgs) → flush ONLY the new-this-turn delta (msgs.slice(hydratedCount))
 *                               through the WRITE-GATE, then unbind.
 *
 * WHY hydratedCount is stored keyed by session_id (not by threadId or inline):
 *   For the mock provider, one logical turn spans TWO WS messages: session_start →
 *   awaiting_pick (no flush yet), then tool_result → done (the flush). hydratedCount is
 *   known at beginTurn (session_start) but needed at endTurn (tool_result). bindSession
 *   is called between the two — after provider.advance() returns the minted session_id —
 *   so it is the natural place to record the count under that session_id.
 *   Invariant: only the session_start-triggered beginTurn sets hydratedCount; a later
 *   non-session_start message of the same session does NOT call bindSession again, so
 *   the stored count is never accidentally reset to 0.
 *
 * v2-06 FIX-A: whenIdle? — optional hook returned by registerDistiller.
 *   On the new-thread FIRST turn ONLY, beginTurn awaits whenIdle() before retrieve()
 *   so the retrieve always sees facts committed by the most-recently-started distill run.
 *   Bounded at WHEN_IDLE_TIMEOUT_MS (5s) — on timeout, proceed + log (never hang).
 *
 * v2-08: the known-thread branch ALSO retrieves the cross-thread distilled slice
 *   (prepended before the tail) so a follow-up turn (turn 2+) keeps cross-thread
 *   memory. whenIdle stays NEW-THREAD-ONLY: the facts are already committed on a
 *   known-thread turn, and awaiting per turn would re-add latency + a per-turn block
 *   (the new-thread read-after-write race the whenIdle wait closes does NOT apply here).
 */
export class ThreadLifecycle {
  private readonly sessionToThread = new Map<string, string>();
  /** How many messages were hydrated (from the durable store) at beginTurn for each session. */
  private readonly sessionHydratedCount = new Map<string, number>();
  /** How each session's user turn arrived (spoken or typed), when the daemon could tell. */
  private readonly sessionInput = new Map<string, MessageInput>();
  /** The tools each reply ran (RAM only), shown to the model on later turns of the thread. */
  private readonly replyActions = new ReplyActionLog();
  /** The remembered facts each reply drew on (RAM only), shown under the reply in the feed. */
  private readonly recalled = new RecalledFactLog();
  /** The facts each reply's own remember calls made (RAM only, same bound): the feed's only source of a remember's fact id. */
  private readonly remembered = new RememberedFactLog();
  private readonly whenIdleTimeoutMs: number;

  constructor(
    private readonly store: MemoryStore,
    private readonly gate: WriteGate,
    private readonly memoryProvider?: MemoryProvider,
    private readonly whenIdle?: () => Promise<void>,
    /** Optional override for the whenIdle bounded-wait timeout (ms). Defaults to 5000.
     * Pass a small value in tests to keep the test fast. */
    whenIdleTimeoutMs?: number,
  ) {
    this.whenIdleTimeoutMs = whenIdleTimeoutMs ?? WHEN_IDLE_TIMEOUT_MS_DEFAULT;
  }

  async beginTurn(inbound: SessionStart): Promise<{ threadId: string; priorMessages: SessionMessage[]; injectedFactIds: string[] }> {
    // No thread_id: the daemon owns the one conversation and continues it, also after a restart.
    // A fresh thread is made only when there is none yet (or every thread was forgotten).
    if (!inbound.thread_id) {
      const current = currentConversationId(this.store);
      // Same as a known-thread turn (no whenIdle wait: the tail already holds this thread's words).
      if (current) return this.continueThread(current);
    }
    const requested = inbound.thread_id;
    // thread-forget 2e §3.3a: a status='forgotten' thread id is terminal — NOT adoptable and NOT
    // reusable. Treat it as UNKNOWN (fall through to mint) AND never pass it as adoptId (that
    // createThread INSERT would collide with the surviving husk PK). Both the known-thread and
    // adoptId branches gain the exclusion (spec §4 item 7). One PK read serves both.
    const requestedMeta = requested ? this.store.readThreadMeta(requested) : null;
    const requestedForgotten = requestedMeta?.status === "forgotten";
    if (requested && requestedMeta && !requestedForgotten) {
      // v2-08 fix A: a known-thread turn ALSO re-injects the cross-thread distilled
      // slice (the [remembered] facts) BEFORE the thread's own tail, so a follow-up
      // turn (turn 2+) keeps cross-thread memory. New-thread branch is unchanged.
      // whenIdle is NEW-THREAD-ONLY: the facts are already committed on a known-thread
      // turn, and awaiting per turn would re-add latency + a per-turn block (the
      // new-thread read-after-write race the whenIdle wait closes does NOT apply here).
      return this.continueThread(requested);
    }
    // No thread yet, or an unknown / forgotten thread_id ⇒ mint a NEW thread (MF-01 §3.1).
    // CM-01 adoption (spec §3.3): an unknown-but-UUID-shaped thread_id is adopted
    // as the new thread's id, so the overlay (which mints it client-side, since
    // session_ack carries no thread_id) and the daemon agree on the durable id
    // without any wire change. Non-UUID garbage is NOT adopted → fresh mint
    // (gotcha #9: no garbage durable keys). Single write path through createThread.
    const adoptId = requested && isUuidShaped(requested) && !requestedForgotten ? requested : undefined;
    const newThreadId = this.store.createThread(undefined, adoptId);
    // v2-06 FIX-A: on the new-thread FIRST turn, await whenIdle() before retrieve()
    // so retrieve always reads facts committed by the most-recently-started distill run.
    // Bounded at WHEN_IDLE_TIMEOUT_MS — on timeout, proceed + log (never hang).
    // Timer is always cleared (no leak): the timeout promise clears it on settle,
    // and the whenIdle promise also clears it on settle via the outer Promise.race winner.
    if (this.whenIdle) {
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<"timeout">((res) => {
        timeoutHandle = setTimeout(() => res("timeout"), this.whenIdleTimeoutMs);
      });
      const settled = await Promise.race([
        this.whenIdle().then(() => "idle" as const),
        timeoutPromise,
      ]);
      // Always clear the timer — prevents a dangling setTimeout after whenIdle() wins.
      clearTimeout(timeoutHandle);
      if (settled === "timeout") {
        console.error(
          `[lifecycle] whenIdle timed out after ${this.whenIdleTimeoutMs}ms for new thread ${newThreadId} — proceeding with retrieve`,
        );
        memDebug("retrieve", { forThreadId: newThreadId, whenIdleTimedOut: true });
      }
    }
    // Cross-thread distilled-slice injection (MF-02 injection-point) — fires on
    // the adopted id identically, because it keys off the returned newThreadId.
    const slice = this.memoryProvider
      ? await this.memoryProvider.retrieve(this.store, newThreadId)
      : { messages: [], injectedFactIds: [] };
    return { threadId: newThreadId, priorMessages: slice.messages, injectedFactIds: slice.injectedFactIds };
  }

  /** A known thread's turn: the distilled slice, then the thread's own tail. */
  private async continueThread(threadId: string): Promise<{ threadId: string; priorMessages: SessionMessage[]; injectedFactIds: string[] }> {
    const slice = this.memoryProvider
      ? await this.memoryProvider.retrieve(this.store, threadId)
      : { messages: [], injectedFactIds: [] };
    const tail = this.readTail(threadId);
    return { threadId, priorMessages: [...slice.messages, ...tail], injectedFactIds: slice.injectedFactIds };
  }

  /**
   * Record the session_id → thread_id binding AND the number of hydrated messages
   * (from beginTurn's priorMessages.length). Called once per session, after
   * provider.advance() returns the provider-minted session_id.
   */
  bindSession(sessionId: string, threadId: string, hydratedCount: number, input?: MessageInput): void {
    this.sessionToThread.set(sessionId, threadId);
    this.sessionHydratedCount.set(sessionId, hydratedCount);
    if (input !== undefined) this.sessionInput.set(sessionId, input);
  }

  threadForSession(sessionId: string): string | undefined {
    return this.sessionToThread.get(sessionId);
  }

  /**
   * Flush ONLY the turn DELTA (the messages new this turn) to the durable thread via
   * the WRITE-GATE, then unbind. The delta = finalMessages.slice(hydratedCount): the
   * provider re-attaches the hydrated prefix onto finalMessages so the LLM sees context,
   * but only the suffix (the messages actually produced this turn) must be persisted.
   */
  endTurn(threadId: string, sessionId: string, finalMessages: SessionMessage[]): void {
    const hydratedCount = this.sessionHydratedCount.get(sessionId) ?? 0;
    const delta = finalMessages.slice(hydratedCount);
    // MF-03 (5e, Q1): per-message authorship derives from role — a user turn is
    // human, an assistant turn is machine. appendTurn scans + stamps each message
    // individually; this replaces the MF-01/02 blanket "machine" stamp that
    // over-claimed for user turns. appendMessages assigns monotonic turn_index per
    // call (store.ts:80), so per-message flushing preserves order.
    const input = this.sessionInput.get(sessionId);
    // Every message of the turn is stored first: the records below are secondary, and a failed
    // records write must never cost the reply (nor store the user message twice on a retry).
    const stored: { m: SessionMessage; id: string | undefined }[] = [];
    for (const m of delta) {
      // The actions and fact ids stay out of the stored message (words only); the RAM logs key them
      // by its id, and the reply's action records (action-records.ts) are written beside it.
      const { actions, recalled, remembered, replaced, ...words } = m;
      const ids = this.gate.appendTurn(threadId, [words], sessionId, {
        actor: m.role === "user" ? "user" : "agent",
        authored_by: m.role === "user" ? "human" : "machine",
      });
      stored.push({ m, id: ids[0] });
      // The user message's input mark goes in right after it is stored (a messages column, not an
      // action record): a later message's append that throws must not cost it.
      if (m.role === "user" && input !== undefined && ids[0] !== undefined) this.markInput(threadId, ids[0], input);
      if (m.role === "assistant" && actions && ids[0] !== undefined) this.replyActions.record(threadId, ids[0], actions);
      if (m.role === "assistant" && recalled && ids[0] !== undefined) this.recalled.record(ids[0], recalled);
      if (m.role === "assistant" && replaced) this.remembered.dropReplaced(replaced);
      if (m.role === "assistant" && remembered && ids[0] !== undefined) this.remembered.record(ids[0], remembered);
    }
    // Then each reply's records (own transactions, after appendTurn committed and notified its
    // write observer, which must never run inside an open transaction). A failure is caught per
    // message and logged without contents; that reply's line falls back to the older derivation.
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

  /** How a stored user message arrived; a failure is logged by id and error class only. */
  private markInput(threadId: string, id: string, input: MessageInput): void {
    try {
      writeTurnRecords(this.store.rawDb(), { records: [], userIds: [id], input, replaced: [], now: Date.now() });
    } catch (err) {
      console.error(`[lifecycle] input mark not written for message ${id} of thread ${threadId}: ${errorClass(err)}`);
    }
  }

  /** The thread's tail; each reply carries the tools it ran, so the model does not deny them. */
  private readTail(threadId: string): SessionMessage[] {
    // Two reads in one synchronous step: same rows, same order.
    const meta = this.store.readThreadTailMeta(threadId, TAIL_LIMIT);
    const entries = this.store.readThreadTail(threadId, TAIL_LIMIT).map((message, i) => ({ ...meta[i]!, message }));
    const audited = auditActionsByReply(entries, this.store.readMemoryActionEvents(threadId), entries.length < TAIL_LIMIT);
    return withReplyActions(entries, this.replyActions.forThread(threadId), audited);
  }

  /** The ids of the remembered facts a stored reply drew on, while this daemon runs. */
  recalledFacts(messageId: string): readonly string[] | undefined {
    return this.recalled.forReply(messageId);
  }

  /** The facts a stored reply's own remember calls made, while this daemon runs. */
  rememberedFacts(messageId: string): readonly RememberedFact[] | undefined {
    return this.remembered.forReply(messageId);
  }

  /** Connection drop cleanup (mirrors index.ts close()). */
  forgetSession(sessionId: string): void {
    this.sessionToThread.delete(sessionId);
    this.sessionHydratedCount.delete(sessionId);
    this.sessionInput.delete(sessionId);
  }
}

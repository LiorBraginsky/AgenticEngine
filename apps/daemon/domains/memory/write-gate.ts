import type { MemoryStore } from "./store.js";
import type { SessionMessage } from "./memory-provider.js";
import { REDACTION_MARKER } from "./schema.js";
import type { MemoryScanner } from "./scanner/memory-scanner.js";
import { normalizeFactText } from "./normalize-fact-text.js";
import { memDebug } from "./debug-log.js";
import { turnEvents, type TurnSlot } from "./turn-actions.js";

export { REDACTION_MARKER };

/** thread-forget 2e (NIT-5): tombstone reason is metadata-not-content. mutations.reason is OUTSIDE
 *  the erase matrix (survives un-scrubbed), so forgetThread persists a FIXED constant regardless of
 *  the caller-supplied `reason` — no user free-text can ever reach that un-erasable column. */
const THREAD_FORGET_REASON = "thread_forget";
/** Same rule for the user's message and day forget: a fixed reason, never caller text. */
const MESSAGE_FORGET_REASON = "message_forget";

/**
 * Context every memory write carries. MF-01 only records `authored_by` (so the
 * mutations/messages provenance columns are populated); MF-03 (5d scan / 5e
 * no-overwrite) READS this same context — it FILLS policy here without adding a
 * second write path. This is the §7.1 localization point: all memory writes
 * choke through this one object.
 */
export interface WriteContext {
  actor: string;
  authored_by: "human" | "machine";
}

/**
 * Typed result for `WriteGate.forgetThread` (thread-forget 2e, spec §3.1). Never-throw
 * for caller-input cases (gotcha #9); internal faults (disk/DB errors) still propagate
 * as throws.
 */
export type ForgetThreadResult =
  | { ok: true } // applied — incl. idempotent repeat
  | { ok: false; reason: "not_found" } // unknown thread → route maps 404
  | { ok: false; reason: "refused_machine" }; // machine ctx → human-only by construction

/** Typed result for `forgetMessage` / `forgetRange`: how many messages the call erased. */
export type ForgetMessagesResult =
  | { ok: true; erased: number }
  | { ok: false; reason: "not_found" | "refused_machine" };

/**
 * WRITE-GATE (spec §3.3) — the SINGLE function every memory write flows through.
 * MF-03 fills two policies at the TOP of each method:
 *   5d scan: each message scanned at appendTurn; flagged messages are STILL
 *            archived (ARCHIVE-AS-TRUTH) but marked quarantined so the distiller
 *            skips them — they never reach an injected slice (#31).
 *   5e no-overwrite: a machine edit/forget of a human-authored entry is refused
 *            — appends a competing machine note (edit) or is a no-op (forget).
 *            Behavioral only; no audit row (Q2-minimal).
 */
export class WriteGate {
  constructor(
    private readonly store: MemoryStore,
    private readonly scanner: MemoryScanner,
  ) {
    this.repairMirrors();
  }

  /**
   * At daemon start: a mirror rewrite that failed after its forget committed (or a daemon that
   * died in between) is finished, so no user action is needed. Every message whose row is
   * forgotten loses its words in its thread's mirror; a thread that fails is tried at the next start.
   */
  private repairMirrors(): void {
    let threads: { thread_id: string }[];
    try {
      threads = this.store
        .rawDb()
        .query("SELECT DISTINCT m.thread_id AS thread_id FROM messages m JOIN mutations x ON x.target_message_id = m.id AND x.kind = 'tombstone'")
        .all() as { thread_id: string }[];
    } catch (err) {
      console.error("[memory] mirror repair skipped:", err); // a repair never stops the daemon start
      return;
    }
    for (const { thread_id } of threads) {
      try {
        this.redactForgottenInMirror(thread_id);
      } catch (err) {
        console.error(`[memory] mirror repair failed for thread ${thread_id}:`, err);
      }
    }
  }

  /** The thread's mirror holds no words of a forgotten message (a no-op when it already does not). */
  private redactForgottenInMirror(threadId: string): void {
    const ids = this.store
      .rawDb()
      .query("SELECT m.id AS id FROM messages m WHERE m.thread_id = ? AND EXISTS (SELECT 1 FROM mutations x WHERE x.target_message_id = m.id AND x.kind = 'tombstone')")
      .all(threadId) as { id: string }[];
    if (ids.length > 0) this.store.redactMirrorMessage(threadId, new Set(ids.map((r) => r.id)));
  }

  /**
   * Append a completed turn's messages to the durable thread. Returns message ids.
   * 5d: each message is scanned; a flagged message is STILL archived
   * (ARCHIVE-AS-TRUTH — never silently drop the user's words) but a minimal
   * quarantine marker is recorded, so the distiller skips it
   * (isMessageQuarantined) and it can never reach an injected slice (#31).
   *
   * thread-forget 2e (chunk-02 review MAJOR-2): a turn can reach this call on an
   * ALREADY-forgotten thread via a race — ThreadLifecycle.beginTurn's §3.3a adoption
   * check runs BEFORE it awaits memoryProvider.retrieve()/whenIdle(), so a concurrent
   * forgetThread can commit DURING that await window; the adoption decision is then
   * stale by the time endTurn flushes here. No-op (return []) rather than silently
   * re-appending plaintext onto an erased husk — the in-flight turn is dropped,
   * which matches user intent (the erase wins the race). Endpoint-safe: the sole
   * production caller (ThreadLifecycle.endTurn) discards this return value.
   */
  appendTurn(
    threadId: string,
    messages: SessionMessage[],
    sessionId: string,
    ctx: WriteContext,
  ): string[] {
    if (this.store.readThreadMeta(threadId)?.status === "forgotten") return [];
    const ids = this.store.appendMessages(threadId, messages, sessionId);
    messages.forEach((m, i) => {
      // No `scope` is passed here — messages (turns) have no scope concept.
      // The `scope-escalation` rule (machine write claiming global scope) is enforced
      // at the distillation layer (distiller-registration.ts), where distilled_facts
      // carry an explicit scope field. It cannot and should not fire at turn-append.
      const verdict = this.scanner.scan({ content: m.content, authored_by: ctx.authored_by });
      if (!verdict.ok) {
        this.store.recordQuarantine({ target_id: ids[i]!, rule: verdict.rule });
      }
    });
    return ids;
  }

  /**
   * forget = appended tombstone + hard-scrub of the referenced message content.
   * 5e: a machine forget of a human-authored entry is refused — no scrub, no
   * tombstone. Human content survives byte-intact. Behavioral only — no audit
   * row (Q2-minimal). A human forget is always applied.
   */
  forget(messageId: string, ctx: WriteContext, reason?: string): void {
    const db = this.store.rawDb();
    const now = Date.now();
    const threadId = this.threadOf(messageId);
    // 5e guard: machine cannot clobber a human-authored entry
    if (ctx.authored_by === "machine" && this.isHumanAuthored(messageId)) {
      return; // refused — human content survives byte-intact; no scrub, no record
    }
    const tx = db.transaction(() => {
      db.query(
        "INSERT INTO mutations (id, target_message_id, kind, actor, reason, replacement_content, authored_by, created_at) VALUES (?, ?, 'tombstone', ?, ?, NULL, ?, ?)",
      ).run(crypto.randomUUID(), messageId, ctx.actor, reason ?? null, ctx.authored_by, now);
      db.query("UPDATE messages SET content = ? WHERE id = ?").run(REDACTION_MARKER, messageId);
      // hybrid-retrieval chunk-03 (spec §0.3/§3.3): scrubbed content must be unreachable by
      // BOTH the vector leg AND the archive-lexical leg, atomically with the scrub itself —
      // deleteMessageDerived has no own tx (Task 4), so it commits together with the two
      // writes above. This is also HALF of the scrub-race guard: the other half is the
      // in-tx re-check inside upsertMessageEmbedding (store.ts) that refuses a late write
      // landing after this tx already committed.
      this.store.deleteMessageDerived(messageId);
    });
    tx();
    // v2-02: bump the per-thread mutation marker — applied forget path (human, or machine-over-machine;
    // the early return above blocks machine-over-human only) — mutation marker for v2-03's skip decision
    // (edit/forget are NOT append; they do not touch last_active_at — the marker tracks all three)
    this.store.bumpThreadMarker(threadId);
    // Rewrite the JSONL mirror so the message line's content is replaced with the
    // redaction marker. Required by plan.md §109 ("the mirror never holds plaintext
    // after a forget either") and spec §3.2 invariant 1 ("real erasure, not a soft hide").
    this.store.redactMirrorMessage(threadId, messageId);
    // Append the redaction event line so the audit trail records that a forget occurred.
    this.store.mirrorEvent(threadId, { event: "forget", target_message_id: messageId, actor: ctx.actor, created_at: now });
    // N1: any quarantine_markers row for this messageId is intentionally left — the tombstone
    // already hard-redacts the content, making the quarantine marker harmless (a dead filter
    // on a tombstoned message). Dropping it would require a new store method for ~zero benefit.
  }

  /**
   * forgetThread — content-erase a WHOLE conversation in ONE atomic tx (spec §3.1).
   * ZERO fact-table touches (ADR-0012 rider Ruling 2 — facts are source-independent;
   * structural, like ADR-0015 B1). NO bumpThreadMarker (§3.1 [critic m5] — 'forgotten'
   * is terminal). Human-only by construction (defense-in-depth mirror of editFact's
   * machine-ctx refusal). Idempotent: already-tombstoned messages are
   * skipped; a second call is a no-op that still returns { ok: true }.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- `reason` kept for API symmetry with forget/forgetFact; intentionally NOT persisted (NIT-5)
  forgetThread(threadId: string, ctx: WriteContext, reason?: string): ForgetThreadResult {
    if (ctx.authored_by === "machine") return { ok: false, reason: "refused_machine" };
    if (!this.store.threadExists(threadId)) return { ok: false, reason: "not_found" };
    const db = this.store.rawDb();
    const now = Date.now();
    const tx = db.transaction(() => {
      // not-yet-tombstoned messages only (idempotence)
      const rows = db.query(
        `SELECT m.id AS id FROM messages m
          WHERE m.thread_id = ?
            AND NOT EXISTS (SELECT 1 FROM mutations x WHERE x.target_message_id = m.id AND x.kind = 'tombstone')`,
      ).all(threadId) as { id: string }[];
      const insTomb = db.query(
        "INSERT INTO mutations (id, target_message_id, kind, actor, reason, replacement_content, authored_by, created_at) VALUES (?, ?, 'tombstone', ?, ?, NULL, ?, ?)",
      );
      const scrub = db.query("UPDATE messages SET content = ? WHERE id = ?");
      for (const { id } of rows) {
        insTomb.run(crypto.randomUUID(), id, ctx.actor, THREAD_FORGET_REASON, ctx.authored_by, now);
        scrub.run(REDACTION_MARKER, id);
        // tx-less by design — see MemoryStore.deleteMessageDerived (commits with THIS tx; no nested tx; bun:sqlite forbids it)
        this.store.deleteMessageDerived(id);
      }
      // husk (q#019 rider 1): status flip + defensive title scrub (no future content-derived title survives)
      db.query("UPDATE threads SET status = 'forgotten', title = NULL WHERE thread_id = ?").run(threadId);
      // §0.4 audit-trail scrub (rows KEPT — action/outcome/actor/timestamps survive)
      db.query("UPDATE memory_action_events SET fact_text = ? WHERE thread_id = ?").run(REDACTION_MARKER, threadId);
      // [critic MAJOR-2] legacy correction-plaintext scrub (COALESCE read would resurface it).
      // chunk-02 review MINOR-1: `reason` is a SIBLING column on the SAME correction rows and sat
      // OUTSIDE the erase matrix — the now-removed message-edit HTTP path used to forward the
      // caller's free-text `reason` verbatim, so a dogfood DB can hold a correction row whose
      // `reason` quotes conversation content. Scrub it in the SAME statement as replacement_content.
      db.query(
        `UPDATE mutations SET replacement_content = ?, reason = ?
          WHERE kind = 'correction'
            AND target_message_id IN (SELECT id FROM messages WHERE thread_id = ?)`,
      ).run(REDACTION_MARKER, REDACTION_MARKER, threadId);
    });
    tx(); // ATOMIC-ERASE INVARIANT: all writes above commit together or not at all
    // DB-first ordering (write-gate.ts:107-112): mirror is the sole post-tx step (§3.1a crash window accepted)
    this.store.redactMirrorThread(threadId);
    this.store.mirrorEvent(threadId, { event: "thread_forget", actor: ctx.actor, created_at: now });
    return { ok: true };
  }

  /**
   * The user's "forget this message": erases one message (user or Engine) as forgetThread erases
   * each of its messages, and scrubs the fact text of the memory actions of its turn from the
   * audit trail (turnEvents, the rule auditActionsByReply uses). Facts are not touched
   * (Ruling 2). Already forgotten → { erased: 0 }, and the scrubs run again.
   */
  forgetMessage(messageId: string, ctx: WriteContext): ForgetMessagesResult {
    if (ctx.authored_by === "machine") return { ok: false, reason: "refused_machine" };
    const db = this.store.rawDb();
    const row = db.query("SELECT thread_id FROM messages WHERE id = ?").get(messageId) as { thread_id: string } | null;
    if (row === null) return { ok: false, reason: "not_found" };
    return { ok: true, erased: this.eraseMessages([messageId], ctx, () => this.scrubTurnEvents(row.thread_id, [messageId])) };
  }

  /** The user's "forget this day": every message whose created_at is in [from, to), in any thread,
   *  and the fact text of the memory actions of each of those messages' turns (the forgetMessage
   *  rule: an event recorded before midnight for a turn stored after it goes with that turn). */
  forgetRange(from: number, to: number, ctx: WriteContext): ForgetMessagesResult {
    if (ctx.authored_by === "machine") return { ok: false, reason: "refused_machine" };
    const db = this.store.rawDb();
    const rows = db
      .query("SELECT id, thread_id FROM messages WHERE created_at >= ? AND created_at < ? ORDER BY created_at, rowid")
      .all(from, to) as { id: string; thread_id: string }[];
    const byThread = new Map<string, string[]>();
    for (const r of rows) byThread.set(r.thread_id, [...(byThread.get(r.thread_id) ?? []), r.id]);
    const scrubEvents = (): void => {
      for (const [threadId, ids] of byThread) this.scrubTurnEvents(threadId, ids);
    };
    return { ok: true, erased: this.eraseMessages(rows.map((r) => r.id), ctx, scrubEvents) };
  }

  /** §0.4 audit-trail scrub for the turns of some messages of one thread (rows kept, fact_text gone), as forgetThread does for a thread. */
  private scrubTurnEvents(threadId: string, messageIds: readonly string[]): void {
    const db = this.store.rawDb();
    const msgs = db
      .query("SELECT id, role, session_id AS sessionId, created_at AS createdAt FROM messages WHERE thread_id = ? ORDER BY turn_index, rowid")
      .all(threadId) as (TurnSlot & { id: string })[];
    const events = db
      .query("SELECT id, created_at FROM memory_action_events WHERE thread_id = ? ORDER BY created_at, rowid")
      .all(threadId) as { id: string; created_at: number }[];
    const scrub = db.query("UPDATE memory_action_events SET fact_text = ? WHERE id = ?");
    const indexOf = new Map(msgs.map((m, i) => [m.id, i]));
    const eventsOf = turnEvents(msgs, events); // each event's slot once per thread
    const done = new Set<string>();
    for (const messageId of messageIds) {
      const index = indexOf.get(messageId);
      if (index === undefined) continue;
      for (const ev of eventsOf(index)) {
        if (done.has(ev.id)) continue;
        done.add(ev.id);
        scrub.run(REDACTION_MARKER, ev.id);
      }
    }
  }

  /**
   * One atomic tx: for the not-yet-tombstoned ids, tombstone, content scrub, embedding + FTS rows,
   * and the plaintext of their corrections (content and reason), the same per-message erase as
   * forgetThread; `scrubEvents` (the audit-trail scrub) commits with it. Then, per thread of a
   * requested message: the JSONL mirror first loses the words of EVERY forgotten message of the
   * thread (a rewrite that failed after an earlier commit is repaired here too), then the marker
   * bump and the `forget` event lines for messages erased now. A failure in one thread does not
   * skip the others; the failures are thrown once every thread was tried.
   * Returns how many messages this call erased.
   */
  private eraseMessages(ids: readonly string[], ctx: WriteContext, scrubEvents: () => void): number {
    const db = this.store.rawDb();
    const now = Date.now();
    const threads = new Set<string>();
    const erasedNow = new Map<string, string[]>();
    const tx = db.transaction(() => {
      const pick = db.query(
        `SELECT m.thread_id AS thread_id,
                EXISTS (SELECT 1 FROM mutations x WHERE x.target_message_id = m.id AND x.kind = 'tombstone') AS gone
           FROM messages m WHERE m.id = ?`,
      );
      const insTomb = db.query(
        "INSERT INTO mutations (id, target_message_id, kind, actor, reason, replacement_content, authored_by, created_at) VALUES (?, ?, 'tombstone', ?, ?, NULL, ?, ?)",
      );
      const scrub = db.query("UPDATE messages SET content = ? WHERE id = ?");
      const scrubCorrections = db.query(
        "UPDATE mutations SET replacement_content = ?, reason = ? WHERE kind = 'correction' AND target_message_id = ?",
      );
      for (const id of ids) {
        const row = pick.get(id) as { thread_id: string; gone: number } | null;
        if (!row) continue; // unknown id
        threads.add(row.thread_id);
        if (row.gone) continue; // already tombstoned (idempotence): only its mirror is redacted again
        insTomb.run(crypto.randomUUID(), id, ctx.actor, MESSAGE_FORGET_REASON, ctx.authored_by, now);
        scrub.run(REDACTION_MARKER, id);
        scrubCorrections.run(REDACTION_MARKER, REDACTION_MARKER, id);
        this.store.deleteMessageDerived(id); // tx-less by design: commits with this tx
        erasedNow.set(row.thread_id, [...(erasedNow.get(row.thread_id) ?? []), id]);
      }
      scrubEvents();
    });
    tx(); // all DB writes above commit together or not at all
    let erased = 0;
    const failures: unknown[] = [];
    for (const threadId of threads) {
      try {
        this.redactForgottenInMirror(threadId);
      } catch (err) {
        failures.push(err);
      }
      const erasedHere = erasedNow.get(threadId) ?? [];
      erased += erasedHere.length;
      if (erasedHere.length === 0) continue;
      try {
        this.store.bumpThreadMarker(threadId);
        for (const id of erasedHere) this.store.mirrorEvent(threadId, { event: "forget", target_message_id: id, actor: ctx.actor, created_at: now });
      } catch (err) {
        failures.push(err);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "forget: mirror writes failed in more than one thread");
    return erased;
  }

  /**
   * forgetFact — durable delete of a distilled fact by its text + provenance (v2-04).
   *
   * v2-04 rewrite: durable delete via deleteMachineFactsByForget; the AFTER DELETE trigger
   * cleans fact_fts + fact_topics. No forgotten_facts write on this path (Ruling 1-b).
   * B1 untouched: no scrub of messages.content, no mutations row.
   *
   * Under incremental + stable-id + watermark, a durably-deleted fact is NOT re-derived on
   * a normal dismiss, so THIS HTTP path still has no need to write forgotten_facts (Ruling
   * 1-b, unchanged). The table itself is NOT dormant in 2c, though: MemoryActionPort.forget
   * (the tool path) DOES record a row on every applied tool-forget, and the D6b delta-apply
   * consult (distiller-registration.ts) reads it to suppress re-derivation there — LIVE again
   * via that path, just not via this one.
   *
   * DOES NOT call tombstoneFact — the isMessageId throw stays on the message path (ADR-0015 decision 1).
   * 5e guard: deleteMachineFactsByForget carries authored_by != 'human' guard.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- ctx and reason are positional (Hatch calls with all 4 args); argsIgnorePattern not configured
  forgetFact(factText: string, provenance: string, ctx: WriteContext, reason?: string): void {
    const norm = normalizeFactText(factText);
    // Durable delete via trigger-backed deleteFactById loop (5e guard inside)
    this.store.deleteMachineFactsByForget(provenance, norm);
    // ── D1 forget log (env-gated, zero-cost when OFF) ─────────────────────────
    memDebug("forget", {
      route: "forgetFact",
      target: { provenance, normalizedText: norm },
      deletedIds: [],
      deletedCount: 0, // deleteMachineFactsByForget does not return ids/count — conservative log
    });
  }

  /**
   * forgetFactById — v2-06 C-fix: the precise forget intent (ADR-0015 decision-1 intent dispatch).
   *
   * Deletes exactly the stable-id row; NEVER scrubs messages (B1). The HTTP path is
   * human-ctx, so a human deleting a human pin is allowed; the machine-ctx refusal is
   * the 2c (5e) seam.
   *
   * REFINE (owner): forget-by-id NOW; finer message-level provenance is DEFERRED to the
   * future THREAD-forget.
   *
   * The text/provenance forgetFact primitive above survives for its unit tests but has NO caller
   * route post-v2-07 (the over-deleting HTTP fallback was removed; it over-deleted all facts
   * sharing a thread provenance — store.deleteMachineFactsByForget).
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- reason kept for API symmetry with forgetFact; argsIgnorePattern not configured
  forgetFactById(factId: string, ctx: WriteContext, reason?: string): void {
    // Resolve the row to check authored_by (5e seam)
    const db = this.store.rawDb();
    const row = db.query("SELECT authored_by FROM distilled_facts WHERE id = ?").get(factId) as { authored_by: string } | null;
    if (!row) {
      // Idempotent: unknown id is a no-op
      memDebug("forget", {
        route: "forgetFactById",
        target: { factId },
        deletedIds: [],
        deletedCount: 0,
      });
      return;
    }
    // 5e seam: machine ctx must not delete a human-authored row
    if (row.authored_by === "human" && ctx.authored_by === "machine") {
      memDebug("forget", {
        route: "forgetFactById",
        target: { factId },
        deletedIds: [],
        deletedCount: 0,
        refused: "5e-machine-vs-human",
      });
      return;
    }
    this.store.deleteFactById(factId);
    // ── D1 forget log (env-gated, zero-cost when OFF) ─────────────────────────
    memDebug("forget", {
      route: "forgetFactById",
      target: { factId },
      deletedIds: [factId],
      deletedCount: 1,
    });
  }

  /**
   * editFact — human correction of a distilled fact's TEXT (chunk-05 FACT-EDIT; ADR-0012 5a).
   *
   * Delegates to store.editFactById: updates the text in place (id stable) + stamps
   * authored_by='human' so the fact is 5e-protected against future machine re-derivation
   * (distiller-registration Q5 step 3 never-replace-human demote + factExistsByDedupKey suppress).
   * NEVER scrubs messages, NEVER writes a tombstone (B1 — the fact path never touches messages/mutations).
   *
   * 5e seam (mirrors forgetFactById): a MACHINE ctx must not overwrite a human-authored fact → no-op.
   * The HTTP path is human-ctx (HTTP_CTX), so this refusal never fires there; it reserves the 2c
   * (agent memory-action) seam. A human editing any fact (human OR machine) is always applied.
   * Returns true iff applied (false = id absent OR a machine-over-human refusal → the route maps to 404).
   */
  editFact(factId: string, newText: string, ctx: WriteContext, reason?: string): boolean {
    const db = this.store.rawDb();
    const row = db.query("SELECT authored_by FROM distilled_facts WHERE id = ?").get(factId) as { authored_by: string } | null;
    if (!row) return false;
    // Defense-in-depth (spec §3.2 D2d, 2c chunk-01): reject ANY machine ctx outright, before
    // delegating. store.editFactById's stamp is unconditionally 'human' — a machine-over-MACHINE
    // ctx would otherwise promote a machine fact to 5e-protected human-owned (inverting
    // never-replace-human), the 5e jackpot. This never fires on the HTTP path (human-ctx only);
    // it closes the seam ahead of the agent memory-action port being wired through this method.
    if (ctx.authored_by === "machine") return false;
    const applied = this.store.editFactById(factId, newText, { actor: ctx.actor, reason });
    // D6c (human un-forget leg, spec §3.6): a human authoring/editing a fact whose normalized
    // text matches a forgotten_facts row clears that row — the explicit human re-assertion
    // beats a stale forget-suppression record (precedence: human ▷ un-forget ▷ forget-record).
    if (applied) this.store.clearForgottenByNormalizedText(normalizeFactText(newText), normalizeFactText(newText));
    return applied;
  }

  /**
   * edit = appended correction record referencing the original (never in-place).
   * 5e: a machine edit of a human-authored entry is refused as a clobber —
   * appended as a competing, low-precedence machine note instead (MUTATION-AS-
   * APPEND). The store's "latest HUMAN correction wins, else latest correction"
   * precedence means the human's content still surfaces. No audit row (Q2-minimal).
   * A human edit is always applied.
   */
  edit(messageId: string, replacement: string, ctx: WriteContext, reason?: string): void {
    const db = this.store.rawDb();
    const now = Date.now();
    // B1: validate existence BEFORE any INSERT — threadOf throws for unknown ids,
    // preventing an orphaned mutations row with a dangling target_message_id FK.
    const threadId = this.threadOf(messageId);
    // thread-forget 2e (chunk-01 review MINOR-2; chunk-02 review MAJOR-2 corrected this comment):
    // 'forgotten' is terminal. edit() is message-id-keyed — the §3.3a adoption exclusion and the
    // §0.5 live-guard are thread-adoption-keyed and do NOT cover this path. Without this, a future
    // edit() caller could re-introduce plaintext into mutations.replacement_content AND append a
    // plaintext `edit` mirror line onto a just-scrubbed thread. This is an EXPLICIT guard — NOT
    // "by construction" via §3.3a: §3.3a only excludes a forgotten id at ADOPTION time, and a race
    // (beginTurn's await window) can still land a write here after the thread was forgotten mid-turn.
    // appendTurn (above) carries the identical explicit guard for the same reason.
    // (Reachability today = NONE for edit(): it lost its production caller at the 2d message-edit removal.)
    if (this.store.readThreadMeta(threadId)?.status === "forgotten") return;
    // 5e guard: machine edit of human entry → no-op (human content survives
    // byte-intact). Q2-minimal: no competing row is written; the un-changed
    // original is the behavioral proof. A human edit is always applied.
    if (ctx.authored_by === "machine" && this.isHumanAuthored(messageId)) {
      return;
    }
    db.query(
      "INSERT INTO mutations (id, target_message_id, kind, actor, reason, replacement_content, authored_by, created_at) VALUES (?, ?, 'correction', ?, ?, ?, ?, ?)",
    ).run(crypto.randomUUID(), messageId, ctx.actor, reason ?? null, replacement, ctx.authored_by, now);
    // v2-02: bump the per-thread mutation marker — applied edit path (human, or machine-over-machine;
    // the early return above blocks machine-over-human only) — mutation marker for v2-03's skip decision
    this.store.bumpThreadMarker(threadId);
    this.store.mirrorEvent(threadId, { event: "edit", target_message_id: messageId, replacement, actor: ctx.actor, created_at: now });
    // Un-forget block REMOVED (v2-04): the durable-delete path no longer writes forgotten_facts
    // on a fact-forget, so there is no per-dismiss suppression record to clear.
    // clearForgottenByNormalizedText is retained as dormant v2-05 optional ordered-replay Layer-T
    // substrate (no live per-dismiss consumer).
  }

  /**
   * A message is human-authored if its archive role is 'user' (a human turn)
   * OR a human correction already exists for it (human has edited this entry).
   * 5e keys off role (not the authored_by scan context) because the Q1 fix
   * in ThreadLifecycle.endTurn now stamps per-message, but role is the durable
   * truth in the archive.
   *
   * THIS is the load-bearing 5e enforcement point. The COALESCE precedence in
   * store.ts readThreadTail/readThreadMessagesForDistill is NOT a second line of
   * defense — when no human correction row exists it falls through to any machine
   * correction. The full 5e guarantee rests on this check being the SOLE gatekeeper
   * for the mutations table. Any future mutations writer MUST replicate this guard
   * or it silently reopens the 5e hole. Ref: MF-03 §5e, ADR-0012 decision 5e.
   */
  private isHumanAuthored(messageId: string): boolean {
    const db = this.store.rawDb();
    const msg = db.query("SELECT role FROM messages WHERE id = ?").get(messageId) as { role: string } | null;
    if (msg?.role === "user") return true;
    const human = db.query("SELECT 1 FROM mutations WHERE target_message_id = ? AND authored_by = 'human' LIMIT 1").get(messageId);
    return human !== null;
  }

  private threadOf(messageId: string): string {
    const row = this.store.rawDb().query("SELECT thread_id FROM messages WHERE id = ?").get(messageId);
    if (!row) throw new Error(`[WriteGate] message ${messageId} not found — cannot determine thread`);
    return (row as { thread_id: string }).thread_id;
  }
}

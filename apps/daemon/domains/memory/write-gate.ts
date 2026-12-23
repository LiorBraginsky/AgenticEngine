import type { MemoryStore } from "./store.js";
import type { SessionMessage } from "./memory-provider.js";
import { REDACTION_MARKER } from "./schema.js";
import type { MemoryScanner } from "./scanner/memory-scanner.js";
import { normalizeFactText } from "./normalize-fact-text.js";
import { memDebug } from "./debug-log.js";
import { turnEvents, type TurnSlot } from "./turn-actions.js";
import { deleteTurnRecords } from "./action-records.js";

export { REDACTION_MARKER };

const MESSAGE_FORGET_REASON = "message_forget";

export interface WriteContext {
  actor: string;
  authored_by: "human" | "machine";
}

export type ForgetMessagesResult =
  | { ok: true; erased: number }
  | { ok: false; reason: "not_found" | "refused_machine" };

export class WriteGate {
  constructor(
    private readonly store: MemoryStore,
    private readonly scanner: MemoryScanner,
  ) {
    this.repairMirrors();
  }

  private repairMirrors(): void {
    let threads: { thread_id: string }[];
    try {
      threads = this.store
        .rawDb()
        .query("SELECT DISTINCT m.thread_id AS thread_id FROM messages m JOIN mutations x ON x.target_message_id = m.id AND x.kind = 'tombstone'")
        .all() as { thread_id: string }[];
    } catch (err) {
      console.error("[memory] mirror repair skipped:", err);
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

  private redactForgottenInMirror(threadId: string): void {
    const ids = this.store
      .rawDb()
      .query("SELECT m.id AS id FROM messages m WHERE m.thread_id = ? AND EXISTS (SELECT 1 FROM mutations x WHERE x.target_message_id = m.id AND x.kind = 'tombstone')")
      .all(threadId) as { id: string }[];
    if (ids.length > 0) this.store.redactMirrorMessage(threadId, new Set(ids.map((r) => r.id)));
  }

  appendTurn(
    threadId: string,
    messages: SessionMessage[],
    sessionId: string,
    ctx: WriteContext,
  ): string[] {
    if (this.store.readThreadMeta(threadId)?.status === "forgotten") return [];
    const ids = this.store.appendMessages(threadId, messages, sessionId);
    messages.forEach((m, i) => {
      const verdict = this.scanner.scan({ content: m.content, authored_by: ctx.authored_by });
      if (!verdict.ok) {
        this.store.recordQuarantine({ target_id: ids[i]!, rule: verdict.rule });
      }
    });
    return ids;
  }

  forget(messageId: string, ctx: WriteContext, reason?: string): void {
    const db = this.store.rawDb();
    const now = Date.now();
    const threadId = this.threadOf(messageId);
    if (ctx.authored_by === "machine" && this.isHumanAuthored(messageId)) {
      return;
    }
    const tx = db.transaction(() => {
      db.query(
        "INSERT INTO mutations (id, target_message_id, kind, actor, reason, replacement_content, authored_by, created_at) VALUES (?, ?, 'tombstone', ?, ?, NULL, ?, ?)",
      ).run(crypto.randomUUID(), messageId, ctx.actor, reason ?? null, ctx.authored_by, now);
      db.query("UPDATE messages SET content = ? WHERE id = ?").run(REDACTION_MARKER, messageId);
      this.store.deleteMessageDerived(messageId);
    });
    tx();
    this.store.bumpThreadMarker(threadId);
    this.store.redactMirrorMessage(threadId, messageId);
    this.store.mirrorEvent(threadId, { event: "forget", target_message_id: messageId, actor: ctx.actor, created_at: now });
  }

  forgetMessage(messageId: string, ctx: WriteContext): ForgetMessagesResult {
    if (ctx.authored_by === "machine") return { ok: false, reason: "refused_machine" };
    const db = this.store.rawDb();
    const row = db.query("SELECT thread_id FROM messages WHERE id = ?").get(messageId) as { thread_id: string } | null;
    if (row === null) return { ok: false, reason: "not_found" };
    return { ok: true, erased: this.eraseMessages([messageId], ctx, () => this.scrubTurnEvents(row.thread_id, [messageId])) };
  }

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
    deleteTurnRecords(db, msgs, messageIds);
    const eventsOf = turnEvents(msgs, events);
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
        if (!row) continue;
        threads.add(row.thread_id);
        if (row.gone) continue;
        insTomb.run(crypto.randomUUID(), id, ctx.actor, MESSAGE_FORGET_REASON, ctx.authored_by, now);
        scrub.run(REDACTION_MARKER, id);
        scrubCorrections.run(REDACTION_MARKER, REDACTION_MARKER, id);
        this.store.deleteMessageDerived(id);
        erasedNow.set(row.thread_id, [...(erasedNow.get(row.thread_id) ?? []), id]);
      }
      scrubEvents();
    });
    tx();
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

  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- ctx and reason are positional (Hatch calls with all 4 args); argsIgnorePattern not configured
  forgetFact(factText: string, provenance: string, ctx: WriteContext, reason?: string): void {
    const norm = normalizeFactText(factText);
    this.store.deleteMachineFactsByForget(provenance, norm);
    memDebug("forget", {
      route: "forgetFact",
      target: { provenance, normalizedLen: norm.length },
      deletedIds: [],
      deletedCount: 0,
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- reason kept for API symmetry with forgetFact; argsIgnorePattern not configured
  forgetFactById(factId: string, ctx: WriteContext, reason?: string): void {
    const db = this.store.rawDb();
    const row = db.query("SELECT authored_by FROM distilled_facts WHERE id = ?").get(factId) as { authored_by: string } | null;
    if (!row) {
      memDebug("forget", {
        route: "forgetFactById",
        target: { factId },
        deletedIds: [],
        deletedCount: 0,
      });
      return;
    }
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
    memDebug("forget", {
      route: "forgetFactById",
      target: { factId },
      deletedIds: [factId],
      deletedCount: 1,
    });
  }

  editFact(factId: string, newText: string, ctx: WriteContext, reason?: string): boolean {
    const db = this.store.rawDb();
    const row = db.query("SELECT authored_by FROM distilled_facts WHERE id = ?").get(factId) as { authored_by: string } | null;
    if (!row) return false;
    if (ctx.authored_by === "machine") return false;
    const applied = this.store.editFactById(factId, newText, { actor: ctx.actor, reason });
    if (applied) this.store.clearForgottenByNormalizedText(normalizeFactText(newText), normalizeFactText(newText));
    return applied;
  }

  edit(messageId: string, replacement: string, ctx: WriteContext, reason?: string): void {
    const db = this.store.rawDb();
    const now = Date.now();
    const threadId = this.threadOf(messageId);
    if (this.store.readThreadMeta(threadId)?.status === "forgotten") return;
    if (ctx.authored_by === "machine" && this.isHumanAuthored(messageId)) {
      return;
    }
    db.query(
      "INSERT INTO mutations (id, target_message_id, kind, actor, reason, replacement_content, authored_by, created_at) VALUES (?, ?, 'correction', ?, ?, ?, ?, ?)",
    ).run(crypto.randomUUID(), messageId, ctx.actor, reason ?? null, replacement, ctx.authored_by, now);
    this.store.bumpThreadMarker(threadId);
    this.store.mirrorEvent(threadId, { event: "edit", target_message_id: messageId, replacement, actor: ctx.actor, created_at: now });
  }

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

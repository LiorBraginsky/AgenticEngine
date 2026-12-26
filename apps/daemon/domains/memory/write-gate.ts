import type { MemoryStore } from "./store.js";
import type { SessionMessage } from "./memory-provider.js";
import { REDACTION_MARKER } from "./schema.js";
import type { MemoryScanner } from "./scanner/memory-scanner.js";
import { normalizeFactText } from "./normalize-fact-text.js";
import { memDebug } from "./debug-log.js";

export { REDACTION_MARKER };

export interface WriteContext {
  actor: string;
  authored_by: "human" | "machine";
}

export class WriteGate {
  constructor(
    private readonly store: MemoryStore,
    private readonly scanner: MemoryScanner,
    private readonly onForgotten?: (factId: string, fact: string) => void,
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

  appendQuarantined(threadId: string, message: SessionMessage, sessionId: string, rule: string): void {
    this.store.rawDb().transaction(() => {
      for (const id of this.store.appendMessages(threadId, [message], sessionId)) this.store.recordQuarantine({ target_id: id, rule });
    })();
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
    const row = db.query("SELECT authored_by, fact FROM distilled_facts WHERE id = ?").get(factId) as { authored_by: string; fact: string } | null;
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
    this.store.forgetFactById(factId);
    this.onForgotten?.(factId, row.fact);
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

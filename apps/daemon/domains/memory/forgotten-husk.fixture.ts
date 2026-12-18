/**
 * A forgotten thread as an earlier version left it on disk, when a whole conversation could still
 * be forgotten: every message tombstoned and scrubbed (FTS rows and vectors gone), corrections and
 * audit text scrubbed, the mirror redacted, title cleared, status 'forgotten'. Facts untouched.
 * The daemon can no longer write this state; it must keep honouring it (tests only).
 */
import { REDACTION_MARKER } from "./schema.js";
import type { MemoryStore } from "./store.js";

export function seedForgottenHusk(store: MemoryStore, threadId: string): void {
  const db = store.rawDb();
  const ids = (db.query("SELECT id FROM messages WHERE thread_id = ?").all(threadId) as { id: string }[]).map((r) => r.id);
  const now = Date.now();
  db.transaction(() => {
    for (const id of ids) {
      db.query(
        "INSERT INTO mutations (id, target_message_id, kind, actor, reason, replacement_content, authored_by, created_at) VALUES (?, ?, 'tombstone', 'user', 'thread_forget', NULL, 'human', ?)",
      ).run(crypto.randomUUID(), id, now);
      db.query("UPDATE messages SET content = ? WHERE id = ?").run(REDACTION_MARKER, id);
      db.query("UPDATE mutations SET replacement_content = ?, reason = ? WHERE kind = 'correction' AND target_message_id = ?").run(REDACTION_MARKER, REDACTION_MARKER, id);
      store.deleteMessageDerived(id);
    }
    db.query("UPDATE threads SET status = 'forgotten', title = NULL WHERE thread_id = ?").run(threadId);
    db.query("UPDATE memory_action_events SET fact_text = ? WHERE thread_id = ?").run(REDACTION_MARKER, threadId);
  })();
  if (ids.length > 0) store.redactMirrorMessage(threadId, new Set(ids));
}

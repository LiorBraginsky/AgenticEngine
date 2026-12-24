import { REDACTION_MARKER } from "./schema.js";
import type { MemoryStore } from "./store.js";
import { eraseRows } from "../../../../test-setup/erased-message.js";

export function seedForgottenHusk(store: MemoryStore, threadId: string): void {
  const db = store.rawDb();
  const ids = (db.query("SELECT id FROM messages WHERE thread_id = ?").all(threadId) as { id: string }[]).map((r) => r.id);
  const now = Date.now();
  db.transaction(() => {
    for (const id of ids) eraseRows(store, id, "thread_forget", now);
    db.query("UPDATE threads SET status = 'forgotten', title = NULL WHERE thread_id = ?").run(threadId);
    db.query("UPDATE memory_action_events SET fact_text = ? WHERE thread_id = ?").run(REDACTION_MARKER, threadId);
  })();
  if (ids.length > 0) store.redactMirrorMessage(threadId, new Set(ids));
}

import type { MemoryStore } from "../apps/daemon/domains/memory/index.js";

const MARKER = "[forgotten]";

export function eraseRows(store: MemoryStore, id: string, reason: string, now: number): void {
  const db = store.rawDb();
  db.query(
    "INSERT INTO mutations (id, target_message_id, kind, actor, reason, replacement_content, authored_by, created_at) VALUES (?, ?, 'tombstone', 'user', ?, NULL, 'human', ?)",
  ).run(crypto.randomUUID(), id, reason, now);
  db.query("UPDATE messages SET content = ? WHERE id = ?").run(MARKER, id);
  db.query("UPDATE mutations SET replacement_content = ?, reason = ? WHERE kind = 'correction' AND target_message_id = ?").run(MARKER, MARKER, id);
  store.deleteMessageDerived(id);
}

export function seedErasedMessage(store: MemoryStore, id: string): void {
  const db = store.rawDb();
  const now = Date.now();
  const { thread_id } = db.query("SELECT thread_id FROM messages WHERE id = ?").get(id) as { thread_id: string };
  db.transaction(() => {
    eraseRows(store, id, "message_forget", now);
    db.query("DELETE FROM action_records WHERE message_id = ?").run(id);
  })();
  store.bumpThreadMarker(thread_id);
  store.mirrorEvent(thread_id, { event: "forget", target_message_id: id, actor: "user", created_at: now });
  store.redactMirrorMessage(thread_id, id);
}

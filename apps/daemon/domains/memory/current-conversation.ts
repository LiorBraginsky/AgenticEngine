import type { MemoryStore } from "./store.js";

/**
 * The user's one ongoing conversation: the most recently active thread that is not forgotten.
 * A dismissed thread (its socket closed) still counts. Ties on last_active_at fall back to the
 * newer created_at, then the larger thread_id, so the pick never depends on row order.
 * Null when there is no such thread yet.
 */
export function currentConversationId(store: MemoryStore): string | null {
  const row = store
    .rawDb()
    .query(
      `SELECT thread_id FROM threads WHERE status != 'forgotten'
       ORDER BY last_active_at DESC, created_at DESC, thread_id DESC LIMIT 1`,
    )
    .get() as { thread_id: string } | null;
  return row?.thread_id ?? null;
}

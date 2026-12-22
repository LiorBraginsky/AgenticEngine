import type { MemoryStore } from "./store.js";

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

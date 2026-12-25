import { currentConversationId } from "./current-conversation.js";
import type { SessionMessage } from "./memory-provider.js";
import type { MemoryStore } from "./store.js";
import type { WriteGate } from "./write-gate.js";

const RULE = "task_news";

export class EngineSays {
  constructor(
    private readonly store: MemoryStore,
    private readonly gate: WriteGate,
  ) {}

  recent(max: number): SessionMessage[] {
    const thread = currentConversationId(this.store);
    return thread === null ? [] : this.store.readThreadTail(thread, max);
  }

  say(text: string): void {
    const thread = currentConversationId(this.store) ?? this.store.createThread();
    this.gate.appendQuarantined(thread, { role: "assistant", content: text }, crypto.randomUUID(), RULE);
  }

  lastSaidAt(): number {
    const sql = "SELECT max(m.created_at) AS at FROM quarantine_markers q JOIN messages m ON m.id = q.target_id WHERE q.rule = ?";
    return (this.store.rawDb().query(sql).get(RULE) as { at: number | null }).at ?? 0;
  }
}

export function saidFromOutsideText(store: MemoryStore, messageIds: readonly string[]): Set<string> {
  const rows = store
    .rawDb()
    .query("SELECT target_id AS id FROM quarantine_markers WHERE rule = ? AND target_id IN (SELECT value FROM json_each(?))")
    .all(RULE, JSON.stringify(messageIds)) as { id: string }[];
  return new Set(rows.map((r) => r.id));
}

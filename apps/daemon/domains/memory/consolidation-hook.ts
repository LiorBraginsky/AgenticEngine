import type { MemoryStore } from "./store.js";

export type ConsolidationHandler = (threadIds: string[], triggerThreadId: string) => void | Promise<void>;

export class ConsolidationHook {
  private handler: ConsolidationHandler = () => {};

  constructor(private readonly store: MemoryStore) {}

  register(handler: ConsolidationHandler): void {
    this.handler = handler;
  }

  async dismiss(threadIds: string[], triggerThreadId?: string): Promise<void> {
    if (threadIds.length === 0) return;
    for (const id of threadIds) {
      this.store.rawDb().query("UPDATE threads SET status = 'dismissed' WHERE thread_id = ? AND status != 'forgotten'").run(id);
    }
    await this.handler(threadIds, triggerThreadId ?? threadIds[0]!);
  }

  async consolidate(threadIds: string[]): Promise<void> {
    if (threadIds.length === 0) return;
    await this.handler(threadIds, threadIds[0]!);
  }
}

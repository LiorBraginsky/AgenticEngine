import type { FactsBlocks } from "./facts-block.js";
import type { MemoryProvider } from "./memory-provider.js";
import type { MemoryStore } from "./store.js";

export class SwappableMemoryProvider implements MemoryProvider {
  constructor(private current: MemoryProvider) {}

  get id(): string {
    return this.current.id;
  }

  swap(next: MemoryProvider): void {
    this.current = next;
  }

  distill(store: MemoryStore, threadId: string): ReturnType<MemoryProvider["distill"]> {
    return this.current.distill(store, threadId);
  }

  retrieve(store: MemoryStore, forThreadId: string, said?: string, blocks?: FactsBlocks): ReturnType<MemoryProvider["retrieve"]> {
    return this.current.retrieve(store, forThreadId, said, blocks);
  }
}

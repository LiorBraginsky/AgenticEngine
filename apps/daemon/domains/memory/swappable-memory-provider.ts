/**
 * A MemoryProvider whose implementation can be replaced while the daemon runs, so a change of
 * the memory role in Settings applies without a restart. The distiller registration and the
 * thread lifecycle hold this object; each call goes to the provider current at call time
 * (a distill already running finishes on the one it started with).
 */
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

  retrieve(store: MemoryStore, forThreadId: string): ReturnType<MemoryProvider["retrieve"]> {
    return this.current.retrieve(store, forThreadId);
  }
}

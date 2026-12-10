import { test, expect } from "bun:test";
import { SwappableMemoryProvider } from "./swappable-memory-provider.js";
import type { MemoryProvider } from "./memory-provider.js";
import type { MemoryStore } from "./store.js";

function fake(id: string): MemoryProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    id,
    calls,
    distill: (_s, threadId) => {
      calls.push(`distill:${threadId}`);
      return Promise.resolve({ threadId, ops: [], candidateIds: [], distilledThroughMarker: 0, distilledThroughTurn: 0 });
    },
    retrieve: (_s, threadId) => {
      calls.push(`retrieve:${threadId}`);
      return Promise.resolve({ messages: [], injectedFactIds: [] });
    },
  };
}

test("calls go to the provider current at call time", async () => {
  const store = {} as MemoryStore;
  const a = fake("dumb-tail");
  const b = fake("smart");
  const p = new SwappableMemoryProvider(a);
  expect(p.id).toBe("dumb-tail");
  await p.distill(store, "t1");
  p.swap(b);
  expect(p.id).toBe("smart");
  await p.distill(store, "t2");
  await p.retrieve(store, "t3");
  expect(a.calls).toEqual(["distill:t1"]);
  expect(b.calls).toEqual(["distill:t2", "retrieve:t3"]);
});

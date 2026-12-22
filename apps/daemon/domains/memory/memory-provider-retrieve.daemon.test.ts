import { test, expect } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { MemoryStore } from "./store.js";
import { DumbTailProvider } from "./providers/dumb-tail-provider.js";
import { SmartDistillerProvider } from "./providers/smart-distiller-provider.js";
import { REMEMBERED_LABEL } from "./memory-provider.js";
import { fakeAnthropicOpts, type FakeAnthropicClient } from "../../../../test-setup/model-fakes/fake-anthropic-fetch.js";

function freshStore() {
  const dir = mkdtempSync(join(tmpdir(), "2c02-retrieve-"));
  return new MemoryStore({ dataDir: dir });
}

function echoClient(raw: string): FakeAnthropicClient {
  return {
    messages: {
      create: async () => ({
        stop_reason: "end_turn",
        content: [{ type: "text", text: raw }],
      }),
    },
  } as unknown as FakeAnthropicClient;
}

function seedTwoCrossThreadFacts(store: MemoryStore, threadId: string): { id1: string; id2: string } {
  const id1 = store.insertFact({
    fact: "deploy is yeet.sh",
    canonical: "deploy is yeet.sh",
    topics: [],
    provenance: `thread:${threadId}`,
    scope: "cross-thread",
    expiry: null,
    confidence: 1,
    authored_by: "machine",
  }, "seed");
  const id2 = store.insertFact({
    fact: "favourite colour is blue",
    canonical: "favourite colour is blue",
    topics: [],
    provenance: `thread:${threadId}`,
    scope: "cross-thread",
    expiry: null,
    confidence: 1,
    authored_by: "machine",
  }, "seed");
  return { id1, id2 };
}

test("DumbTailProvider.retrieve returns {messages, injectedFactIds} — ids match the live list, in the SAME order as messages", async () => {
  const store = freshStore();
  const t = store.createThread();
  const { id1, id2 } = seedTwoCrossThreadFacts(store, t);

  const slice = await new DumbTailProvider().retrieve(store, t);

  const liveIds = store.readInjectableFacts(20).map((f) => f.id);
  expect(new Set(liveIds)).toEqual(new Set([id1, id2]));

  expect(slice.injectedFactIds).toEqual(liveIds);
  expect(slice.messages.length).toBe(slice.injectedFactIds.length);
  for (const m of slice.messages) {
    expect(m.content.startsWith(REMEMBERED_LABEL)).toBe(true);
  }
  expect(slice.messages.map((m) => m.content)).toEqual(slice.injectedFactIds.map((id) => `${REMEMBERED_LABEL}${store.readFactById(id)!.fact}`));

  store.close();
});

test("SmartDistillerProvider.retrieve returns {messages, injectedFactIds} — ids match the live list, in the SAME order as messages", async () => {
  const store = freshStore();
  const t = store.createThread();
  const { id1, id2 } = seedTwoCrossThreadFacts(store, t);

  const provider = new SmartDistillerProvider(fakeAnthropicOpts(echoClient("[]")));
  const slice = await provider.retrieve(store, t);

  const liveIds = store.readInjectableFacts(20).map((f) => f.id);
  expect(new Set(liveIds)).toEqual(new Set([id1, id2]));

  expect(slice.injectedFactIds).toEqual(liveIds);
  expect(slice.messages.length).toBe(slice.injectedFactIds.length);
  for (const m of slice.messages) {
    expect(m.content.startsWith(REMEMBERED_LABEL)).toBe(true);
  }
  expect(slice.messages.map((m) => m.content)).toEqual(slice.injectedFactIds.map((id) => `${REMEMBERED_LABEL}${store.readFactById(id)!.fact}`));

  store.close();
});

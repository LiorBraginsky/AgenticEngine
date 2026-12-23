import { test, expect } from "bun:test";
import { estimateUsd, withCostRecording, type CostRecord } from "./cost.js";
import type { ModelClient, ModelEvent } from "./types.js";

function fakeClient(events: ModelEvent[]): ModelClient {
  return {
    ref: { provider: "anthropic", model: "claude-haiku-5-5" },
    capabilities: { tools: true, streaming: true, promptCaching: true },
    async *stream() {
      for (const e of events) yield e;
    },
  };
}

test("estimateUsd prices input, output and cache tokens from the table", () => {
  const usd = estimateUsd(
    { provider: "anthropic", model: "claude-haiku-5-5" },
    { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000 },
  );
  expect(usd).toBeCloseTo(0.1 + 0.5 + 0.01 + 0.125, 6);
});

test("an unknown model costs null (tokens are still recorded)", () => {
  expect(estimateUsd({ provider: "acme", model: "x" }, { inputTokens: 5, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBeNull();
});

test("withCostRecording emits exactly one record per call, passes events through, and carries no content", async () => {
  const records: CostRecord[] = [];
  let t = 1000;
  const events: ModelEvent[] = [
    { type: "text", delta: "secret user text" },
    { type: "done", stopReason: "end", usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 } },
  ];
  const c = withCostRecording(fakeClient(events), "memory", (r) => records.push(r), () => (t += 7));
  const seen: ModelEvent[] = [];
  for await (const e of c.stream({ system: "sys prompt", messages: [], maxTokens: 10 })) seen.push(e);
  expect(seen).toEqual(events);
  expect(records).toHaveLength(1);
  const r = records[0]!;
  expect(r).toMatchObject({ role: "memory", provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 10, outputTokens: 20, ok: true, latencyMs: 7 });
  expect(r.estUsd).toBeCloseTo((10 * 0.1 + 20 * 0.5) / 1_000_000, 9);
  expect(JSON.stringify(r)).not.toContain("secret");
  expect(JSON.stringify(r)).not.toContain("sys prompt");
});

test("a failed call still emits one record, with ok:false", async () => {
  const records: CostRecord[] = [];
  const c = withCostRecording(fakeClient([{ type: "error", kind: "auth", detail: "x" }]), "brain", (r) => records.push(r));
  for await (const _ of c.stream({ system: "", messages: [], maxTokens: 1 })) void _;
  expect(records).toHaveLength(1);
  expect(records[0]!.ok).toBe(false);
});

test("a call that ends without a usage report is recorded as unknown, never as zero tokens or $0", async () => {
  const records: CostRecord[] = [];
  const calls: ModelEvent[][] = [[{ type: "error", kind: "unavailable", detail: "x" }], [{ type: "text", delta: "cut" }]];
  for (const events of calls) {
    for await (const _ of withCostRecording(fakeClient(events), "brain", (r) => records.push(r)).stream({ system: "", messages: [], maxTokens: 1 })) void _;
  }
  expect(records).toHaveLength(2);
  for (const r of records) expect(r).toMatchObject({ inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, estUsd: null });
});

test("one unknown count makes the whole price unknown; a local model stays free", () => {
  const partly = { inputTokens: 10, outputTokens: null, cacheReadTokens: 0, cacheWriteTokens: 0 };
  expect(estimateUsd({ provider: "anthropic", model: "claude-haiku-5-5" }, partly)).toBeNull();
  expect(estimateUsd({ provider: "openai-compat", model: "qwen3:8b", local: true }, partly)).toBe(0);
});

test("ChatGPT plan usage: no per-token estimate, billed to the plan", () => {
  expect(estimateUsd({ provider: "chatgpt", model: "gpt-6.2-sol" }, { inputTokens: 1000, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBeNull();
});

test("a ChatGPT plan call is recorded with billing \"plan\" and estUsd null; others carry no billing field", async () => {
  const records: CostRecord[] = [];
  const done: ModelEvent = { type: "done", stopReason: "end", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } };
  const plan: ModelClient = { ...fakeClient([done]), ref: { provider: "chatgpt", model: "gpt-6.2-sol" } };
  for await (const _ of withCostRecording(plan, "brain", (r) => records.push(r)).stream({ system: "", messages: [], maxTokens: 1 })) void _;
  for await (const _ of withCostRecording(fakeClient([done]), "brain", (r) => records.push(r)).stream({ system: "", messages: [], maxTokens: 1 })) void _;
  expect(records[0]).toMatchObject({ provider: "chatgpt", estUsd: null, billing: "plan" });
  expect(records[1]!.billing).toBeUndefined();
});

const MILLION_OF_EACH = { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000 };

async function recordedUsd(model: string, startedAt: string): Promise<number | null> {
  const records: CostRecord[] = [];
  const client: ModelClient = {
    ...fakeClient([{ type: "done", stopReason: "end", usage: MILLION_OF_EACH }]),
    ref: { provider: "google", model },
  };
  const recorded = withCostRecording(client, "brain", (r) => records.push(r), () => Date.parse(startedAt));
  for await (const _ of recorded.stream({ system: "", messages: [], maxTokens: 1 })) void _;
  expect(records).toHaveLength(1);
  return records[0]!.estUsd;
}

test("Gemini 3.8 Flash keeps the old price through 2026-12-31 UTC and takes the new one from 2027-01-01", async () => {
  expect(await recordedUsd("gemini-3.8-flash", "2026-12-31T23:59:59.999Z")).toBeCloseTo(0.75 + 3.75 + 0.075, 6);
  expect(await recordedUsd("gemini-3.8-flash", "2027-01-01T00:00:00.000Z")).toBeCloseTo(1.5 + 7.5 + 0.15, 6);
});

test("Gemini 4 cache writes are free through 2027-01-11 UTC and cost 1.25 of the input price from 2027-01-12", async () => {
  const withoutWrites = 1.5 + 7.5 + 0.075;
  expect(await recordedUsd("gemini-4-hydrogen", "2027-01-11T23:59:59.999Z")).toBeCloseTo(withoutWrites, 6);
  expect(await recordedUsd("gemini-4-hydrogen", "2027-01-12T00:00:00.000Z")).toBeCloseTo(withoutWrites + 1.5 * 1.25, 6);
});

import { test, expect } from "bun:test";
import { stripTaggedBlocks } from "./strip-tagged-blocks.js";
import type { ModelEvent } from "../types.js";

async function run(deltas: string[], tail: ModelEvent[] = []): Promise<{ text: string; events: ModelEvent[] }> {
  async function* src(): AsyncIterable<ModelEvent> {
    for (const d of deltas) yield { type: "text", delta: d };
    yield* tail;
  }
  const events: ModelEvent[] = [];
  for await (const ev of stripTaggedBlocks(src())) events.push(ev);
  const text = events.map((e) => (e.type === "text" ? e.delta : "")).join("");
  return { text, events };
}

const DONE: ModelEvent = { type: "done", stopReason: "end", usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } };

test("a think block split across deltas is removed, with the whitespace after it", async () => {
  expect((await run(["<thi", "nk>reason", "ing</th", "ink>\n\nHi", " there"])).text).toBe("Hi there");
});

test("a tool_call block mid-text is removed", async () => {
  expect((await run(["Sure. <tool_call>{\"name\":\"memory_search\"}</tool_call>Done."])).text).toBe("Sure. Done.");
});

test("an answer that lost a tool call is not a finished one", async () => {
  const other: ModelEvent = { ...DONE, stopReason: "other" };
  expect((await run(["Let me look.\n<tool_call>{\"name\":\"memory_search\"}</tool_call>"], [DONE])).events.at(-1)).toStrictEqual(other);
  expect((await run(["Let me look.\n<tool_ca", "ll>{\"name\""], [DONE])).events.at(-1)).toStrictEqual(other);
});

test("the stop reason stays when a real tool call came too, or only thinking was removed", async () => {
  const call: ModelEvent = { type: "tool_call", call: { id: "c1", name: "memory_search", input: {} } };
  const used: ModelEvent = { ...DONE, stopReason: "tool_use" };
  expect((await run(["<tool_call>{}</tool_call>"], [call, used])).events.at(-1)).toStrictEqual(used);
  expect((await run(["<think>I could <tool_call>x</tool_call></think>Hi"], [DONE])).events.at(-1)).toStrictEqual(DONE);
});

test("a plain '<' and other tags stay", async () => {
  expect((await run(["a < b and <b>bold</b>"])).text).toBe("a < b and <b>bold</b>");
});

test("a partial tag at the end of the stream is emitted as text", async () => {
  expect((await run(["x <thi"], [DONE])).text).toBe("x <thi");
});

test("an unclosed think block is dropped; later events still pass in order", async () => {
  const { text, events } = await run(["ok <think>never closed"], [DONE]);
  expect(text).toBe("ok ");
  expect(events.at(-1)).toEqual(DONE);
});

test("text without tags passes through unchanged", async () => {
  expect((await run(["Hello", ", ", "world"])).text).toBe("Hello, world");
});

test("a plain '<' does not split the text into extra events", async () => {
  const { events } = await run(["a < b"], [DONE]);
  expect(events.filter((e) => e.type === "text")).toEqual([{ type: "text", delta: "a < b" }]);
});

test("text after a tool call that interrupted an unclosed block is kept", async () => {
  async function* src(): AsyncIterable<ModelEvent> {
    yield { type: "text", delta: "<think>plan" };
    yield { type: "tool_call", call: { id: "c1", name: "memory_search", input: {} } };
    yield { type: "text", delta: "Done, saved." };
    yield DONE;
  }
  const events: ModelEvent[] = [];
  for await (const ev of stripTaggedBlocks(src())) events.push(ev);
  expect(events.map((e) => (e.type === "text" ? e.delta : "")).join("")).toBe("Done, saved.");
});

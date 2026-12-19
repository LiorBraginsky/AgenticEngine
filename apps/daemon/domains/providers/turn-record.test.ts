/** The app's own words for a tool call: a generic verb from the declared name and hint only. */
import { expect, test } from "bun:test";
import { toolSummary, TurnRecord } from "./turn-record.js";

test("a tool's declared name picks the verb; an unknown name falls back on its read-only hint", () => {
  expect(toolSummary("search_issues", true)).toBe("Searched");
  expect(toolSummary("getFileContents", true)).toBe("Read something");
  expect(toolSummary("create-issue", false)).toBe("Made a change");
  expect(toolSummary("zork", true)).toBe("Read something");
  expect(toolSummary("zork", false)).toBe("Used a tool");
});

test("labels: memory calls by tool, a refused duplicate unshown, connectors by their display name, anything else Engine's", () => {
  const r = new TurnRecord(new Map(), {
    describe: (n) => (n === "c__search" ? { connectorName: "Notes", toolName: "search", readOnly: true } : undefined),
  });
  r.noteMemory("m1", "memory_remember", { fact: "x" }, { ok: true, action: "remember", factId: "f1", message: "" });
  r.noteMemory("m2", "memory_remember", { fact: "x" }, { ok: false, code: "duplicate", message: "" });
  r.noteMemory("m3", "memory_search", { query: "q" }, { ok: true, action: "search", results: [] });
  r.noteResults([
    { callId: "m1", name: "memory_remember", content: '{"ok":true}' },
    { callId: "m2", name: "memory_remember", content: '{"ok":false}' },
    { callId: "m3", name: "memory_search", content: '{"ok":true}' },
    { callId: "c1", name: "c__search", content: "text" },
    { callId: "e1", name: "start_agent", content: '{"ok":true,"status":"needs_approval"}' },
  ]);
  expect(r.fields().actions).toEqual([
    { tool: "memory_remember", outcome: "done", label: { kind: "remembered", place: "Memory", summary: "Remembered a fact", factId: "f1" } },
    { tool: "memory_remember", outcome: "failed" },
    { tool: "memory_search", outcome: "done", label: { kind: "tool", place: "Memory", summary: "Searched memory" } },
    { tool: "c__search", outcome: "done", label: { kind: "connector", place: "Notes", summary: "Searched" } },
    { tool: "start_agent", outcome: "needs_approval", label: { kind: "tool", place: "Engine", summary: "Used a tool" } },
  ]);
});

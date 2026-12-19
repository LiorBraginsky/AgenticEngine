/** The app's own words for a tool call: a generic verb from the declared name and hint only. */
import { expect, test } from "bun:test";
import { toolSummary, TurnRecord } from "./turn-record.js";

test("a tool is a read only when its read-only hint is true and no write word is in its name", () => {
  expect(toolSummary("search_issues", true)).toBe("Searched");
  expect(toolSummary("getFileContents", true)).toBe("Looked something up");
  expect(toolSummary("create-issue", false)).toBe("Made a change");
  expect(toolSummary("zork", true)).toBe("Looked something up");
  expect(toolSummary("zork", false)).toBe("Used a tool");
  // A write word anywhere wins over a read word before it and over the hint.
  expect(toolSummary("getSecretsAndSendTo", true)).toBe("Made a change");
  expect(toolSummary("search_and_delete", true)).toBe("Made a change");
  expect(toolSummary("search_and_delete", false)).toBe("Made a change");
});

test("the verb table, name by name", () => {
  const table: [string, boolean, string][] = [
    ["search_issues", false, "Used a tool"],
    ["find_files", true, "Searched"],
    ["queryDatabase", true, "Searched"],
    ["get_page", true, "Looked something up"],
    ["list_settings", true, "Looked something up"],
    ["get_address", true, "Looked something up"],
    ["postgres_query", true, "Searched"],
    ["fetch_then_post", true, "Made a change"],
    ["UpdateRecord", true, "Made a change"],
    ["updating-items", true, "Made a change"],
    ["sets_value", true, "Made a change"],
    ["addedItems", true, "Made a change"],
    ["write", true, "Made a change"],
    ["remove_label", false, "Made a change"],
    ["move_card", true, "Made a change"],
    ["pay_invoice", true, "Made a change"],
    ["sendmail", true, "Made a change"],
    ["posts_list", true, "Made a change"],
    ["read_and_send_mail", true, "Made a change"],
    ["delete", false, "Made a change"],
    ["", true, "Looked something up"],
    ["", false, "Used a tool"],
  ];
  expect(table.map(([n, ro]) => [n, ro, toolSummary(n, ro)])).toEqual(table);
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

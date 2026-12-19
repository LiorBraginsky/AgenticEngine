/** The app's own words for a tool call: a connector's summary from its server's read-only hint only. */
import { expect, test } from "bun:test";
import { TurnRecord } from "./turn-record.js";

/** A connector call's label, the server declaring this name and hint. */
function connectorLabel(toolName: string, readOnly: boolean) {
  const r = new TurnRecord(new Map(), { describe: () => ({ connectorName: "Notes", toolName, readOnly }) });
  r.noteResults([{ callId: "c1", name: `c__${toolName}`, content: "text" }]);
  return r.fields().actions?.[0]?.label;
}

test("a connector tool's name never changes its summary: only the server's read-only hint does", () => {
  const names = [
    "drop_table", "book_flight", "addcomment", "list_posts", "search_issues", "get_page", "delete", "sendmail",
    "\u0440\u0435\u0430\u0434_file", // Cyrillic look-alike of "read"
    "\u0455earch", "getSecretsAndSendTo", "search_and_delete", "UpdateRecord", "", "zork",
  ];
  for (const name of names) {
    expect(connectorLabel(name, true)).toEqual({ kind: "connector", place: "Notes", summary: "Used a read-only tool" });
    expect(connectorLabel(name, false)).toEqual({ kind: "connector", place: "Notes", summary: "Used a tool" });
  }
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
    { tool: "c__search", outcome: "done", label: { kind: "connector", place: "Notes", summary: "Used a read-only tool" } },
    { tool: "start_agent", outcome: "needs_approval", label: { kind: "tool", place: "Engine", summary: "Used a tool" } },
  ]);
});

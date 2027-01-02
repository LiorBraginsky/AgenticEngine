import { expect, test } from "bun:test";
import { TurnRecord } from "./turn-record.js";

function connectorLabel(toolName: string, readOnly: boolean) {
  const r = new TurnRecord(new Map(), { describe: () => ({ connectorName: "Notes", toolName, readOnly }) });
  r.noteResults([{ callId: "c1", name: `c__${toolName}`, content: "text" }]);
  return r.fields().actions?.[0]?.label;
}

test("a connector tool's name never changes its summary: only the server's read-only hint does", () => {
  const names = [
    "drop_table", "book_flight", "addcomment", "list_posts", "search_issues", "get_page", "delete", "sendmail",
    "\u0440\u0435\u0430\u0434_file",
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

test("a tool that runs several steps is recorded step by step, without the steps that did not run", () => {
  const r = new TurnRecord(new Map(), { describe: (n) => ({ connectorName: "Mac", toolName: n.slice(3), readOnly: false, runsSteps: n === "m__do_steps" }) });
  const steps = [["m__type_text", "done"], ["m__press", "unknown"], ["m__press_final", "not_run"]].map(([tool, outcome]) => ({ tool, outcome }));
  r.noteResults([
    { callId: "1", name: "m__do_steps", content: JSON.stringify({ ok: false, steps }) },
    { callId: "2", name: "m__do_steps", content: JSON.stringify({ ok: false, error: "Nothing was done." }) },
    { callId: "3", name: "m__other", content: JSON.stringify({ ok: true, steps }) },
  ]);
  expect(r.fields().actions?.map((a) => [a.tool, a.outcome])).toEqual([["m__type_text", "done"], ["m__press", "failed"], ["m__do_steps", "failed"], ["m__other", "done"]]);
});

test("a built-in connector's action has its own words, also step by step and after a card; turning something on is named", () => {
  const words: Record<string, string> = { type_text: "Typed text", press: "Pressed a button" };
  const r = new TurnRecord(new Map(), {
    describe: (n) => (n.startsWith("m__") ? { connectorName: "Mac", toolName: n.slice(3), readOnly: false, runsSteps: n === "m__do_steps", ...(words[n.slice(3)] === undefined ? {} : { did: words[n.slice(3)]! }) } : undefined),
    didOf: (connectorId, tool) => (connectorId === "m" ? words[tool] : undefined),
  });
  r.noteApproved({ kind: "turn_on", connectorId: "engine", connectorName: "Control this Mac", toolName: "mac-control" }, true);
  r.noteApproved({ kind: "final", connectorId: "m", connectorName: "Mac", toolName: "press" }, true);
  r.noteApproved({ kind: undefined, connectorId: "mail", connectorName: "Mail", toolName: "press" }, true);
  r.noteResults([
    { callId: "1", name: "m__do_steps", content: JSON.stringify({ ok: true, steps: [{ tool: "m__type_text", outcome: "done" }, { tool: "m__press", outcome: "done" }] }) },
    { callId: "2", name: "turn_on_connector", content: '{"ok":false,"status":"needs_approval"}' },
    { callId: "3", name: "stop_control", content: '{"ok":true}' },
  ]);
  expect(r.fields().actions?.map(({ label }) => [label?.kind, label?.place, label?.summary])).toEqual([
    ["tool", "Engine", "Turned on Control this Mac"],
    ["connector", "Mac", "Pressed a button"],
    ["connector", "Mail", "Used a tool"],
    ["connector", "Mac", "Typed text"],
    ["connector", "Mac", "Pressed a button"],
    ["tool", "Engine", "Asked to turn something on"],
    ["tool", "Engine", "Ended a permission"],
  ]);
});

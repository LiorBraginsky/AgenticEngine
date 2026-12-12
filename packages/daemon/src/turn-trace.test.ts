import { afterEach, expect, test } from "bun:test";
import { closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe as describeEntry, TurnTrace } from "./turn-trace.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "turn-trace-"));
  dirs.push(d);
  return d;
};

test("each entry: a [turn] line, one owner-only JSON line in turns.log, newest first in recent()", () => {
  const d = tmp();
  const lines: string[] = [];
  const t = new TurnTrace({ dataDir: d, log: (l) => lines.push(l), now: () => new Date("2026-12-10T22:00:00Z") });
  t.record({ kind: "heard", stt: "parakeet-tdt-0.6b-v3-uk", lang: "uk" });
  t.record({ kind: "answered", agent: "mock", model: null, ok: true, ms: 1 });
  expect(lines[1]).toContain("OFFLINE TEST AGENT");
  const file = join(d, "logs", "turns.log");
  // One open file: its mode and its text come from the same file (no check-then-read race).
  const fd = openSync(file, "r");
  try {
    expect(fstatSync(fd).mode & 0o777).toBe(0o600);
    expect(readFileSync(fd, "utf8").trim().split("\n")).toHaveLength(2);
  } finally {
    closeSync(fd);
  }
  expect(t.recent()[0]?.kind).toBe("answered");
});

test("turns.log past its cap moves to turns.log.1, at start and while running", () => {
  const d = tmp();
  mkdirSync(join(d, "logs"), { recursive: true });
  writeFileSync(join(d, "logs", "turns.log"), "x".repeat(2000));
  const t = new TurnTrace({ dataDir: d, log: () => undefined, maxLogBytes: 1000 });
  expect(existsSync(join(d, "logs", "turns.log.1"))).toBe(true);
  for (let i = 0; i < 100; i++) t.record({ kind: "routed", to: "claude-code" });
  // 99 lines written (> 1000 bytes) before the 100th entry's size check rotated them.
  expect(readFileSync(join(d, "logs", "turns.log.1"), "utf8").trim().split("\n")).toHaveLength(99);
  expect(readFileSync(join(d, "logs", "turns.log"), "utf8").trim().split("\n")).toHaveLength(1);
});

test("a stand-in voice and a failed answer read as such", () => {
  expect(describeEntry({ kind: "spoke", tts: "zonos3-mini", lang: "en", fallback: "macos-say" })).toBe("spoken by macos-say INSTEAD OF zonos3-mini (lang en)");
  expect(describeEntry({ kind: "answered", agent: "llm", model: "anthropic:x", ok: false, ms: 5, error: "provider_failure" })).toContain("FAILED provider_failure");
});

test("free-text fields (a vendor's error, a voice warning) are redacted in the line, the file and recent()", () => {
  const d = tmp();
  const lines: string[] = [];
  const t = new TurnTrace({ dataDir: d, log: (l) => lines.push(l) });
  const key = "sk-ant-test-" + "T".repeat(24);
  t.record({ kind: "answered", agent: "openai", model: "gpt-test", ok: false, ms: 5, error: `401 invalid key ${key}` });
  t.record({ kind: "voice-warning", message: "download failed: Authorization: Bearer abcdefgh12345678" });
  const everywhere = [lines.join("\n"), readFileSync(join(d, "logs", "turns.log"), "utf8"), JSON.stringify(t.recent())].join("\n");
  expect(everywhere).not.toContain(key);
  expect(everywhere).not.toContain("abcdefgh12345678");
  expect(lines[0]).toBe("[turn] answered by openai gpt-test in 5 ms FAILED 401 invalid key [redacted]");
  expect(t.recent()[0]).toMatchObject({ kind: "voice-warning", message: "download failed: Authorization: Bearer [redacted]" });
});

test("an answer that took several model calls says so; one call (or an agent that does not count) reads as before", () => {
  const base = { kind: "answered", agent: "llm", model: "anthropic:x", ok: true, ms: 900 } as const;
  expect(describeEntry({ ...base, calls: 3 })).toBe("answered by llm anthropic:x in 900 ms (3 model calls)");
  expect(describeEntry({ ...base, calls: 1 })).toBe("answered by llm anthropic:x in 900 ms");
  expect(describeEntry(base)).toBe("answered by llm anthropic:x in 900 ms");
  expect(describeEntry({ ...base, ok: false, calls: 0, error: "provider_failure" })).toBe("answered by llm anthropic:x in 900 ms (0 model calls) FAILED provider_failure");
});

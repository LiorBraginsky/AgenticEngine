import { afterEach, expect, spyOn, test } from "bun:test";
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

test("a logs folder that cannot be written breaks neither the start nor a turn, and is reported once", () => {
  const d = tmp();
  writeFileSync(join(d, "logs"), "a file where the folder should be");
  const lines: string[] = [];
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    const t = new TurnTrace({ dataDir: d, log: (l) => lines.push(l) });
    for (let i = 0; i < 100; i++) t.record({ kind: "routed", to: "claude-code" });
    expect(lines).toHaveLength(100);
    expect(t.recent()).toHaveLength(12);
    expect(errors.mock.calls.map((c) => c[0])).toEqual(["[turn] cannot write turns.log:"]);
  } finally {
    errors.mockRestore();
  }
});

test("a turns.log that cannot be moved aside breaks neither the start nor a turn", () => {
  const d = tmp();
  mkdirSync(join(d, "logs", "turns.log.1", "in-the-way"), { recursive: true });
  writeFileSync(join(d, "logs", "turns.log"), `${"x".repeat(2000)}\n`);
  const lines: string[] = [];
  const t = new TurnTrace({ dataDir: d, log: (l) => lines.push(l), maxLogBytes: 1000 });
  for (let i = 0; i < 100; i++) t.record({ kind: "routed", to: "claude-code" });
  expect(lines).toHaveLength(100);
  expect(readFileSync(join(d, "logs", "turns.log"), "utf8").trim().split("\n")).toHaveLength(101);
});

test("how a reply played and what was left unheard go to turns.log as counters, and do not push the turns out of recent()", () => {
  const d = tmp();
  const t = new TurnTrace({ dataDir: d, log: () => undefined });
  t.record({ kind: "routed", to: "claude-code" });
  const played = { kind: "played", ms: 4000, gaps: 1, gapMs: 300, stalls: 2, stallMs: 180, pageLateMs: 12, sampleRate: 48_000, mic: true } as const;
  t.record(played);
  const unheard = { kind: "unheard", why: "short", ms: 160 } as const;
  t.record(unheard);
  expect(JSON.parse(readFileSync(join(d, "logs", "turns.log"), "utf8").trim().split("\n")[2]!)).toMatchObject(unheard);
  expect(t.recent().map((e) => e.kind)).toEqual(["routed"]);
  expect(JSON.parse(readFileSync(join(d, "logs", "turns.log"), "utf8").trim().split("\n")[1]!)).toMatchObject(played);
});

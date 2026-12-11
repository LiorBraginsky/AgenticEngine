import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _clearRegisteredSecrets, installLogGuard, LogCap, maxLogBytesFromEnv, redact, registerSecret, REDACTED } from "./log-guard.js";

const dirs: string[] = [];
const restores: Array<() => void> = [];
afterEach(() => {
  for (const r of restores.splice(0)) r();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  _clearRegisteredSecrets();
});

function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "log-guard-"));
  dirs.push(d);
  return d;
}

describe("redact: secret shapes", () => {
  // Obvious fakes (CLAUDE.md): built from parts so no scanner reads them as real keys.
  const fake = (prefix: string, n: number) => prefix + "T".repeat(n);
  const cases: Array<[string, string]> = [
    ["anthropic key", `key was ${fake("sk-ant-test-", 24)} here`],
    ["openai key", `401 for ${fake("sk-proj-", 30)}`],
    ["github token", `remote: ${fake("ghp_", 36)}`],
    ["github fine-grained", fake("github_pat_", 40)],
    ["slack token", `${fake("xoxb-", 4)}-123456789012-abcdefghij`],
    ["google api key", fake("AIza", 35)],
    ["hugging face", fake("hf_", 30)],
    ["notion", fake("ntn_", 40)],
    ["aws key id", "AKIA" + "ABCDEFGHIJKLMNOP"],
    ["jwt", `${fake("eyJ", 20)}.${fake("eyJ", 20)}.${fake("s", 20)}`],
    ["bearer header", `Authorization: Bearer ${fake("abc123", 20)}`],
    ["basic header", "authorization: Basic dXNlcjpwYXNzd29yZDEyMw=="],
    ["query token", "GET https://mcp.example.test/sse?token=abcdef0123456789&x=1"],
    ["json api key", `{"api_key": "${fake("k9", 20)}"}`],
    ["env dump", ["NOTION_TOKEN", fake("abc123", 12)].join("=")],
    ["password", ["password", fake("hunter2", 8)].join(": ")],
    ["client secret", ["client_secret", fake("zz12", 12)].join("=")],
    ["url userinfo", "connecting to postgres://admin:s3cretpw99@db.example.test/x"],
    ["pem", "-----BEGIN RSA PRIVATE KEY-----\nMIIEow" + "A".repeat(40) + "\n-----END RSA PRIVATE KEY-----"],
  ];
  for (const [name, input] of cases) {
    test(name, () => {
      const out = redact(input);
      expect(out).toContain(REDACTED);
      // nothing secret-looking survives: no run of 12+ key characters outside the marker and hosts
      const leftovers = out.replaceAll(REDACTED, "").match(/[A-Za-z0-9_+-]{12,}/g) ?? [];
      expect(leftovers.filter((w) => !/^(Authorization|authorization|client_secret|NOTION_TOKEN)$/.test(w))).toEqual([]);
    });
  }

  test("keeps what makes the line useful", () => {
    expect(redact("Authorization: Bearer abcdefgh12345678")).toBe(`Authorization: Bearer ${REDACTED}`);
    expect(redact("GET /sse?token=abcdef0123456789&x=1")).toBe(`GET /sse?token=${REDACTED}&x=1`);
    expect(redact("postgres://admin:s3cretpw99@db.example.test/x")).toBe(`postgres://${REDACTED}@db.example.test/x`);
  });

  test("ordinary daemon lines are untouched", () => {
    const lines = [
      "[daemon] listening on ws://127.0.0.1:7777",
      "[cloud-secrets] resolved ANTHROPIC_API_KEY source=keychain",
      "[cloud-secrets] OPENAI_API_KEY resolution failed reason=missing (logged once until it changes)",
      "[connectors-http] rejected: { path: '/connectors', reason: 'bad-or-missing-token' }",
      "[turn] answered by anthropic claude-haiku-5-5 in 812 ms",
      "[connectors] notion connect failed: missing secret NOTION_TOKEN",
      "[model-http] anthropic HTTP 529 retry-after=3s after 120ms",
      "[voice-models] chosen in Settings, fetching if missing: mlx-community/parakeet-tdt-0.6b-v3",
      "Basic authentication is not supported; use a Bearer token",
      "sha256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 ok",
    ];
    for (const l of lines) expect(redact(l)).toBe(l);
  });
});

describe("redact: registered values", () => {
  test("a registered value is removed wherever it appears, in any shape", () => {
    registerSecret("plain-looking-value-42");
    expect(redact("server said: got plain-looking-value-42!")).toBe(`server said: got ${REDACTED}!`);
  });

  test("the part after an auth scheme and the URL-encoded form are covered", () => {
    registerSecret("Bearer zz/yy+ww==1234");
    expect(redact("x zz/yy+ww==1234 y")).toBe(`x ${REDACTED} y`);
    expect(redact(`q=${encodeURIComponent("zz/yy+ww==1234")}`)).toBe(`q=${REDACTED}`);
  });

  test("a value of several words registers the whole value only, never its words", () => {
    registerSecret("several ordinary sentence words");
    expect(redact("a sentence with ordinary words")).toBe("a sentence with ordinary words");
    expect(redact("got: several ordinary sentence words")).toBe(`got: ${REDACTED}`);
  });

  test("short values and non-strings are ignored (they would blank ordinary words)", () => {
    registerSecret("true");
    registerSecret(undefined);
    registerSecret(null);
    expect(redact("enabled: true")).toBe("enabled: true");
  });

  test("a secret that contains another registered secret is replaced whole", () => {
    registerSecret("abcdefgh");
    registerSecret("abcdefgh-longer-one");
    expect(redact("v=abcdefgh-longer-one")).toBe(`v=${REDACTED}`);
  });
});

describe("installLogGuard", () => {
  test("every console method is redacted, objects and errors included", () => {
    const out: string[] = [];
    const err: string[] = [];
    registerSecret("install-token-0123456789abcdef");
    restores.push(installLogGuard({ out: (l) => out.push(l), err: (l) => err.push(l) }));
    console.log("[x] token is", "install-token-0123456789abcdef");
    console.info("%s", "Bearer abcdefgh12345678");
    console.debug({ headers: { authorization: "Bearer abcdefgh12345678" } });
    console.warn("warn sk-ant-test-" + "T".repeat(24));
    console.error("failed:", new Error("401 with key sk-ant-test-" + "T".repeat(24)));
    const all = [...out, ...err].join("");
    expect(out).toHaveLength(3);
    expect(err).toHaveLength(2);
    expect(all).not.toContain("install-token-0123456789abcdef");
    expect(all).not.toContain("abcdefgh12345678");
    expect(all).not.toContain("TTTTTTTT");
    expect(all).toContain("[x] token is [redacted]\n");
    expect(all).toContain("failed:");
  });

  test("the returned function restores the console", () => {
    const before = console.log;
    const restore = installLogGuard({ out: () => {}, err: () => {} });
    expect(console.log).not.toBe(before);
    restore();
    expect(console.log).toBe(before);
  });

  test("caps <dataDir>/logs/daemon.log only in append mode", () => {
    const d = tmp();
    mkdirSync(join(d, "logs"));
    const file = join(d, "logs", "daemon.log");
    writeFileSync(file, "x".repeat(200_000));
    restores.push(installLogGuard({ dataDir: d, appendMode: false, maxLogBytes: 100_000, out: () => {}, err: () => {} }));
    console.log("one");
    expect(statSync(file).size).toBe(200_000);
    restores.pop()?.();
    restores.push(installLogGuard({ dataDir: d, appendMode: true, maxLogBytes: 100_000, out: () => {}, err: () => {} }));
    console.log("two");
    expect(statSync(file).size).toBe(0);
    expect(statSync(`${file}.1`).size).toBe(200_000);
  });
});

describe("LogCap", () => {
  test("past the cap the content moves to .1 (owner-only) and the file is emptied in place", () => {
    const file = join(tmp(), "daemon.log");
    const cap = new LogCap(file, { maxBytes: 1000, checkEveryBytes: 100 });
    for (let i = 0; i < 30; i++) {
      const line = `line ${String(i).padStart(3, "0")} ${"x".repeat(40)}\n`;
      appendFileSync(file, line);
      cap.wrote(Buffer.byteLength(line));
      expect(statSync(file).size).toBeLessThanOrEqual(1000 + 100 + line.length);
    }
    const prev = readFileSync(`${file}.1`, "utf8");
    expect(prev.length).toBeGreaterThan(1000);
    expect(statSync(`${file}.1`).mode & 0o777).toBe(0o600);
    // nothing lost: the kept half and the live file are consecutive lines up to the last one
    const kept = (prev + readFileSync(file, "utf8")).trimEnd().split("\n");
    expect(kept.at(-1)).toStartWith("line 029");
    for (let i = 1; i < kept.length; i++) expect(Number(kept[i]?.slice(5, 8))).toBe(Number(kept[i - 1]?.slice(5, 8)) + 1);
  });

  test("a missing file or directory never throws", () => {
    const cap = new LogCap(join(tmp(), "nope", "daemon.log"), { maxBytes: 10, checkEveryBytes: 1 });
    expect(() => cap.wrote(100)).not.toThrow();
  });
});

test("maxLogBytesFromEnv accepts whole numbers of at least 64 KB only", () => {
  expect(maxLogBytesFromEnv(undefined)).toBeUndefined();
  expect(maxLogBytesFromEnv("abc")).toBeUndefined();
  expect(maxLogBytesFromEnv("100")).toBeUndefined();
  expect(maxLogBytesFromEnv("-5")).toBeUndefined();
  expect(maxLogBytesFromEnv("65536")).toBe(65536);
  expect(maxLogBytesFromEnv(" 1048576 ")).toBe(1048576);
});

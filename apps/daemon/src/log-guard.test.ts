import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _clearRegisteredSecrets, _setClockForTests, fdIsFile, installLogGuard, LogCap, MAX_LINE_CHARS, maxLogBytesFromEnv, redact, registerConnectorValue, registerSecret, REDACTED } from "./log-guard.js";

/** Key-block markers are built at run time, so no key-shaped literal sits in the repository. */
function pemLine(edge: "BEGIN" | "END", kind = ""): string {
  const dashes = "-".repeat(5);
  return dashes + [edge, kind + "PRIVATE", "KEY"].join(" ") + dashes;
}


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
    ["url token only", `clone https://${fake("tok9", 20)}@git.example.test/r.git`],
    ["url password only", `redis://:${fake("pw7", 12)}@cache.example.test`],
    ["url password with @", "postgres://admin:p@ss:w0rdw0rdw0rd@db.example.test/x"],
    ["aws secret env", ["AWS_SECRET_ACCESS_KEY", fake("aB3", 30)].join("=")],
    ["escaped json in an error", `body: {\\"access_token\\":\\"${fake("at9", 20)}\\"}`],
    ["authorization with another scheme", ["Authorization", "ApiKey " + fake("ak4", 16)].join(": ")],
    ["authorization token scheme", ["Authorization", "Token " + fake("tk4", 16)].join(": ")],
    ["cookie with two pairs", ["Cookie", "a=" + fake("c1", 10) + "; session=" + fake("c2", 14)].join(": ")],
    ["header printed as an array", ["x-api-key", "[ '" + fake("xk5", 16) + "' ]"].join(": ")],
    ["lowercase basic", "basic dXNlcjpwYXNzd29yZDEyMw=="],
    ["oauth code in a redirect", `GET /oauth/callback?code=${fake("cd1", 20)}&state=${fake("st1", 20)}`],
    ["stripe", ["sk", "live", fake("9z", 24)].join("_")],
    ["gitlab", "gl" + fake("pat-", 24)],
    ["npm", "np" + fake("m_", 36)],
    ["slack app", "xa" + fake("pp-1-", 20)],
    ["pkce verifier", ["code_verifier", fake("v1", 40)].join("=")],
    ["value starting with digits and a colon", ["BOT_TOKEN", "123456789:" + fake("AAH", 30)].join("=")],
    ["value starting with digits and a dot", ["token", "12345." + fake("part", 12)].join("=")],
    ["password starting with digits", ["password", "12345678!" + fake("Ab", 8)].join("=")],
    ["pem", pemLine("BEGIN", "RSA ") + "\nMIIEow" + "A".repeat(40) + "\n" + pemLine("END", "RSA ")],
  ];
  for (const [name, input] of cases) {
    test(name, () => {
      const out = redact(input);
      expect(out).toContain(REDACTED);
      // nothing secret-looking survives: no run of 12+ key characters outside the marker and hosts
      const leftovers = out.replaceAll(REDACTED, "").match(/[A-Za-z0-9_+-]{12,}/g) ?? [];
      expect(leftovers.filter((w) => !/^(Authorization|authorization|client_secret|NOTION_TOKEN|AWS_SECRET_ACCESS_KEY|access_token|code_verifier|BOT_TOKEN)$/.test(w))).toEqual([]);
    });
  }

  test("keeps what makes the line useful", () => {
    expect(redact("Authorization: Bearer abcdefgh12345678")).toBe(`Authorization: Bearer ${REDACTED}`);
    expect(redact("GET /sse?token=abcdef0123456789&x=1")).toBe(`GET /sse?token=${REDACTED}&x=1`);
    expect(redact("postgres://admin:s3cretpw99@db.example.test/x")).toBe(`postgres://${REDACTED}@db.example.test/x`);
  });

  test("redacting twice changes nothing (a registered value inside a name=value pair)", () => {
    registerSecret("registered-value-0123456789");
    for (const line of [
      "ws://127.0.0.1:7777/?token=registered-value-0123456789",
      "Authorization: Bearer registered-value-0123456789",
      "x-api-key: [ 'registered-value-0123456789' ]",
      'headers {"authorization":"registered-value-0123456789"}',
    ]) {
      const once = redact(line);
      expect(once).not.toContain("registered-value");
      expect(once).not.toContain("[[redacted]");
      expect(redact(once)).toBe(once);
    }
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
      '[model-cost] {"input_tokens":123456,"output_tokens":2048,"cache_read_input_tokens":1234567}',
      '[model-cost] {"usage":{"input_tokens":1234567},"cost":0.01}',
      "usage (total_tokens=1234567) ok; max_tokens: 4096.5, done",
      "[connectors] fs call failed: ENOENT: no such file, open '/Users/x/Documents/notes.md'",
      "[connectors] notion call failed: { code: 'ECONNREFUSED', errno: -61 }",
      "see https://docs.example.test/errors/E1234 for details",
    ];
    for (const l of lines) expect(redact(l)).toBe(l);
  });
});

describe("redact: long and hostile input", () => {
  // Work, not wall time: each pattern must stay linear, so 1 MB costs about what 64 KB costs.
  const cases: Array<[string, string]> = [
    ["one long run of letters", "a".repeat(1_000_000)],
    ["a long run with dots", "a.".repeat(500_000)],
    ["base64-like", "QUJDREVGR0hJSktMTU5PUA+/".repeat(40_000)],
    ["a scheme with a long tail", "x://u:" + "b".repeat(1_000_000)],
    ["many scheme starts", "a://".repeat(250_000)],
    ["an unclosed PEM block", pemLine("BEGIN") + "A".repeat(1_000_000)],
    ["key names with no value", "token ".repeat(160_000)],
    // Each of these froze the first fix for seconds: a name, a separator, then only whitespace.
    ["a name then spaces", "token=" + " ".repeat(60_000)],
    ["a name then newlines", "token=" + "\n".repeat(60_000)],
    ["a header then newlines", "authorization:" + "\n".repeat(60_000)],
    ["a cookie then newlines and a quote", "cookie=" + "\n".repeat(60_000) + '"'],
    ["a header then tabs", "Set-Cookie:" + "\t".repeat(60_000)],
    ["a password then spaces", "invalid password:" + " ".repeat(60_000)],
    ["many names with gaps", "secret = [ ".repeat(6_000)],
    ["bearer then spaces", "Bearer" + " ".repeat(60_000)],
    ["a quoted value never closed", 'password: "' + "a ".repeat(30_000)],
    ["JWT starts glued by dashes", "-eyJ".repeat(17_500)],
    ["JWT starts inside a key block", "secret_" + "-eyJ".repeat(17_500) + pemLine("END").slice(0, -1)],
  ];
  for (const [name, input] of cases) {
    test(`${name}: bounded`, () => {
      const started = performance.now();
      const out = redact(input);
      const ms = performance.now() - started;
      // what is kept is at most the cap as it came; "[redacted]" can be longer than a short value
      expect(out.length).toBeLessThanOrEqual(MAX_LINE_CHARS * 2);
      // Not a benchmark: the patterns this guards against took 1 to 60 s on these inputs, a
      // linear one takes a few ms, so the budget is far from both.
      expect(ms).toBeLessThan(1000);
    });
  }

  // Growth, not a budget: four times the input may cost about four times the work (linear),
  // never sixteen times (quadratic). The cap is lifted so the patterns see the whole input.
  for (const [name, unit] of [["dash-glued JWT starts", "-eyJ"], ["letters", "a"], ["names and gaps", "token = [ "], ["backslashes", "\\"], ["scheme starts", "a://"], ["dotted", "a."]] as const) {
    test(`${name}: work grows in line with the input`, () => {
      const time = (chars: number): number => {
        const input = unit.repeat(Math.ceil(chars / unit.length));
        let best = Infinity;
        for (let i = 0; i < 3; i++) {
          const t = performance.now();
          redact(input, 10_000_000);
          best = Math.min(best, performance.now() - t);
        }
        return best;
      };
      const small = time(50_000);
      const large = time(200_000);
      // Too fast to compare (a linear pattern takes a few ms here; the quadratic one took seconds).
      if (large < 40) return;
      expect(large / small).toBeLessThan(9);
    });
  }

  test("a line past the cap is cut after redaction, with a marker", () => {
    const out = redact("x ".repeat(MAX_LINE_CHARS / 2 + 5));
    expect(out).toEndWith(" …[cut]");
    expect(out.length).toBe(MAX_LINE_CHARS + " …[cut]".length);
    // one unbroken run far longer than any token is a blob: cut where the cap is
    expect(redact("x".repeat(MAX_LINE_CHARS + 10))).toBe("x".repeat(MAX_LINE_CHARS) + " …[cut]");
  });

  test("a secret that straddles the cut does not leak its first part", () => {
    const key = "sk-ant-test-" + "T".repeat(60);
    const out = redact("y".repeat(MAX_LINE_CHARS - 30) + " " + key + " tail");
    expect(out).not.toContain("sk-ant-test-");
    registerSecret("registered-straddling-value-0123456789");
    const out2 = redact("y".repeat(MAX_LINE_CHARS - 10) + "registered-straddling-value-0123456789");
    expect(out2).not.toContain("registered-");
  });

  test("a secret at the edge of what is read never leaks, however much the text before it shrinks", () => {
    const secret = "registered-edge-value-" + "7".repeat(31);
    registerSecret(secret);
    // Earlier redactions shrink the line by far more than the 4 KB look-ahead.
    const shrinking = ("Authorization: Bearer " + "h".repeat(3000) + "\n").repeat(3);
    for (let lead = MAX_LINE_CHARS + 4096 - shrinking.length - secret.length - 5; lead <= MAX_LINE_CHARS + 4096 - shrinking.length + 5; lead++) {
      const out = redact(shrinking + "y ".repeat(lead / 2) + (lead % 2 ? " " : "") + secret + " tail");
      expect(out).not.toContain("registered-edge");
    }
  });

  test("a registered value with spaces is never half-read at the cut, whatever shrinks before it", () => {
    const secret = "correct horse battery staple zebra";
    registerSecret(secret);
    const key = "sk-" + "a".repeat(69_000);
    for (let lead = MAX_LINE_CHARS - key.length - secret.length - 3; lead <= MAX_LINE_CHARS - key.length + 3; lead++) {
      const out = redact(key + " " + "y".repeat(Math.max(0, lead)) + " " + secret + " end");
      expect(out).not.toContain("correct horse");
    }
    for (let lead = MAX_LINE_CHARS - secret.length - 3; lead <= MAX_LINE_CHARS + 3; lead++) {
      const out = redact("y".repeat(lead) + " " + secret + " end, and more text to pass the cap");
      expect(out).not.toContain("correct horse");
      expect(out).not.toContain("battery staple");
    }
  });

  test("header and quoted values longer than 4 KB are redacted to their end", () => {
    const sid = "sid=" + "Zx81kQp0".repeat(3);
    const cookie = "Cookie: " + Array.from({ length: 70 }, (_, i) => `c${i}=${"v".repeat(56)}`).join("; ") + "; " + sid + "; theme=dark";
    expect(cookie.length).toBeGreaterThan(4200);
    expect(redact(cookie)).toBe(`Cookie: ${REDACTED}`);
    const jwt = "eyJ" + "h".repeat(40) + "." + "Cd2_".repeat(1400) + "." + "sig9".repeat(20);
    expect(redact(`Authorization: Bearer ${jwt}`)).toBe(`Authorization: Bearer ${REDACTED}`);
    const long = "at9" + "T".repeat(5000);
    expect(redact(JSON.stringify({ access_token: long }))).not.toContain("TTTT");
  });

  test("a token right after an escaped line break or tab (a string inside an object or JSON) is matched", () => {
    const key = "sk-proj-" + "T".repeat(30);
    const gh = "gh" + "p_" + "T".repeat(36);
    expect(redact(JSON.stringify({ error: `Incorrect API key provided:\n${key}` }))).not.toContain("TTTT");
    expect(redact(JSON.stringify({ error: `bad credentials\n${gh}` }))).not.toContain("TTTT");
    expect(redact(JSON.stringify({ hdr: `x\tBearer abcdefgh12345678` }))).not.toContain("abcdefgh12345678");
    const lines: string[] = [];
    const restore = installLogGuard({ out: () => {}, err: (l) => lines.push(l) });
    try {
      console.error("[models] vendor error", { body: `Incorrect API key provided:\n${key}` });
    } finally {
      restore();
    }
    expect(lines.join("")).not.toContain("TTTT");
  });

  test("a JWT cut before its signature is still matched", () => {
    expect(redact("x eyJ" + "h".repeat(20) + "." + "p".repeat(40))).toBe(`x ${REDACTED}`);
  });

  test("a cut anywhere inside a URL's user:password keeps none of it", () => {
    for (const url of [
      "https://deploy:Zq7mK2pX9vB4nL8wT3rY@git.example.test/repo.git",
      "postgres://app:Zq7mK2pX%40nL8wT3rYpL0@db.example.test/x",
      "https://Zq7mK2pX9vB4nL8wT3rY:x-oauth-basic@git.example.test/r",
    ]) {
      for (let at = 0; at <= url.length; at++) {
        const cap = 3000;
        const out = redact("x".repeat(cap - at - 1) + " " + url + " and the rest of a long line ".repeat(200), cap);
        expect(out).not.toContain("Zq7mK2pX");
        expect(out).not.toContain("nL8wT3rY");
      }
    }
  });

  test("a cut right after the digits of a value does not turn it into a plain number", () => {
    for (const line of [["BOT_TOKEN", "7312345678:" + "AAH".repeat(10)].join("="), ["password", "12345678901234567890!abcdef"].join(": ")]) {
      for (let at = 0; at <= line.length; at++) {
        const out = redact("x".repeat(3000 - at - 1) + " " + line + " and the rest of a long line ".repeat(200), 3000);
        expect(out).not.toContain("7312345678");
        expect(out).not.toContain("1234567890");
      }
    }
  });

  test("many registered values that chain into each other do not slow the cut down", () => {
    const words = Array.from({ length: 2001 }, (_, i) => `w${String(i).padStart(5, "0")}chainpart`);
    for (let i = 0; i < 2000; i++) registerSecret(words[i]! + words[i + 1]!, { remote: true });
    const text = "y ".repeat(20_000) + words.join("") + " tail ".repeat(5000);
    const started = performance.now();
    const out = redact(text);
    expect(performance.now() - started).toBeLessThan(1000); // the looping cut took 200 ms to seconds; this takes about 20
    expect(out).not.toContain("chainpart");
  });

  test("a token longer than the look-ahead that is still going at the cut is dropped whole", () => {
    const jwt = "eyJ" + "a".repeat(200) + "." + "b".repeat(6000) + "." + "c".repeat(3000);
    const out = redact("y ".repeat((MAX_LINE_CHARS - 100) / 2) + jwt);
    expect(out).not.toContain("eyJ");
    expect(out).toEndWith(" …[cut]");
  });

  test("JSON inside JSON (doubly escaped quotes) is redacted", () => {
    const v = "at9" + "T".repeat(20);
    const once = JSON.stringify({ access_token: v });
    const twice = JSON.stringify({ body: once });
    const thrice = JSON.stringify({ err: twice });
    for (const text of [once, twice, thrice]) expect(redact(text)).not.toContain(v);
  });

  test("a quoted value is redacted to its closing quote, spaces included", () => {
    expect(redact('password: "correct horse battery staple" next')).toBe(`password: "${REDACTED}" next`);
    expect(redact("token='abc def ghi jkl' ok")).toBe(`token='${REDACTED}' ok`);
  });

  test("the caller can read less (connector errors read 4 KB)", () => {
    const out = redact("z ".repeat(5_000), 4096);
    expect(out.length).toBe(4096 + " …[cut]".length);
    expect(redact("z".repeat(10_000), 4096)).toBe("z".repeat(4096) + " …[cut]");
    expect(redact('[trace] {"a":"' + "x".repeat(70_000) + '"}')).toStartWith('[trace] {"a":"xxx');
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

  test("a two-word value that is not scheme + credential registers no single word", () => {
    registerSecret("My Workspace");
    expect(redact("opening Workspace settings")).toBe("opening Workspace settings");
    expect(redact("name: My Workspace")).toBe(`name: ${REDACTED}`);
  });

  test("a value with quotes or newlines is caught in the forms a log prints it in", () => {
    const secret = 'pa"ss\'word\nline-two-0123';
    registerSecret(secret);
    const lines: string[] = [];
    restores.push(installLogGuard({ out: (l) => lines.push(l), err: (l) => lines.push(l) }));
    console.log("obj", { a: secret });
    console.log(JSON.stringify({ a: secret }));
    console.log([secret]);
    expect(lines.join("\n")).not.toContain("line-two-0123");
    expect(lines.join("\n")).not.toContain("pa");
  });

  test("a server-issued value must look like a token (a hostile server cannot blank words)", () => {
    registerSecret("call failed", { remote: true });
    registerSecret("connector", { remote: true });
    registerSecret("opaque-refresh-token-0123456789", { remote: true });
    expect(redact("connector call failed")).toBe("connector call failed");
    expect(redact("got opaque-refresh-token-0123456789")).toBe(`got ${REDACTED}`);
  });

  test("a server-issued value needs letters and digits (identifiers and paths are not tokens)", () => {
    for (const v of ["ANTHROPIC_API_KEY", "bad-or-missing-token", "/Users/someone/Notes", "0000000000000000"]) {
      registerSecret(v, { remote: true });
      expect(redact(`x ${v} y`)).toBe(`x ${v} y`);
    }
  });

  test("server-issued values are bounded and can never push out a local secret", () => {
    registerSecret("the-install-token-0123456789");
    // Awkward on purpose: quotes and slashes give several printed forms per value.
    for (let i = 0; i < 3000; i++) registerSecret(`rot"ating'value/${String(i).padStart(6, "0")}+x`, { remote: true });
    expect(redact("the-install-token-0123456789")).toBe(REDACTED);
    expect(redact(`rot"ating'value/000001+x`)).toBe(`rot"ating'value/000001+x`); // the oldest went
    expect(redact(`rot"ating'value/002999+x`)).toBe(REDACTED);
  });

  test("a value first seen from a server, then as a local secret, becomes pinned", () => {
    registerSecret("first-remote-then-local-0123456789", { remote: true });
    registerSecret("first-remote-then-local-0123456789");
    for (let i = 0; i < 2100; i++) registerSecret(`filler-value-${String(i).padStart(6, "0")}-x`, { remote: true });
    expect(redact("first-remote-then-local-0123456789")).toBe(REDACTED);
  });

  test("connector values: a path that exists on disk stays readable, anything else is registered", () => {
    const d = tmp();
    const exists = (p: string): boolean => p === d || p === "/home/someone/projects/thing";
    registerConnectorValue(d, exists);
    registerConnectorValue("~/does/not/exist/0123", exists);
    registerConnectorValue("/aB3xY9+base64LookingSecret/zz==", exists); // a secret that starts with "/"
    registerConnectorValue("https://hooks.example.test/services/T000/B000/abcDEF0123456789", exists); // a webhook URL is a credential
    registerConnectorValue("workspace-key-0123456789", exists);
    expect(redact(`ENOENT ${d}/a.md`)).toBe(`ENOENT ${d}/a.md`);
    expect(redact("x ~/does/not/exist/0123")).toBe(`x ${REDACTED}`);
    expect(redact("got /aB3xY9+base64LookingSecret/zz==")).toBe(`got ${REDACTED}`);
    expect(redact("POST https://hooks.example.test/services/T000/B000/abcDEF0123456789 500")).toBe(`POST ${REDACTED} 500`);
    expect(redact("x workspace-key-0123456789")).toBe(`x ${REDACTED}`);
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
  test("stamp: every entry starts with the time, on stdout and stderr alike", () => {
    const out: string[] = [];
    const err: string[] = [];
    restores.push(installLogGuard({ out: (l) => out.push(l), err: (l) => err.push(l), stamp: () => "2026-12-12T10:00:00.000Z" }));
    console.log("[daemon] listening");
    console.error("failed:", "Bearer abcdefgh12345678");
    expect(out).toEqual(["2026-12-12T10:00:00.000Z [daemon] listening"]);
    expect(err).toEqual(["2026-12-12T10:00:00.000Z failed: Bearer [redacted]"]);
  });

  test("stamp: a clock that throws never costs the line", () => {
    const out: string[] = [];
    restores.push(installLogGuard({ out: (l) => out.push(l), stamp: () => { throw new Error("no clock"); } }));
    console.log("still here");
    expect(out).toEqual(["still here"]);
  });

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
    console.trace("trace sk-ant-test-" + "T".repeat(24), "install-token-0123456789abcdef");
    const all = [...out, ...err].join("");
    expect(out).toHaveLength(3);
    expect(err).toHaveLength(3);
    expect(err[2]).toBe("trace [redacted] [redacted]");
    expect(all).not.toContain("install-token-0123456789abcdef");
    expect(all).not.toContain("abcdefgh12345678");
    expect(all).not.toContain("TTTTTTTT");
    expect(out[0]).toBe("[x] token is [redacted]");
    expect(all).toContain("failed:");
  });

  test("an object that cannot be printed never throws out of console.*", () => {
    restores.push(installLogGuard({ out: () => {}, err: () => {} }));
    const hostile = { get [Symbol.toStringTag](): string { throw new Error("no"); } };
    expect(() => console.log("x", hostile)).not.toThrow();
  });

  test("a sink that throws (a closed pipe, a full disk) never throws out of console.*", () => {
    const boom = (): void => {
      throw new Error("EPIPE");
    };
    restores.push(installLogGuard({ out: boom, err: boom }));
    expect(() => console.log("x")).not.toThrow();
    expect(() => console.error("x")).not.toThrow();
  });

  test("a long string inside an object is not cut by the formatter in the middle of a secret", () => {
    const lines: string[] = [];
    const secret = "registered-deep-value-" + "9".repeat(40);
    registerSecret(secret);
    restores.push(installLogGuard({ out: (l) => lines.push(l), err: () => {} }));
    console.log({ body: "p".repeat(9_990) + secret });
    expect(lines[0]).toContain(REDACTED);
    expect(lines[0]).not.toContain("regis");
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

  test("onlyIfFd: the cap is on only when that descriptor is the log file itself", () => {
    const d = tmp();
    mkdirSync(join(d, "logs"));
    const file = join(d, "logs", "daemon.log");
    writeFileSync(file, "x".repeat(200_000));
    const other = openSync(join(d, "other.txt"), "a");
    const same = openSync(file, "a");
    try {
      expect(fdIsFile(other, file)).toBe(false);
      expect(fdIsFile(same, file)).toBe(true);
      restores.push(installLogGuard({ dataDir: d, appendMode: true, onlyIfFd: other, maxLogBytes: 100_000, out: () => {}, err: () => {} }));
      console.log("not my log");
      expect(statSync(file).size).toBe(200_000);
      restores.pop()?.();
      restores.push(installLogGuard({ dataDir: d, appendMode: true, onlyIfFd: same, maxLogBytes: 100_000, out: () => {}, err: () => {} }));
      console.log("my log");
      expect(statSync(file).size).toBe(0);
    } finally {
      closeSync(other);
      closeSync(same);
    }
  });
});

/** Size by reading, not by stat: these tests write the same path right after. */
const size = (path: string): number => readFileSync(path).length;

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

  test("older kept parts move up one number; at most 5 are kept", () => {
    const file = join(tmp(), "daemon.log");
    for (let n = 1; n <= 5; n++) writeFileSync(`${file}.${n}`, `run ${n}`);
    writeFileSync(file, "y".repeat(50));
    new LogCap(file, { maxBytes: 40, checkEveryBytes: 1, maxKeptBytes: 10_000 }).wrote(1);
    expect(readFileSync(`${file}.1`, "utf8")).toBe("y".repeat(50));
    for (let n = 2; n <= 5; n++) expect(readFileSync(`${file}.${n}`, "utf8")).toBe(`run ${n - 1}`);
    expect(existsSync(`${file}.6`)).toBe(false);
    expect(size(file)).toBe(0);
  });

  test("kept parts stay within the size budget: the oldest go first, the newest always stays", () => {
    const file = join(tmp(), "daemon.log");
    writeFileSync(`${file}.1`, "a".repeat(300));
    writeFileSync(`${file}.2`, "b".repeat(300));
    writeFileSync(`${file}.3`, "c".repeat(300));
    writeFileSync(file, "y".repeat(600));
    // After the cut: .1 = 600 bytes, then 300 + 300 + 300. Budget 1000: .1 and .2 fit, .3 and .4 go.
    new LogCap(file, { maxBytes: 500, checkEveryBytes: 1, maxKeptBytes: 1000 }).wrote(1);
    expect(size(`${file}.1`)).toBe(600);
    expect(readFileSync(`${file}.2`, "utf8")).toBe("a".repeat(300));
    expect(existsSync(`${file}.3`)).toBe(false);
    expect(existsSync(`${file}.4`)).toBe(false);
    // A newest part larger than the whole budget is still kept.
    writeFileSync(file, "z".repeat(5000));
    new LogCap(file, { maxBytes: 500, checkEveryBytes: 1, maxKeptBytes: 1000 }).wrote(1);
    expect(size(`${file}.1`)).toBe(5000);
    expect(existsSync(`${file}.2`)).toBe(false);
  });

  test("at start (the first write) kept parts over the budget are dropped even when the live log is small", () => {
    const file = join(tmp(), "daemon.log");
    writeFileSync(file, "new run\n");
    for (let n = 1; n <= 5; n++) writeFileSync(`${file}.${n}`, "o".repeat(400));
    new LogCap(file, { maxBytes: 10_000, checkEveryBytes: 1000, maxKeptBytes: 1000 }).wrote(1);
    expect(existsSync(`${file}.2`)).toBe(true);
    expect(existsSync(`${file}.3`)).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("new run\n");
  });

  test("a folder at a kept name does not cost the kept copy", () => {
    const file = join(tmp(), "daemon.log");
    mkdirSync(`${file}.4`);
    writeFileSync(`${file}.1`, "prev");
    writeFileSync(file, "y".repeat(50));
    new LogCap(file, { maxBytes: 40, checkEveryBytes: 1 }).wrote(1);
    expect(readFileSync(`${file}.1`, "utf8")).toBe("y".repeat(50));
    expect(readFileSync(`${file}.2`, "utf8")).toBe("prev");
    expect(existsSync(`${file}.4`)).toBe(false);
  });

  test("the newest part there is stays even over the budget, whatever its number", () => {
    const file = join(tmp(), "daemon.log");
    writeFileSync(file, "new run\n");
    writeFileSync(`${file}.2`, "o".repeat(2000));
    writeFileSync(`${file}.3`, "o".repeat(10));
    new LogCap(file, { maxBytes: 10_000, checkEveryBytes: 1, maxKeptBytes: 1000 }).wrote(1);
    expect(size(`${file}.2`)).toBe(2000);
    expect(existsSync(`${file}.3`)).toBe(false);
  });

  test("by default a part cut at the cap leaves the earlier runs in place (budget: twice the cap)", () => {
    const file = join(tmp(), "daemon.log");
    for (let n = 1; n <= 4; n++) writeFileSync(`${file}.${n}`, `run ${n}`);
    writeFileSync(file, "y".repeat(101));
    new LogCap(file, { maxBytes: 100, checkEveryBytes: 1 }).wrote(1);
    expect(size(`${file}.1`)).toBe(101);
    for (let n = 2; n <= 5; n++) expect(readFileSync(`${file}.${n}`, "utf8")).toBe(`run ${n - 1}`);
  });

  test("a link among the kept parts is removed, never followed or kept", () => {
    const d = tmp();
    const file = join(d, "daemon.log");
    const victim = join(d, "victim.txt");
    writeFileSync(victim, "untouched");
    symlinkSync(victim, `${file}.5`);
    symlinkSync(victim, `${file}.2`);
    writeFileSync(file, "y".repeat(50));
    new LogCap(file, { maxBytes: 40, checkEveryBytes: 1 }).wrote(1);
    expect(readFileSync(victim, "utf8")).toBe("untouched");
    for (let n = 2; n <= 6; n++) expect(lstatSync(`${file}.${n}`, { throwIfNoEntry: false })).toBeUndefined();
    expect(readFileSync(`${file}.1`, "utf8")).toBe("y".repeat(50));
  });

  test("a link where the kept part goes is replaced, never written through", () => {
    const d = tmp();
    const file = join(d, "daemon.log");
    const victim = join(d, "victim.txt");
    writeFileSync(victim, "keep me");
    symlinkSync(victim, `${file}.1`);
    writeFileSync(file, "x".repeat(2000));
    new LogCap(file, { maxBytes: 1000, checkEveryBytes: 1 }).wrote(1);
    expect(readFileSync(victim, "utf8")).toBe("keep me");
    expect(lstatSync(`${file}.1`).isSymbolicLink()).toBe(false);
    expect(statSync(file).size).toBe(0);
  });

  test("a link where the log should be is left alone", () => {
    const d = tmp();
    const victim = join(d, "victim.txt");
    writeFileSync(victim, "x".repeat(2000));
    symlinkSync(victim, join(d, "daemon.log"));
    new LogCap(join(d, "daemon.log"), { maxBytes: 1000, checkEveryBytes: 1 }).wrote(1);
    expect(statSync(victim).size).toBe(2000);
  });

  test("when the kept part cannot be written the log is still emptied, and a later cut works", () => {
    const d = tmp();
    const file = join(d, "daemon.log");
    mkdirSync(`${file}.1`); // a directory in the way: the copy fails
    writeFileSync(join(`${file}.1`, "inside"), "x");
    writeFileSync(file, "x".repeat(2000));
    const cap = new LogCap(file, { maxBytes: 1000, checkEveryBytes: 1 });
    expect(() => cap.wrote(1)).not.toThrow();
    expect(size(file)).toBe(0);
    writeFileSync(file, "y".repeat(2000));
    cap.wrote(1);
    expect(size(file)).toBe(0);
  });

  test("with its open handle: only that handle is emptied, never another file put at the path", () => {
    const d = tmp();
    const file = join(d, "daemon.log");
    writeFileSync(file, "x".repeat(2000));
    const fd = openSync(file, "a");
    try {
      const cap = new LogCap(file, { maxBytes: 1000, checkEveryBytes: 1, fd });
      cap.wrote(1);
      expect(size(file)).toBe(0);
      // Someone replaces the path with another large file: it is not ours to empty.
      const other = join(d, "other.log");
      writeFileSync(other, "y".repeat(2000));
      renameSync(file, join(d, "moved.log"));
      renameSync(other, file);
      writeSync(fd, "z".repeat(3000)); // our handle's file (now moved.log) grows past the cap too
      rmSync(`${file}.1`, { force: true });
      cap.wrote(1);
      expect(size(file)).toBe(2000);
      // ...and while the path is not our handle, nothing is cut or copied at all.
      expect(size(join(d, "moved.log"))).toBe(3000);
      expect(lstatSync(`${file}.1`, { throwIfNoEntry: false })).toBeUndefined();
    } finally {
      closeSync(fd);
    }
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

test("a route that throws: the error is logged through console (so redacted) and the caller gets no detail", async () => {
  const { requestFailed } = await import("./index.js");
  const lines: string[] = [];
  restores.push(installLogGuard({ out: () => {}, err: (l) => lines.push(l) }));
  const key = "sk-ant-test-" + "T".repeat(24);
  // The real wiring: a Bun server with this as its error handler and a route that throws.
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    error: requestFailed,
    fetch: () => {
      throw new Error(`upstream said 401 for ${key}`);
    },
  });
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/`);
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("internal error");
    expect(lines.join("\n")).toContain("[daemon] request failed:");
    expect(lines.join("\n")).not.toContain(key);
  } finally {
    await server.stop(true);
  }
});

describe("a registered value in its other printed forms", () => {
  const lines = ["first-line-of-secret-AAA111", "second-line-of-secret-BBB222", "third-line-CCC333"];

  test("several lines inside an object, an error property, with CRLF or indented", () => {
    const multi = lines.join("\n");
    registerSecret(multi);
    const out: string[] = [];
    const restore = installLogGuard({ out: (l) => out.push(l), err: (l) => out.push(l) });
    try {
      console.log("cfg", { env: { SERVICE_ACCOUNT: multi } });
      console.error("failed:", Object.assign(new Error("spawn failed"), { spawnargs: ["--key", multi] }));
      console.log("crlf " + lines.join("\r\n"));
      console.log("indented\n    " + lines.join("\n    "));
    } finally {
      restore();
    }
    const all = out.join("\n");
    expect(all).toContain("SERVICE_ACCOUNT");
    for (const line of lines) expect(all).not.toContain(line.slice(0, 12));
  });

  test("quotes and backslashes inside the value, however the inspector quotes it", () => {
    const parts = ["Qf7Qf7Qf7", "Wm3Wm3Wm3", "Zk9Zk9Zk9", "Hd5Hd5Hd5"];
    const [a, b, c, d] = parts;
    const twoQuotes = `${a}\\${b}"${c}'${d}`;
    const everyQuote = `${a}'${b}"${c}\`${d}`;
    for (const value of [twoQuotes, everyQuote, `${twoQuotes}\n${everyQuote}`]) {
      _clearRegisteredSecrets();
      registerSecret(value);
      const out: string[] = [];
      const restore = installLogGuard({ out: (l) => out.push(l), err: (l) => out.push(l) });
      try {
        console.log("cfg", { note: value });
        console.log("list", [value]);
        console.log("json", JSON.stringify({ note: value }));
        console.log("plain", value);
      } finally {
        restore();
      }
      expect(out).toHaveLength(4);
      for (const part of parts) expect(out.join("\n")).not.toContain(part);
    }
  });

  test("URL-encoded with lower-case hex, and JSON that escapes the slash", () => {
    const secret = "abc/def+ghi=jkl/mno123";
    registerSecret(secret);
    expect(redact("x " + encodeURIComponent(secret).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()))).toBe("x " + REDACTED);
    expect(redact("x " + secret.replaceAll("/", "\\/"))).toBe("x " + REDACTED);
  });

  test("a remote value too long to be a token is not kept (the registry stays bounded)", () => {
    const huge = "a1".repeat(20_000);
    registerSecret(huge, { remote: true });
    expect(redact("x " + huge)).toBe("x " + huge);
    const fits = "b2".repeat(2048); // exactly 4 KB: still a token
    registerSecret(fits, { remote: true });
    expect(redact("x " + fits)).toBe("x " + REDACTED);
  });

  test("a registered key block does not switch off the rule for another, unregistered key block", () => {
    const block = (fill: string): string => [pemLine("BEGIN"), fill.repeat(64), fill.repeat(64), fill.repeat(20), pemLine("END")].join("\n");
    registerSecret(block("Q7"));
    const other = block("z9");
    expect(redact("bad key " + other + " after")).toBe("bad key " + REDACTED + " after");
    // and the registered one, printed line by line with other indentation, is still removed
    expect(redact("  " + block("Q7").split("\n").join("\r\n  "))).not.toContain("Q7Q7");
  });

  test("a registered single-line value that contains a key block is still removed whole", () => {
    const value = JSON.stringify({ project: "acme-prod-1234", private_key: [pemLine("BEGIN"), "Kk3".repeat(40), pemLine("END")].join("\n"), seed: "seed-Xy7Xy7Xy7Xy7Xy7" });
    registerSecret(value);
    expect(redact("invalid credentials: " + value)).toBe("invalid credentials: " + REDACTED);
    const around = "prefix-part-Pp1Pp1Pp1 " + [pemLine("BEGIN"), "Mm5".repeat(30), pemLine("END")].join("\n") + " suffix-part-Ss2Ss2Ss2";
    registerSecret(around);
    expect(redact("got " + around)).toBe("got " + REDACTED);
  });

  test("the cut reads far enough ahead for the longest registered value", () => {
    const long = "long-registered-value-" + "Lv6 ".repeat(1900); // about 7.5 KB, with spaces: no shape covers it
    registerSecret(long);
    for (let before = MAX_LINE_CHARS - 7000; before < MAX_LINE_CHARS; before += 97) {
      expect(redact("a".repeat(before) + " " + long + " tail")).not.toContain("Lv6 Lv6");
    }
  });

  test("a registered value whose own lines are CRLF-ended and indented is matched line by line", () => {
    registerSecret("  first-part-of-it-AAA111\r\n\t second-part-of-it-BBB222  \r\n");
    expect(redact("a first-part-of-it-AAA111 b")).toBe("a " + REDACTED + " b");
    expect(redact("a second-part-of-it-BBB222 b")).toBe("a " + REDACTED + " b");
  });

  test("only the first 200 lines of one value are registered on their own", () => {
    const many = Array.from({ length: 300 }, (_, i) => `line-number-${String(i).padStart(4, "0")}-x`);
    registerSecret(many.join("\n"));
    expect(redact("see " + many[199])).toBe("see " + REDACTED);
    expect(redact("see " + many[200])).toBe("see " + many[200]);
    expect(redact("all " + many.join("\n"))).toBe("all " + REDACTED);
  });
});

describe("registered values and shape rules do not depend on each other's order", () => {
  const pw = "hunter2pwQq7Qq7";

  test("an ordinary connector value that is a rule's anchor does not switch the rule off", () => {
    for (const v of ["postgres", "password", "client_secret", "X-API-Key", "Authorization", "access_token", "mongodb+srv"]) registerSecret(v);
    for (const text of [
      `connect ECONNREFUSED postgres://postgres:${pw}@db.internal:5432/app (password=${pw})`,
      `client_secret=${pw}`,
      `X-API-Key: ${pw}`,
      `Authorization: Custom ${pw}`,
      `{"access_token":"${pw}"}`,
      `mongodb+srv://admin:${pw}@host.example.test/db`,
    ]) {
      expect(redact(text)).not.toContain(pw);
    }
    expect(redact(`see postgres://postgres:${pw}@db.internal:5432/app`)).toBe("see [redacted]://[redacted]@db.internal:5432/app");
  });

  test("a registered part of a token, a cookie or a header value does not leave the rest of it", () => {
    const token = "sk-ant-test-" + "Wq5".repeat(12);
    registerSecret(token.slice(14, 26));
    expect(redact("key " + token + " end")).toBe("key [redacted] end");
    registerSecret("sid=abcd1234efgh");
    expect(redact(`Cookie: sid=abcd1234efgh; csrf=${pw}`)).not.toContain(pw);
    registerSecret("registered-header-value-1");
    expect(redact(`Authorization: registered-header-value-1, extra ${pw}`)).not.toContain(pw);
    registerSecret("api_key:\nsome: yaml-value-here");
    expect(redact(`api_key: ${pw}`)).not.toContain(pw);
  });

  test("a registered key block pasted with a quote or a name in front leaves other key blocks to their rule", () => {
    const block = (fill: string): string => [pemLine("BEGIN"), fill.repeat(64), fill.repeat(30), pemLine("END")].join("\n");
    registerSecret('"' + block("Q7") + '"');
    registerSecret("KEY=" + block("R8"));
    registerSecret("PRIVATE KEY");
    const other = block("z9");
    expect(redact("bad key file " + JSON.stringify({ private_key: other }))).not.toContain("z9z9");
    expect(redact("PRIVATE_KEY=" + other)).not.toContain("z9z9");
    expect(redact("plain\n" + other + "\nafter")).not.toContain("z9z9");
  });

  test("marks that overlap or touch become one [redacted]; text between separate marks is kept", () => {
    registerSecret("overlap-one-AAAA");
    registerSecret("AAAA-two-overlap");
    expect(redact("x overlap-one-AAAA-two-overlap y")).toBe("x [redacted] y");
    expect(redact("overlap-one-AAAA")).toBe("[redacted]");
    expect(redact("a overlap-one-AAAA b AAAA-two-overlap c")).toBe("a [redacted] b [redacted] c");
  });

  test("marks that only touch become one [redacted]", () => {
    registerSecret("touching-left-AA1");
    registerSecret("touching-right-BB2");
    expect(redact("x touching-left-AA1touching-right-BB2 y")).toBe("x [redacted] y");
    expect(redact("x touching-left-AA1touching-left-AA1 y")).toBe("x [redacted] y");
  });

  test("a value that overlaps itself is removed to the end of its last occurrence", () => {
    registerSecret("abababab");
    expect(redact("x " + "ab".repeat(7) + "a y")).toBe("x [redacted]a y"); // 15 chars: occurrences at 0..6 overlap
    expect(redact("x " + "ab".repeat(4) + "ab".slice(0, 1) + " y")).toBe("x [redacted]a y");
    registerSecret("xyzxyzxyzxyz");
    expect(redact("xyz".repeat(5))).toBe("[redacted]");
    expect(redact("xyz".repeat(5) + "xy")).toBe("[redacted]xy");
  });

  test("a long self-overlapping value in a long text of the same stuff costs a few steps, not one per hit", () => {
    registerSecret("a1".repeat(2000));
    // About 58,000 overlapping hits: one step each would spend the step budget (and remove the
    // trailing "a" with everything else); jumping from run to run takes about thirty.
    const text = "a1".repeat(60_000) + "a";
    expect(redact(text, text.length)).toBe("[redacted]a");
  });

  test("past its step budget the search removes the whole text, also a secret in front of the first hit", () => {
    registerSecret("stepstep-is-the-longer-one");
    registerSecret("ShortSecretZq7");
    const text = "user=ShortSecretZq7 then " + "stepstep-is-the-longer-one ".repeat(60_000);
    expect(redact(text, text.length)).toBe("[redacted]");
  });

  test("a cut whose wider reading alone runs out of steps shows nothing of a secret at the edge", () => {
    // Every piece of 8+ characters of a 50-character string: about 900 values that all hit, many
    // times each, inside the 4 KB the wider reading adds. The narrower reading has no hit at all.
    const base = "Qw3Er5Ty7Ui9Op1As2Df4Gh6Jk8Lz0Xc3Vb5Nm7Qa9Ws1Ed3Rf5";
    for (let from = 0; from + 8 <= base.length; from++) for (let to = from + 8; to <= base.length; to++) registerSecret(base.slice(from, to));
    registerSecret("ShortSecretZq7");
    for (let at = 1; at < 14; at++) {
      const cutText = "x".repeat(MAX_LINE_CHARS - at) + "ShortSecretZq7 " + (base + " ").repeat(80);
      expect(redact(cutText)).not.toContain("x" + "ShortSecretZq7".slice(0, at));
    }
  });

  test("a value with a lone surrogate is registered all the same", () => {
    const odd = "odd-value-\ud83d-Zq7mKpXv";
    expect(() => registerSecret(odd)).not.toThrow();
    expect(redact("x " + odd + " y")).toBe("x [redacted] y");
  });

  test("past its time budget the search gives the whole text up instead of stalling", () => {
    for (let i = 0; i < 5; i++) registerSecret(`budget-value-${i}-Zq7mKpXv`);
    let now = 0;
    _setClockForTests(() => (now += 200)); // every look at the clock is 200 ms later
    try {
      expect(redact("an ordinary line with nothing in it")).toBe("[redacted]");
    } finally {
      _setClockForTests();
    }
    expect(redact("an ordinary line with nothing in it")).toBe("an ordinary line with nothing in it");
  });

  test("a rule runs on through a registered value that holds a quote, a backslash or a line break", () => {
    const csrf = "Hh3Jj5Kk7Mm9Nn1P";
    for (const v of ['pa"ssZq7Xw9Lm2Kp4Rt6Y', "pa\\ssZq7Xw9Lm2Kp4Rt6Y", "pa'ssZq7Xw9Lm2Kp4Rt6Y"]) {
      registerSecret(v);
      expect(redact(`Cookie: sid=${v}; csrf=${csrf}`)).toBe("Cookie: [redacted]");
    }
  });

  test("a token glued to the end of a registered value is still a token", () => {
    const sk = "sk-" + "Wq5Lm2".repeat(5);
    registerSecret("production");
    registerSecret("prefix12");
    expect(redact("production" + sk)).toBe("[redacted]");
    expect(redact("prefix12Bearer " + "Tt4Uu5Vv6Ww7Xx8")).not.toContain("Tt4Uu5");
  });

  test("a header name right after an escaped line break (a string printed inside JSON)", () => {
    const sid = "Zq7Xw9Lm2Kp4Rt6YbV3nC8xD";
    expect(redact(JSON.stringify({ msg: `x\nCookie: sid=${sid}` }))).not.toContain(sid);
    expect(redact(JSON.stringify({ msg: `error\nAuthorization: ${sid}` }))).not.toContain(sid);
  });

  test("a text made of one registered value repeated stays fast", () => {
    registerSecret("abababab");
    const started = performance.now();
    expect(redact("ab".repeat(30_000))).toBe("[redacted]");
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

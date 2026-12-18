/**
 * MF-05 T2.1b — TokenStore unit tests.
 *
 * TDD: tests written FIRST (RED), then minimal impl to go GREEN.
 *
 * Uses mkdtempSync per test — no shared state between tests.
 */
import { test, expect } from "bun:test";
import { tmpdir } from "node:os";
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { statSync } from "node:fs";
import { TokenStore } from "./token-store.js";

// ─── Test 1: mints a 0o600 token file on first construction ──────────────────

test("T2.1b-1: first construction mints an auth-token file with 0o600 perms and token length ≥ 32", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-tok-"));
  const ts = new TokenStore(dir);

  const tokenPath = join(dir, "auth-token");
  const stat = statSync(tokenPath);
  // unix perm bits only
  expect(stat.mode & 0o777).toBe(0o600);

  const tok = ts.token();
  expect(typeof tok).toBe("string");
  expect(tok.length).toBeGreaterThanOrEqual(32);
});

// ─── Test 2: second construction reuses the SAME token ───────────────────────

test("T2.1b-2: second TokenStore on the same dir returns the same token (not re-minted)", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-tok-"));
  const ts1 = new TokenStore(dir);
  const first = ts1.token();

  const ts2 = new TokenStore(dir);
  const second = ts2.token();

  expect(second).toBe(first);
});

// ─── Test 3: verify() accepts "Bearer <minted>" ───────────────────────────────

test("T2.1b-3: verify() accepts the correctly-prefixed minted token", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-tok-"));
  const ts = new TokenStore(dir);
  expect(ts.verify(`Bearer ${ts.token()}`)).toBe(true);
});

// ─── Test 4: verify() rejects "Bearer <wrong>" ───────────────────────────────

test("T2.1b-4: verify() rejects Bearer with a wrong value", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-tok-"));
  const ts = new TokenStore(dir);
  expect(ts.verify("Bearer wrongtoken")).toBe(false);
});

// ─── Test 5: verify() rejects undefined ──────────────────────────────────────

test("T2.1b-5: verify() rejects undefined auth header", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-tok-"));
  const ts = new TokenStore(dir);
  expect(ts.verify(undefined)).toBe(false);
});

// ─── Test 6: verify() rejects null ───────────────────────────────────────────

test("T2.1b-6: verify() rejects null auth header", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-tok-"));
  const ts = new TokenStore(dir);
  expect(ts.verify(null)).toBe(false);
});

// ─── Test 7: verify() rejects bare token without "Bearer " scheme ─────────────

test("T2.1b-7: verify() rejects bare token without the Bearer scheme", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-tok-"));
  const ts = new TokenStore(dir);
  // Pass the raw token string with no prefix — must be rejected
  expect(ts.verify(ts.token())).toBe(false);
});

// ─── Step-1 timing-safe additions ────────────────────────────────────────────
// These tests cover the new verifyToken() method (WS subprotocol path — bare
// token, no "Bearer " prefix) and the updated timing-safe verify() internals.

test("step1-ts-1: verify('Bearer <correct>') → true (timing-safe path)", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-ts-"));
  const ts = new TokenStore(dir);
  expect(ts.verify(`Bearer ${ts.token()}`)).toBe(true);
});

test("step1-ts-2: verify('Bearer <wrong-same-length>') → false (timing-safe path)", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-ts-"));
  const ts = new TokenStore(dir);
  // The minted token is 64 hex chars; craft a wrong token of the same length
  const wrong = "a".repeat(64);
  expect(ts.verify(`Bearer ${wrong}`)).toBe(false);
});

test("step1-ts-3: verify('Bearer <wrong-different-length>') → false", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-ts-"));
  const ts = new TokenStore(dir);
  expect(ts.verify("Bearer tooshort")).toBe(false);
});

test("step1-ts-4: verify(undefined) → false (timing-safe path)", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-ts-"));
  const ts = new TokenStore(dir);
  expect(ts.verify(undefined)).toBe(false);
});

test("step1-ts-5: verifyToken('<correct>') → true (WS subprotocol path)", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-ts-"));
  const ts = new TokenStore(dir);
  expect(ts.verifyToken(ts.token())).toBe(true);
});

test("step1-ts-6: verifyToken('<wrong>') → false (WS subprotocol path)", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-ts-"));
  const ts = new TokenStore(dir);
  expect(ts.verifyToken("deadbeef")).toBe(false);
});

test("step1-ts-7: verifyToken(undefined) → false (WS subprotocol path)", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-ts-"));
  const ts = new TokenStore(dir);
  expect(ts.verifyToken(undefined)).toBe(false);
});

test("verifyToken: the token in a subprotocol list is refused (the header must be the token alone)", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-ts-"));
  try {
    const ts = new TokenStore(dir);
    expect(ts.verifyToken(`${ts.token()}, other`)).toBe(false);
    expect(ts.verifyToken(`other, ${ts.token()}`)).toBe(false);
    expect(ts.verifyToken(`${ts.token()},other`)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verify: only the exact form 'Bearer <token>' passes (scheme case, spacing, lists, prefixes and extensions are refused)", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-ts-"));
  try {
    const ts = new TokenStore(dir);
    const t = ts.token();
    // A token of the same shape that is not the stored one, made at run time.
    let wrong = t;
    while (wrong === t) wrong = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
    expect({
      lowercaseScheme: ts.verify(`bearer ${t}`),
      doubleSpace: ts.verify(`Bearer  ${t}`),
      wrongThenRight: ts.verify(`Bearer ${wrong}, Bearer ${t}`),
      rightThenWrong: ts.verify(`Bearer ${t}, Bearer ${wrong}`),
      extended: ts.verify(`Bearer ${t}x`),
      shortened: ts.verify(`Bearer ${t.slice(0, -1)}`),
      prefixAlone: ts.verifyToken(t.slice(0, 8)),
    }).toEqual({
      lowercaseScheme: false,
      doubleSpace: false,
      wrongThenRight: false,
      rightThenWrong: false,
      extended: false,
      shortened: false,
      prefixAlone: false,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a link put at the token path is never followed: no token is written through it", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-tok-"));
  const elsewhere = mkdtempSync(join(tmpdir(), "mf05-tok-target-"));
  try {
    const target = join(elsewhere, "written-through");
    symlinkSync(target, join(dir, "auth-token")); // dangling: the check-then-write version wrote the token to `target`
    expect(() => new TokenStore(dir)).toThrow();
    expect(existsSync(target)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  }
});

test("an empty token file matches no token, not an empty one", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf05-tok-"));
  try {
    writeFileSync(join(dir, "auth-token"), "", { mode: 0o600 });
    const store = new TokenStore(dir);
    expect(store.verify("Bearer ")).toBe(false);
    expect(store.verifyToken("")).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

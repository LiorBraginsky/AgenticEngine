/**
 * ChatGPT token source: fresh token used as is; one refresh per process; the record re-read
 * under the lock; written before use; a failed write ends with an error, never with the token.
 */
import { test, expect, describe, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createChatGPTTokenSource } from "./token-source.js";
import { encodeRecord, decodeRecord, type ChatGPTRecord } from "./record.js";
import type { KeychainItem } from "./oauth-item-store.js";
import type { TokenResult } from "./token-endpoint.js";
import { chatgptLockPath } from "./file-lock.js";

const NOW = 1_800_000_000_000;

function rec(over: Partial<ChatGPTRecord> = {}): ChatGPTRecord {
  return {
    issuedClientId: "oaiapp_test",
    sub: "user-1",
    scopes: ["openid", "chatgpt.tokens.use.direct"],
    idToken: "id.test",
    access: "access-old",
    accessExpiresAt: NOW - 1,
    refresh: "refresh-old",
    savedAt: NOW - 3_600_000,
    ...over,
  };
}

/** In-memory Keychain item; `failWrite` makes the next write fail. */
function memItem(initial: ChatGPTRecord | null) {
  let value: string | null = initial ? encodeRecord(initial) : null;
  const writes: ChatGPTRecord[] = [];
  const state = { failWrite: false };
  const item: KeychainItem = {
    read: () => (value === null ? { ok: false, reason: "missing" } : { ok: true, value }),
    write: (v) => {
      if (state.failWrite) return Promise.resolve({ ok: false, detail: "nope" });
      value = v;
      writes.push(decodeRecord(v)!);
      return Promise.resolve({ ok: true });
    },
  };
  return { item, writes, state, set: (r: ChatGPTRecord) => void (value = encodeRecord(r)) };
}

const okTokens = (n: number): TokenResult => ({
  ok: true,
  tokens: { access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: 3600 },
});

let dirs: string[] = [];
function lockPath(): string {
  const d = mkdtempSync(join(tmpdir(), "chatgpt-lock-"));
  dirs.push(d);
  return chatgptLockPath(d);
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe("token source", () => {
  test("no record → not signed in, nothing refreshed", async () => {
    let calls = 0;
    const src = createChatGPTTokenSource({ item: memItem(null).item, lockPath: lockPath(), now: () => NOW, refresh: () => (calls++, Promise.resolve(okTokens(1))) });
    expect(await src()).toEqual({ ok: false, detail: expect.stringContaining("chatgpt-sign-in") });
    expect(calls).toBe(0);
  });

  test("fresh access token is used without a refresh", async () => {
    let calls = 0;
    const m = memItem(rec({ access: "access-fresh", accessExpiresAt: NOW + 10 * 60_000 }));
    const src = createChatGPTTokenSource({ item: m.item, lockPath: lockPath(), now: () => NOW, refresh: () => (calls++, Promise.resolve(okTokens(1))) });
    expect(await src()).toEqual({ ok: true, token: "access-fresh" });
    expect(calls).toBe(0);
  });

  test("stale token: refresh, write the rotated record, then use it", async () => {
    const m = memItem(rec());
    const order: string[] = [];
    const item: KeychainItem = { read: m.item.read, write: async (v) => (order.push("write"), m.item.write(v)) };
    const src = createChatGPTTokenSource({ item, lockPath: lockPath(), now: () => NOW, refresh: async () => (order.push("refresh"), okTokens(1)) });
    const r = await src();
    order.push("use");
    expect(r).toEqual({ ok: true, token: "access-1" });
    expect(order).toEqual(["refresh", "write", "use"]);
    expect(m.writes[0]).toMatchObject({ access: "access-1", refresh: "refresh-1", accessExpiresAt: NOW + 3_600_000, issuedClientId: "oaiapp_test" });
  });

  test("refresh ok but the Keychain write fails → error, the new token is NOT used", async () => {
    const m = memItem(rec());
    m.state.failWrite = true;
    const src = createChatGPTTokenSource({ item: m.item, lockPath: lockPath(), now: () => NOW, refresh: () => Promise.resolve(okTokens(1)) });
    const r = await src();
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("access-1");
    expect(JSON.stringify(r)).not.toContain("refresh-1");
  });

  test("two concurrent callers in one process share ONE refresh", async () => {
    const m = memItem(rec());
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const src = createChatGPTTokenSource({
      item: m.item,
      lockPath: lockPath(),
      now: () => NOW,
      refresh: async () => {
        calls++;
        await gate;
        return okTokens(calls);
      },
    });
    const a = src();
    const b = src();
    release();
    expect(await a).toEqual({ ok: true, token: "access-1" });
    expect(await b).toEqual({ ok: true, token: "access-1" });
    expect(calls).toBe(1);
  });

  test("record rotated by another process while waiting for the lock → re-read, no second refresh", async () => {
    const m = memItem(rec());
    let calls = 0;
    const src = createChatGPTTokenSource({
      item: m.item,
      lockPath: lockPath(),
      now: () => NOW,
      // The "other process" rotates the record between our first read and our lock.
      acquire: async () => {
        m.set(rec({ access: "access-other", refresh: "refresh-other", accessExpiresAt: NOW + 3_600_000 }));
        return () => {};
      },
      refresh: () => (calls++, Promise.resolve(okTokens(9))),
    });
    expect(await src()).toEqual({ ok: true, token: "access-other" });
    expect(calls).toBe(0);
    expect(m.writes).toHaveLength(0);
  });

  test("lock busy past the wait → error, no refresh (the spent token is not raced)", async () => {
    let calls = 0;
    const src = createChatGPTTokenSource({
      item: memItem(rec()).item,
      lockPath: lockPath(),
      now: () => NOW,
      acquire: () => Promise.resolve(null),
      refresh: () => (calls++, Promise.resolve(okTokens(1))),
    });
    const r = await src();
    expect(r.ok).toBe(false);
    expect(calls).toBe(0);
  });

  test("refresh refused → sign in again, record left for the next sign-in to replace", async () => {
    const m = memItem(rec());
    const src = createChatGPTTokenSource({
      item: m.item,
      lockPath: lockPath(),
      now: () => NOW,
      refresh: () => Promise.resolve({ ok: false, signInAgain: true, detail: "ChatGPT sign-in expired; run chatgpt-sign-in again" }),
    });
    expect(await src()).toEqual({ ok: false, detail: expect.stringContaining("chatgpt-sign-in") });
    expect(m.writes).toHaveLength(0);
  });

  test("a corrupt stored value counts as signed out", async () => {
    const item: KeychainItem = { read: () => ({ ok: true, value: "not-a-record" }), write: () => Promise.resolve({ ok: true }) };
    const src = createChatGPTTokenSource({ item, lockPath: lockPath(), now: () => NOW, refresh: () => Promise.resolve(okTokens(1)) });
    expect(await src()).toEqual({ ok: false, detail: expect.stringContaining("not signed in") });
  });
});

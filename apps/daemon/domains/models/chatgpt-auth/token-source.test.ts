import { test, expect, describe, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createChatGPTTokenSource } from "./token-source.js";
import { encodeRecord, decodeRecord, type ChatGPTRecord } from "./record.js";
import { KEYCHAIN_NOT_READABLE, type KeychainItem } from "./oauth-item-store.js";
import type { TokenResult } from "./token-endpoint.js";
import { chatgptLockPath } from "./file-lock.js";

const NOW = 1_800_000_000_000;

function rec(over: Partial<ChatGPTRecord> = {}): ChatGPTRecord {
  return {
    issuedClientId: "oaiapp_test",
    sub: "user-1",
    scopes: ["openid", "chatgpt.tokens.use.direct"],
    access: "access-old",
    accessExpiresAt: NOW - 1,
    refresh: "refresh-old",
    savedAt: NOW - 3_600_000,
    ...over,
  };
}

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
  return chatgptLockPath("test", d);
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
      acquire: async () => {
        m.set(rec({ access: "access-other", refresh: "refresh-other", accessExpiresAt: NOW + 3_600_000 }));
        return { stillHeld: () => true, release: () => {} };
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

  test("two token sources (two processes) on one lock path and one item → ONE refresh", async () => {
    const m = memItem(rec());
    const path = lockPath();
    let calls = 0;
    const refresh = async (r: ChatGPTRecord) => {
      calls++;
      expect(r.refresh).toBe("refresh-old");
      await new Promise((res) => setTimeout(res, 20));
      return okTokens(calls);
    };
    const a = createChatGPTTokenSource({ item: m.item, lockPath: path, now: () => NOW, refresh });
    const b = createChatGPTTokenSource({ item: m.item, lockPath: path, now: () => NOW, refresh });
    const [ra, rb] = await Promise.all([a(), b()]);
    expect(ra).toEqual({ ok: true, token: "access-1" });
    expect(rb).toEqual({ ok: true, token: "access-1" });
    expect(calls).toBe(1);
  });

  test("a failed renewal does not stick: the next call tries again", async () => {
    const m = memItem(rec());
    let calls = 0;
    const src = createChatGPTTokenSource({
      item: m.item,
      lockPath: lockPath(),
      now: () => NOW,
      refresh: () => (++calls === 1 ? Promise.reject(new Error("boom")) : Promise.resolve(okTokens(calls))),
    });
    await expect(src()).rejects.toThrow("boom");
    expect(await src()).toEqual({ ok: true, token: "access-2" });
  });

  test("lock taken over before the request → no refresh (fencing)", async () => {
    let calls = 0;
    const src = createChatGPTTokenSource({
      item: memItem(rec()).item,
      lockPath: lockPath(),
      now: () => NOW,
      acquire: () => Promise.resolve({ stillHeld: () => false, release: () => {} }),
      refresh: () => (calls++, Promise.resolve(okTokens(1))),
    });
    expect((await src()).ok).toBe(false);
    expect(calls).toBe(0);
  });

  test("a new sign-in lands during our refresh → ours is not written over it (compare-and-swap)", async () => {
    const m = memItem(rec());
    const signedIn = rec({ sub: "user-1", access: "access-signin", refresh: "refresh-signin", accessExpiresAt: NOW + 3_600_000 });
    const src = createChatGPTTokenSource({
      item: m.item,
      lockPath: lockPath(),
      now: () => NOW,
      refresh: async () => {
        m.set(signedIn);
        return okTokens(1);
      },
    });
    expect(await src()).toEqual({ ok: true, token: "access-signin" });
    expect(m.writes).toHaveLength(0);
  });

  test("a caller that aborts returns at once; the shared refresh still finishes for others", async () => {
    const m = memItem(rec());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const src = createChatGPTTokenSource({ item: m.item, lockPath: lockPath(), now: () => NOW, refresh: async () => (await gate, okTokens(1)) });
    const ac = new AbortController();
    const aborting = src(ac.signal);
    const waiting = src();
    ac.abort();
    expect(await aborting).toEqual({ ok: false, detail: expect.stringContaining("cancelled") });
    release();
    expect(await waiting).toEqual({ ok: true, token: "access-1" });
    expect(m.writes).toHaveLength(1);
  });

  test("a fresh token is served from memory: the Keychain is not read on every turn", async () => {
    const m = memItem(rec({ access: "access-fresh", accessExpiresAt: NOW + 10 * 60_000 }));
    let reads = 0;
    const item: KeychainItem = { read: () => (reads++, m.item.read()), write: m.item.write };
    const src = createChatGPTTokenSource({ item, lockPath: lockPath(), now: () => NOW, refresh: () => Promise.resolve(okTokens(1)) });
    await src();
    await src();
    await src();
    expect(reads).toBe(1);
  });

  test("a re-read hiccup under a held lock does not throw the rotated tokens away", async () => {
    const m = memItem(rec());
    let reads = 0;
    const item: KeychainItem = {
      read: () => (++reads === 3 ? { ok: false, reason: "unreadable" } : m.item.read()),
      write: m.item.write,
    };
    const src = createChatGPTTokenSource({ item, lockPath: lockPath(), now: () => NOW, refresh: () => Promise.resolve(okTokens(1)) });
    expect(await src()).toEqual({ ok: true, token: "access-1" });
    expect(m.writes).toHaveLength(1);
  });

  test("both re-reads fail under a held lock → the rotated record is still written", async () => {
    const m = memItem(rec());
    let reads = 0;
    const item: KeychainItem = {
      read: () => (++reads === 3 || reads === 4 ? { ok: false, reason: "unreadable" } : m.item.read()),
      write: m.item.write,
    };
    const src = createChatGPTTokenSource({ item, lockPath: lockPath(), now: () => NOW, refresh: () => Promise.resolve(okTokens(1)) });
    expect(await src()).toEqual({ ok: true, token: "access-1" });
    expect(reads).toBe(4);
    expect(m.writes).toHaveLength(1);
  });

  test("re-read fails and the lock was lost → busy, nothing written", async () => {
    const m = memItem(rec());
    let reads = 0;
    let held = true;
    const item: KeychainItem = { read: () => (++reads === 3 ? { ok: false, reason: "unreadable" } : m.item.read()), write: m.item.write };
    const src = createChatGPTTokenSource({
      item,
      lockPath: lockPath(),
      now: () => NOW,
      acquire: () => Promise.resolve({ stillHeld: () => held, release: () => {} }),
      refresh: async () => ((held = false), okTokens(1)),
    });
    expect(await src()).toEqual({ ok: false, detail: expect.stringContaining("another process") });
    expect(m.writes).toHaveLength(0);
  });

  test("record removed by hand during the refresh → not written back", async () => {
    const m = memItem(rec());
    let reads = 0;
    const item: KeychainItem = { read: () => (++reads >= 3 ? { ok: false, reason: "missing" } : m.item.read()), write: m.item.write };
    const src = createChatGPTTokenSource({ item, lockPath: lockPath(), now: () => NOW, refresh: () => Promise.resolve(okTokens(1)) });
    expect(await src()).toEqual({ ok: false, detail: expect.stringContaining("not signed in") });
    expect(m.writes).toHaveLength(0);
  });

  test("the in-memory record is re-read after a minute (an account switch reaches the daemon)", async () => {
    const m = memItem(rec({ access: "access-a", accessExpiresAt: NOW + 50 * 60_000 }));
    let t = NOW;
    const src = createChatGPTTokenSource({ item: m.item, lockPath: lockPath(), now: () => t, refresh: () => Promise.resolve(okTokens(1)) });
    expect(await src()).toEqual({ ok: true, token: "access-a" });
    m.set(rec({ sub: "user-2", access: "access-b", accessExpiresAt: NOW + 50 * 60_000 }));
    t = NOW + 30_000;
    expect(await src()).toEqual({ ok: true, token: "access-a" });
    t = NOW + 61_000;
    expect(await src()).toEqual({ ok: true, token: "access-b" });
  });

  test("the sign-in id stays through a renewal, changes with a new registration and is gone when signed out", async () => {
    let value: string | null = encodeRecord(rec());
    const item: KeychainItem = {
      read: () => (value === null ? { ok: false, reason: "missing" } : { ok: true, value }),
      write: (v) => ((value = v), Promise.resolve({ ok: true })),
    };
    let t = NOW;
    const src = createChatGPTTokenSource({ item, lockPath: lockPath(), now: () => t, refresh: () => Promise.resolve(okTokens(1)) });
    const first = src.signInId();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    await src();
    expect(src.signInId()).toBe(first);
    value = encodeRecord({ ...rec(), issuedClientId: "another-registration" });
    t += 61_000;
    expect(src.signInId()).toMatch(/^[0-9a-f]{64}$/);
    expect(src.signInId()).not.toBe(first);
    const registered = src.signInId();
    value = encodeRecord({ ...rec(), issuedClientId: "another-registration", sub: "user-2" });
    t += 61_000;
    expect(src.signInId()).not.toBe(registered);
    value = null;
    t += 61_000;
    expect(src.signInId()).toBeUndefined();
  });

  test("record replaced by something undecodable during the refresh → not written over", async () => {
    const m = memItem(rec());
    let reads = 0;
    let refreshes = 0;
    const item: KeychainItem = { read: () => (++reads >= 3 ? { ok: true, value: "not-a-record" } : m.item.read()), write: m.item.write };
    const src = createChatGPTTokenSource({ item, lockPath: lockPath(), now: () => NOW, refresh: () => (refreshes++, Promise.resolve(okTokens(1))) });
    expect(await src()).toEqual({ ok: false, detail: expect.stringContaining("not signed in") });
    expect(refreshes).toBe(1);
    expect(m.writes).toHaveLength(0);
  });

  test("a write the store refuses because the Keychain is unreadable reports the Keychain, not a lost sign-in", async () => {
    const m = memItem(rec());
    const item: KeychainItem = { read: m.item.read, write: () => Promise.resolve({ ok: false, detail: KEYCHAIN_NOT_READABLE }) };
    const src = createChatGPTTokenSource({ item, lockPath: lockPath(), now: () => NOW, refresh: () => Promise.resolve(okTokens(1)) });
    const r = await src();
    expect(r).toEqual({ ok: false, detail: expect.stringContaining("Keychain item is not readable") });
    expect(r).toEqual({ ok: false, detail: expect.stringContaining("chatgpt-sign-in") });
  });
});

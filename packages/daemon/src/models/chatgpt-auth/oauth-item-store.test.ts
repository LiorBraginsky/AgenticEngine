/**
 * The chunked Keychain item: a record longer than one `security -i` line is split over chunk
 * items; the header switches last, so a failed or partial write leaves the old record readable.
 */
import { test, expect } from "bun:test";
import { chunkedKeychainItem, CHUNK_CHARS } from "./oauth-item-store.js";
import type { KeychainGetFn } from "../../secrets/cloud-secrets.js";
import type { KeychainSetFn } from "../../secrets/secret-store.js";
import { securityAddLine, SECURITY_LINE_MAX } from "../../secrets/secret-store.js";

function fakeKeychain() {
  const items = new Map<string, string>();
  const state = { failAccount: null as string | null, writes: [] as string[], deny: false };
  const keychainGet: KeychainGetFn = (_s, account) => {
    if (state.deny) return { ok: false, reason: "acl_denied" };
    const v = items.get(account);
    return v === undefined ? { ok: false, reason: "missing" } : { ok: true, value: v };
  };
  const keychainSet: KeychainSetFn = (_s, account, value) => {
    state.writes.push(account);
    if (account === state.failAccount) return Promise.resolve({ ok: false, detail: "nope" });
    items.set(account, value);
    return Promise.resolve({ ok: true });
  };
  return { items, state, opts: { service: "test", keychainGet, keychainSet } };
}

const big = "x".repeat(CHUNK_CHARS * 2 + 17);

test("a value over one line round-trips through chunks, header written last", async () => {
  const k = fakeKeychain();
  const item = chunkedKeychainItem("REC", k.opts);
  expect(await item.write(big)).toEqual({ ok: true });
  expect(item.read()).toEqual({ ok: true, value: big });
  expect(k.state.writes.at(-1)).toBe("REC");
  for (const [, v] of k.items) expect(securityAddLine("agentic-engine", "REC_a15", v)).not.toBeNull();
});

test("nothing stored → missing", () => {
  expect(chunkedKeychainItem("REC", fakeKeychain().opts).read()).toEqual({ ok: false, reason: "missing" });
});

test("a write that fails half-way leaves the previous record readable", async () => {
  const k = fakeKeychain();
  const item = chunkedKeychainItem("REC", k.opts);
  await item.write("old-value");
  k.state.failAccount = "REC_b1"; // second chunk of the next write
  expect((await item.write(big)).ok).toBe(false);
  expect(item.read()).toEqual({ ok: true, value: "old-value" });
});

test("a chunk from another write (generation mismatch) is never stitched in", async () => {
  const k = fakeKeychain();
  const item = chunkedKeychainItem("REC", k.opts);
  await item.write(big);
  const header = k.items.get("REC")!;
  const bank = header.split(".")[2];
  k.items.set(`REC_${bank}1`, `ffffffffffffffff.${"y".repeat(10)}`);
  expect(item.read()).toEqual({ ok: false, reason: "unreadable" });
});

test("a damaged header is unreadable, not signed out", () => {
  const k = fakeKeychain();
  k.items.set("REC", "garbage");
  expect(chunkedKeychainItem("REC", k.opts).read()).toEqual({ ok: false, reason: "unreadable" });
});

test("security -i lines over the limit are refused, never sent truncated", () => {
  expect(securityAddLine("s", "a", "v".repeat(SECURITY_LINE_MAX))).toBeNull();
  expect(securityAddLine("s", "a", "v".repeat(100))).toContain("-w " + "v".repeat(100));
});

test("a header the Keychain refuses to read is never written over (it may point at either bank)", async () => {
  const k = fakeKeychain();
  const item = chunkedKeychainItem("REC", k.opts);
  await item.write("old-value");
  k.state.deny = true;
  const before = k.state.writes.length;
  expect((await item.write("new-value")).ok).toBe(false);
  expect(k.state.writes.length).toBe(before);
});

test("damaged header contents are repaired by the next write", async () => {
  const k = fakeKeychain();
  k.items.set("REC", "garbage");
  const item = chunkedKeychainItem("REC", k.opts);
  expect(await item.write("v")).toEqual({ ok: true });
  expect(item.read()).toEqual({ ok: true, value: "v" });
});

test("the bank comes from ONE header read: a refusal on a second read cannot redirect the write into the live bank", async () => {
  const k = fakeKeychain();
  await chunkedKeychainItem("REC", k.opts).write("old-value");
  const liveBank = k.items.get("REC")!.split(".")[2];
  const before = k.state.writes.length;
  // The 2nd header read BEFORE any chunk is written is refused (the old code read it twice).
  let headerReads = 0;
  const flaky: KeychainGetFn = (s, account) => {
    if (account === "REC" && ++headerReads === 2 && k.state.writes.length === before) return { ok: false, reason: "acl_denied" };
    return k.opts.keychainGet(s, account);
  };
  const flakyItem = chunkedKeychainItem("REC", { ...k.opts, keychainGet: flaky });
  expect(await flakyItem.write("new-value")).toEqual({ ok: true });
  const touched = k.state.writes.slice(before);
  expect(touched.some((a) => a.startsWith(`REC_${liveBank}`))).toBe(false);
  expect(chunkedKeychainItem("REC", k.opts).read()).toEqual({ ok: true, value: "new-value" });
});

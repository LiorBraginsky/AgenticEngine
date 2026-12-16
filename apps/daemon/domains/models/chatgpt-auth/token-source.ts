/**
 * The daemon's ChatGPT access-token source (spec S2c, "one writer, write before use").
 *
 *  - A fresh access token (more than a minute left) is used as is. The decoded record is kept
 *    in memory for up to a minute while its token is fresh, so most turns spawn no `security`.
 *  - Otherwise one refresh runs: one in-flight promise per process (brain and memory may both
 *    ask at once), then the cross-process lock, then the record is READ AGAIN under the lock
 *    (another process may have rotated it), refreshed if still stale, WRITTEN to the Keychain,
 *    and only then used. A failed write ends the turn: the old refresh token is already spent.
 *  - Fencing: if another process took the lock over (see file-lock.ts), stop before the
 *    refresh request and before the write. Right before the write the record is read once more
 *    and written only if it still holds the refresh token we spent (compare-and-swap), so a
 *    newer sign-in is never overwritten.
 *  - A caller's abort returns at once for that caller; the shared refresh goes on for others.
 *
 * Every `detail` is a fixed sentence: never a token and never a server body (chatgpt.ts shows
 * it to the user as is).
 */
import type { ChatGPTAccessToken } from "../adapters/chatgpt.js";
import { acquireLock, type Lock } from "./file-lock.js";
import { KEYCHAIN_NOT_READABLE, type KeychainItem } from "./oauth-item-store.js";
import { accessIsFresh, decodeRecord, encodeRecord, type ChatGPTRecord } from "./record.js";
import { postTokenGrant, refreshGrant, type TokenResult } from "./token-endpoint.js";
import { registerSecret } from "../../../src/log-guard.js";

const NOT_SIGNED_IN = "not signed in to ChatGPT; run chatgpt-sign-in";
const UNREADABLE = "ChatGPT sign-in could not be read from the Keychain";
const BUSY = "ChatGPT sign-in is being renewed by another process; try again";
const NOT_SAVED = "renewed ChatGPT sign-in could not be saved; run chatgpt-sign-in again";
const NOT_SAVED_LOCKED = "renewed ChatGPT sign-in could not be saved: the Keychain item is not readable; allow access in Keychain Access, then run chatgpt-sign-in again";
const CANCELLED = "request cancelled while the ChatGPT sign-in was renewed";

/**
 * Lock wait + the 10 s token request stay under the stall watch's 20 s first-byte limit, so a
 * slow renewal surfaces as its own error, not as "provider sent no response".
 */
export const DEFAULT_LOCK_WAIT_MS = 5_000;
const CACHE_MS = 60_000;

export interface TokenSourceDeps {
  item: KeychainItem;
  lockPath: string;
  /** The token request (tests inject a fake endpoint). */
  refresh?: (record: ChatGPTRecord) => Promise<TokenResult>;
  now?: () => number;
  /** How long to wait for another process's refresh. */
  lockWaitMs?: number;
  acquire?: typeof acquireLock;
}

type Access = Awaited<ReturnType<ChatGPTAccessToken>>;
type Loaded = { ok: true; record: ChatGPTRecord } | { ok: false; detail: string };

/** `shared` for this caller, or CANCELLED as soon as its signal aborts (the listener is removed either way). */
function orCancelled(shared: Promise<Access>, signal: AbortSignal): Promise<Access> {
  if (signal.aborted) return Promise.resolve({ ok: false, detail: CANCELLED });
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve({ ok: false, detail: CANCELLED });
    signal.addEventListener("abort", onAbort, { once: true });
    shared.then(
      (v) => (signal.removeEventListener("abort", onAbort), resolve(v)),
      (e: unknown) => (signal.removeEventListener("abort", onAbort), reject(e)),
    );
  });
}

export function createChatGPTTokenSource(deps: TokenSourceDeps): ChatGPTAccessToken {
  const now = deps.now ?? Date.now;
  // No caller signal: the refresh is shared by every waiting caller, so one caller's abort must
  // not cancel it. postTokenGrant has its own 10 s deadline.
  const refresh = deps.refresh ?? ((r: ChatGPTRecord) => postTokenGrant(refreshGrant(r.issuedClientId, r.refresh)));
  const acquire = deps.acquire ?? acquireLock;
  let inFlight: Promise<Access> | null = null;
  // Kept at most CACHE_MS, so a `chatgpt-sign-in --new-account` switch reaches a running daemon
  // within a minute.
  let cached: { record: ChatGPTRecord; at: number } | null = null;

  function load(): Loaded {
    const read = deps.item.read();
    if (!read.ok) return { ok: false, detail: read.reason === "missing" ? NOT_SIGNED_IN : UNREADABLE };
    const record = decodeRecord(read.value);
    return record ? { ok: true, record } : { ok: false, detail: NOT_SIGNED_IN };
  }

  function use(record: ChatGPTRecord): Access {
    cached = { record, at: now() };
    registerSecret(record.access, { remote: true });
    registerSecret(record.refresh, { remote: true });
    return { ok: true, token: record.access };
  }

  async function renewHeld(lock: Lock): Promise<Access> {
    const current = load(); // under the lock: another process may have rotated it
    if (!current.ok) return current;
    if (accessIsFresh(current.record, now())) return use(current.record);
    if (!lock.stillHeld()) return { ok: false, detail: BUSY };
    const r = await refresh(current.record);
    if (!r.ok) return { ok: false, detail: r.detail };
    const t = r.tokens;
    const next: ChatGPTRecord = {
      ...current.record,
      access: t.access_token,
      refresh: t.refresh_token,
      accessExpiresAt: now() + t.expires_in * 1000,
      ...(t.scope ? { scopes: t.scope.split(" ").filter(Boolean) } : {}),
      savedAt: now(),
    };
    // Under a held lock nobody else writes, so an UNREADABLE re-read is a Keychain hiccup, not
    // a conflict: try once more, then write anyway (the old refresh token is already spent).
    // A record that is now missing or undecodable was removed by hand: that removal stands.
    let before = load();
    if (!before.ok && before.detail === UNREADABLE && lock.stillHeld()) before = load();
    if (!before.ok && before.detail !== UNREADABLE) return before;
    const conflict = !lock.stillHeld() || (before.ok && before.record.refresh !== current.record.refresh);
    if (conflict) {
      // Someone else wrote meanwhile (took the lock over, or signed in anew): theirs stands.
      return before.ok && accessIsFresh(before.record, now()) ? use(before.record) : { ok: false, detail: BUSY };
    }
    const w = await deps.item.write(encodeRecord(next));
    if (!w.ok) return { ok: false, detail: w.detail === KEYCHAIN_NOT_READABLE ? NOT_SAVED_LOCKED : NOT_SAVED };
    return use(next);
  }

  async function renew(): Promise<Access> {
    let lock: Lock | null;
    try {
      lock = await acquire(deps.lockPath, { waitMs: deps.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS });
    } catch {
      return { ok: false, detail: BUSY };
    }
    if (!lock) return { ok: false, detail: BUSY };
    try {
      return await renewHeld(lock);
    } finally {
      lock.release();
    }
  }

  return async (signal) => {
    if (cached && now() - cached.at < CACHE_MS && accessIsFresh(cached.record, now())) return { ok: true, token: cached.record.access };
    cached = null;
    const first = load();
    if (!first.ok) return first;
    if (accessIsFresh(first.record, now())) return use(first.record);
    inFlight ??= renew().finally(() => {
      inFlight = null;
    });
    return signal ? orCancelled(inFlight, signal) : inFlight;
  };
}

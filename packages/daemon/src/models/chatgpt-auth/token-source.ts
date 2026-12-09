/**
 * The daemon's ChatGPT access-token source (spec S2c, "one writer, write before use").
 *
 *  - A fresh access token (more than a minute left) is used as stored.
 *  - Otherwise one refresh runs: one in-flight promise per process (brain and memory may both
 *    ask at once), then the cross-process lock, then the record is READ AGAIN under the lock
 *    (another process may have rotated it), refreshed if still stale, WRITTEN to the Keychain,
 *    and only then used. A failed write ends the turn: the old refresh token is already spent.
 *
 * Every `detail` is a fixed sentence: never a token and never a server body (chatgpt.ts shows
 * it to the user as is).
 */
import type { ChatGPTAccessToken } from "../adapters/chatgpt.js";
import { acquireLock, type Release } from "./file-lock.js";
import type { KeychainItem } from "./oauth-item-store.js";
import { accessIsFresh, decodeRecord, encodeRecord, type ChatGPTRecord } from "./record.js";
import { postTokenGrant, refreshGrant, type TokenResult } from "./token-endpoint.js";

const NOT_SIGNED_IN = "not signed in to ChatGPT; run chatgpt-sign-in";
const UNREADABLE = "ChatGPT sign-in could not be read from the Keychain";
const BUSY = "ChatGPT sign-in is being renewed by another process; try again";
const NOT_SAVED = "renewed ChatGPT sign-in could not be saved; run chatgpt-sign-in again";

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

export function createChatGPTTokenSource(deps: TokenSourceDeps): ChatGPTAccessToken {
  const now = deps.now ?? Date.now;
  // No caller signal: the refresh is shared by every waiting caller, so one caller's abort must
  // not cancel it. postTokenGrant has its own 10 s deadline.
  const refresh = deps.refresh ?? ((r: ChatGPTRecord) => postTokenGrant(refreshGrant(r.issuedClientId, r.refresh)));
  const acquire = deps.acquire ?? acquireLock;
  let inFlight: Promise<Access> | null = null;

  function load(): { ok: true; record: ChatGPTRecord } | { ok: false; detail: string } {
    const read = deps.item.read();
    if (!read.ok) return { ok: false, detail: read.reason === "missing" ? NOT_SIGNED_IN : UNREADABLE };
    const record = decodeRecord(read.value);
    return record ? { ok: true, record } : { ok: false, detail: NOT_SIGNED_IN };
  }

  async function renew(): Promise<Access> {
    let release: Release | null;
    try {
      release = await acquire(deps.lockPath, { waitMs: deps.lockWaitMs ?? 15_000 });
    } catch {
      return { ok: false, detail: BUSY };
    }
    if (!release) return { ok: false, detail: BUSY };
    try {
      const current = load(); // under the lock: another process may have rotated it
      if (!current.ok) return current;
      if (accessIsFresh(current.record, now())) return { ok: true, token: current.record.access };
      const r = await refresh(current.record);
      if (!r.ok) return { ok: false, detail: r.detail };
      const t = r.tokens;
      const next: ChatGPTRecord = {
        ...current.record,
        access: t.access_token,
        refresh: t.refresh_token,
        accessExpiresAt: now() + t.expires_in * 1000,
        ...(t.id_token ? { idToken: t.id_token } : {}),
        ...(t.scope ? { scopes: t.scope.split(" ").filter(Boolean) } : {}),
        savedAt: now(),
      };
      const w = await deps.item.write(encodeRecord(next));
      if (!w.ok) return { ok: false, detail: NOT_SAVED };
      return { ok: true, token: next.access };
    } finally {
      release();
    }
  }

  return async () => {
    const first = load();
    if (!first.ok) return first;
    if (accessIsFresh(first.record, now())) return { ok: true, token: first.record.access };
    inFlight ??= renew().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}

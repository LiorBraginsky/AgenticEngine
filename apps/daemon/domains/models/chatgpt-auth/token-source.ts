import { createHash } from "node:crypto";
import type { ChatGPTAccessToken } from "../adapters/chatgpt.js";
import { KEYCHAIN_NOT_READABLE, type KeychainItem } from "./oauth-item-store.js";
import { accessIsFresh, decodeRecord, encodeRecord, type ChatGPTRecord } from "./record.js";
import { postTokenGrant, refreshGrant, type TokenResult } from "./token-endpoint.js";
import { acquireLock, registerSecret, type Lock } from "@agentic/kernel";

const NOT_SIGNED_IN = "not signed in to ChatGPT; run chatgpt-sign-in";
const UNREADABLE = "ChatGPT sign-in could not be read from the Keychain";
const BUSY = "ChatGPT sign-in is being renewed by another process; try again";
const NOT_SAVED = "renewed ChatGPT sign-in could not be saved; run chatgpt-sign-in again";
const NOT_SAVED_LOCKED = "renewed ChatGPT sign-in could not be saved: the Keychain item is not readable; allow access in Keychain Access, then run chatgpt-sign-in again";
const CANCELLED = "request cancelled while the ChatGPT sign-in was renewed";

export const DEFAULT_LOCK_WAIT_MS = 5_000;
const CACHE_MS = 60_000;

export interface TokenSourceDeps {
  item: KeychainItem;
  lockPath: string;
  refresh?: (record: ChatGPTRecord) => Promise<TokenResult>;
  now?: () => number;
  lockWaitMs?: number;
  acquire?: typeof acquireLock;
}

export type ChatGPTTokenSource = ChatGPTAccessToken & { signInId: () => string | undefined };

type Access = Awaited<ReturnType<ChatGPTAccessToken>>;
type Loaded = { ok: true; record: ChatGPTRecord } | { ok: false; detail: string };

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

export function createChatGPTTokenSource(deps: TokenSourceDeps): ChatGPTTokenSource {
  const now = deps.now ?? Date.now;
  const refresh = deps.refresh ?? ((r: ChatGPTRecord) => postTokenGrant(refreshGrant(r.issuedClientId, r.refresh)));
  const acquire = deps.acquire ?? acquireLock;
  let inFlight: Promise<Access> | null = null;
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
    const current = load();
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
    let before = load();
    if (!before.ok && before.detail === UNREADABLE && lock.stillHeld()) before = load();
    if (!before.ok && before.detail !== UNREADABLE) return before;
    const conflict = !lock.stillHeld() || (before.ok && before.record.refresh !== current.record.refresh);
    if (conflict) {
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

  const usable = (): ChatGPTRecord | undefined =>
    cached && now() - cached.at < CACHE_MS && accessIsFresh(cached.record, now()) ? cached.record : undefined;

  function signInId(): string | undefined {
    let record = usable();
    if (record === undefined) {
      const loaded = load();
      if (!loaded.ok) return undefined;
      record = loaded.record;
      if (accessIsFresh(record, now())) use(record);
    }
    return createHash("sha256").update(JSON.stringify([record.issuedClientId, record.sub])).digest("hex");
  }

  const access: ChatGPTAccessToken = async (signal) => {
    const held = usable();
    if (held) return { ok: true, token: held.access };
    cached = null;
    const first = load();
    if (!first.ok) return first;
    if (accessIsFresh(first.record, now())) return use(first.record);
    inFlight ??= renew().finally(() => {
      inFlight = null;
    });
    return signal ? orCancelled(inFlight, signal) : inFlight;
  };
  return Object.assign(access, { signInId });
}

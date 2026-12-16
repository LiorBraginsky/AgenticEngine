/**
 * "Sign in with ChatGPT" for plan usage (Phase 2 S2c): OpenAI's flow for open-source and local
 * apps, as documented at developers.openai.com/siwc/token-sharing-open-source/sign-in
 * (checked 2026-12-09).
 *
 *  - First sign-in registers dynamically (`client_id=dynamic_agent_client`, `agent_name_hint`,
 *    `ext_agent_host_id`); the callback returns the per-account issued client id (`oaiapp_…`),
 *    which every later sign-in and refresh uses.
 *  - PKCE S256, `state`, OIDC `nonce`; redirect exactly `http://127.0.0.1:<port>/auth/callback`.
 *  - The ID token is verified against OpenAI's JWKS (issuer, audience = issued client id,
 *    exp and iat required) and its nonce; it is not stored. Without the plan scope nothing is stored.
 *  - The loopback listener serves ONE request on 127.0.0.1, then closes; 5-minute deadline.
 *    It runs only inside this CLI, never in the daemon.
 *
 * Nothing here logs a token, code or verifier.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import { acquireLock, serve, type Lock } from "@agentic/kernel";
import type { KeychainItem } from "./oauth-item-store.js";
import { PLAN_SCOPE, decodeRecord, encodeRecord, type ChatGPTRecord } from "./record.js";
import { AUTHORIZE_URL, AUTH_ISSUER, PLAN_RESOURCE, postTokenGrant } from "./token-endpoint.js";

export const AGENT_NAME = "Engine";
export const SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
export const CALLBACK_PATH = "/auth/callback";
export const SIGN_IN_DEADLINE_MS = 5 * 60_000;
const DYNAMIC_CLIENT = "dynamic_agent_client";

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export interface AuthorizeParams {
  redirectUri: string;
  hostId: string;
  state: string;
  nonce: string;
  challenge: string;
  /** Reauth: the account's issued client id. (No `id_token_hint`: the URL is printed and
   *  passed to `open`, so it carries only public values.) */
  returning?: { issuedClientId: string };
}

export function authorizeUrl(p: AuthorizeParams): string {
  const q = new URLSearchParams({
    client_id: p.returning?.issuedClientId ?? DYNAMIC_CLIENT,
    response_type: "code",
    redirect_uri: p.redirectUri,
    scope: SCOPES,
    resource: PLAN_RESOURCE,
    state: p.state,
    nonce: p.nonce,
    code_challenge_method: "S256",
    code_challenge: p.challenge,
    ext_agent_host_id: p.hostId,
  });
  if (!p.returning) q.set("agent_name_hint", AGENT_NAME);
  return `${AUTHORIZE_URL}?${q.toString()}`;
}

export type CallbackResult =
  | { ok: true; code: string; issuedClientId: string; scope?: string }
  | { ok: false; detail: string };

/** Check one callback query against the pending attempt. */
export function readCallback(params: URLSearchParams, expect: { state: string; issuedClientId?: string }): CallbackResult {
  if (params.get("state") !== expect.state) return { ok: false, detail: "sign-in reply did not match this attempt (state)" };
  const error = params.get("error");
  if (error === "access_denied") return { ok: false, detail: "ChatGPT plan use was not allowed in the browser" };
  if (error) return { ok: false, detail: "ChatGPT sign-in failed in the browser" };
  const code = params.get("code");
  if (!code) return { ok: false, detail: "sign-in reply had no code" };
  const fromCallback = params.get("client_id") ?? undefined;
  if (expect.issuedClientId) {
    if (fromCallback !== undefined && fromCallback !== expect.issuedClientId) {
      return { ok: false, detail: "sign-in reply named a different client; nothing changed" };
    }
    return { ok: true, code, issuedClientId: expect.issuedClientId, ...(params.get("scope") ? { scope: params.get("scope")! } : {}) };
  }
  if (!fromCallback || fromCallback === DYNAMIC_CLIENT) return { ok: false, detail: "registration incomplete: no issued client id" };
  return { ok: true, code, issuedClientId: fromCallback, ...(params.get("scope") ? { scope: params.get("scope")! } : {}) };
}

const IdClaims = z.object({ sub: z.string().min(1), nonce: z.string(), email: z.string().optional() });

export async function verifyIdToken(
  idToken: string,
  opts: { jwks: JWTVerifyGetKey; issuedClientId: string; nonce: string },
): Promise<{ ok: true; sub: string; email?: string } | { ok: false; detail: string }> {
  try {
    const { payload } = await jwtVerify(idToken, opts.jwks, {
      issuer: AUTH_ISSUER,
      audience: opts.issuedClientId,
      requiredClaims: ["exp", "iat"],
    });
    const claims = IdClaims.safeParse(payload);
    if (!claims.success) return { ok: false, detail: "ID token is missing claims" };
    if (claims.data.nonce !== opts.nonce) return { ok: false, detail: "ID token nonce did not match this attempt" };
    return { ok: true, sub: claims.data.sub, ...(claims.data.email ? { email: claims.data.email } : {}) };
  } catch {
    return { ok: false, detail: "ID token could not be verified" };
  }
}

const Discovery = z.object({ issuer: z.string(), jwks_uri: z.string().url() });

/** OpenAI's JWKS, found through the issuer's discovery document (issuer must match). */
export async function openaiJwks(fetchImpl: typeof globalThis.fetch = globalThis.fetch): Promise<JWTVerifyGetKey> {
  const res = await fetchImpl(`${AUTH_ISSUER}/.well-known/openid-configuration`, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  const d = Discovery.parse(await res.json());
  if (d.issuer !== AUTH_ISSUER) throw new Error("issuer mismatch in discovery document");
  const u = new URL(d.jwks_uri);
  if (u.protocol !== "https:" || u.hostname !== new URL(AUTH_ISSUER).hostname) throw new Error("unexpected JWKS host");
  return createRemoteJWKSet(u);
}

/** One request on 127.0.0.1:<random>/auth/callback, then closed. */
export interface CallbackListener {
  redirectUri: string;
  /** Resolves with the callback query, or null at the deadline. */
  next: Promise<URLSearchParams | null>;
  close(): void;
}

const DONE_PAGE = "<!doctype html><meta charset=utf-8><title>Engine</title><p>You can close this tab and return to the terminal.</p>";

export function listenForCallback(deadlineMs = SIGN_IN_DEADLINE_MS): CallbackListener {
  let resolve!: (v: URLSearchParams | null) => void;
  const next = new Promise<URLSearchParams | null>((r) => (resolve = r));
  let served = false;
  // The kernel's serve binds 127.0.0.1, the address the redirect URI below names.
  const server = serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (served || req.method !== "GET" || url.pathname !== CALLBACK_PATH) return new Response("not found", { status: 404 });
      served = true;
      resolve(url.searchParams);
      return new Response(DONE_PAGE, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    },
  });
  const timer = setTimeout(() => resolve(null), deadlineMs);
  const close = () => {
    clearTimeout(timer);
    void server.stop(true);
  };
  void next.finally(() => setTimeout(close, 0));
  return { redirectUri: `http://127.0.0.1:${server.port}${CALLBACK_PATH}`, next, close };
}

export interface SignInDeps {
  record: KeychainItem;
  hostId: KeychainItem;
  lockPath: string;
  openBrowser: (url: string) => void;
  jwks: () => Promise<JWTVerifyGetKey>;
  fetch?: typeof globalThis.fetch;
  listen?: (deadlineMs: number) => CallbackListener;
  now?: () => number;
  /** Register a new ChatGPT account instead of re-authorizing the stored one. */
  newAccount?: boolean;
}

export type SignInResult = { ok: true; email?: string; planUsage: true } | { ok: false; detail: string };

async function stableHostId(item: KeychainItem): Promise<string | null> {
  const r = item.read();
  if (r.ok) return r.value;
  if (r.reason !== "missing") return null;
  const id = `urn:uuid:${randomUUID()}`;
  return (await item.write(id)).ok ? id : null;
}

export async function signIn(deps: SignInDeps): Promise<SignInResult> {
  const now = deps.now ?? Date.now;
  const hostId = await stableHostId(deps.hostId);
  if (!hostId) return { ok: false, detail: "could not read or save this Mac's ChatGPT host id in the Keychain" };

  const storedRead = deps.record.read();
  const stored = storedRead.ok ? decodeRecord(storedRead.value) : null;
  const returning = stored && !deps.newAccount ? stored : null;

  // Before the browser opens: a failure here must not waste the user's consent.
  let jwks: JWTVerifyGetKey;
  try {
    jwks = await deps.jwks();
  } catch {
    return { ok: false, detail: "could not reach OpenAI's sign-in keys; check the network and try again" };
  }

  const state = randomBytes(16).toString("base64url");
  const nonce = randomBytes(16).toString("base64url");
  const { verifier, challenge } = pkcePair();
  const listener = (deps.listen ?? listenForCallback)(SIGN_IN_DEADLINE_MS);
  try {
    deps.openBrowser(
      authorizeUrl({
        redirectUri: listener.redirectUri,
        hostId,
        state,
        nonce,
        challenge,
        ...(returning ? { returning: { issuedClientId: returning.issuedClientId } } : {}),
      }),
    );
    const params = await listener.next;
    if (!params) return { ok: false, detail: "no answer from the browser within 5 minutes" };
    const cb = readCallback(params, { state, ...(returning ? { issuedClientId: returning.issuedClientId } : {}) });
    if (!cb.ok) return cb;

    const t = await postTokenGrant(
      { grant_type: "authorization_code", client_id: cb.issuedClientId, code: cb.code, code_verifier: verifier, redirect_uri: listener.redirectUri, resource: PLAN_RESOURCE },
      deps.fetch ? { fetch: deps.fetch } : {},
    );
    if (!t.ok) return { ok: false, detail: t.detail };
    if (!t.tokens.id_token) return { ok: false, detail: "sign-in reply had no ID token" };

    const id = await verifyIdToken(t.tokens.id_token, { jwks, issuedClientId: cb.issuedClientId, nonce });
    if (!id.ok) return id;
    if (returning && id.sub !== returning.sub) {
      return { ok: false, detail: "signed in as a different ChatGPT account; run with --new-account to switch" };
    }
    const scopes = (t.tokens.scope ?? cb.scope ?? "").split(/[ +]/).filter(Boolean);
    if (!scopes.includes(PLAN_SCOPE)) {
      return { ok: false, detail: "signed in, but ChatGPT plan usage was not granted; nothing was saved" };
    }

    const record: ChatGPTRecord = {
      issuedClientId: cb.issuedClientId,
      sub: id.sub,
      ...(id.email ? { email: id.email } : {}),
      scopes,
      access: t.tokens.access_token,
      accessExpiresAt: now() + t.tokens.expires_in * 1000,
      refresh: t.tokens.refresh_token,
      savedAt: now(),
    };
    // Same lock as the daemons' refresh, so a refresh in flight never overwrites this sign-in.
    let lock: Lock | null;
    try {
      lock = await acquireLock(deps.lockPath, { waitMs: 15_000 });
    } catch {
      lock = null;
    }
    if (!lock) return { ok: false, detail: "another process is updating the ChatGPT sign-in; try again in a moment" };
    try {
      if (!lock.stillHeld()) return { ok: false, detail: "another process is updating the ChatGPT sign-in; try again in a moment" };
      const w = await deps.record.write(encodeRecord(record));
      if (!w.ok) return { ok: false, detail: "could not save the ChatGPT sign-in to the Keychain" };
    } finally {
      lock.release();
    }
    return { ok: true, planUsage: true, ...(id.email ? { email: id.email } : {}) };
  } finally {
    listener.close();
  }
}

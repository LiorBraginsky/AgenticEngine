/**
 * ChatGPT sign-in against a fake authorize/token/JWKS (spec S2c spike 3): dynamic registration,
 * reauth with the issued client id, ID-token checks, the plan scope gate, and the one-shot
 * loopback listener.
 */
import { test, expect, describe, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SignJWT, generateKeyPair, exportJWK, createLocalJWKSet, type JWTVerifyGetKey } from "jose";
import { signIn, authorizeUrl, readCallback, listenForCallback, CALLBACK_PATH, type CallbackListener } from "./sign-in.js";
import { decodeRecord, encodeRecord, type ChatGPTRecord } from "./record.js";
import type { KeychainItem } from "./oauth-item-store.js";
import { chatgptLockPath } from "./file-lock.js";
import { AUTH_ISSUER, TOKEN_URL } from "./token-endpoint.js";

const { privateKey, publicKey } = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
const JWKS: JWTVerifyGetKey = createLocalJWKSet({ keys: [jwk] });

async function idToken(claims: { aud: string; nonce: string; sub?: string; iss?: string; email?: string; noExp?: boolean }): Promise<string> {
  const jwt = new SignJWT({ nonce: claims.nonce, ...(claims.email ? { email: claims.email } : {}) })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(claims.iss ?? AUTH_ISSUER)
    .setAudience(claims.aud)
    .setSubject(claims.sub ?? "user-1")
    .setIssuedAt();
  return (claims.noExp ? jwt : jwt.setExpirationTime("1h")).sign(privateKey);
}

function memItem(initial: string | null) {
  let value = initial;
  const item: KeychainItem = {
    read: () => (value === null ? { ok: false, reason: "missing" } : { ok: true, value }),
    write: (v) => ((value = v), Promise.resolve({ ok: true })),
  };
  return { item, get: () => value };
}

let dirs: string[] = [];
function lockPath(): string {
  const d = mkdtempSync(join(tmpdir(), "signin-"));
  dirs.push(d);
  return chatgptLockPath("test", d);
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

interface Script {
  /** Build the browser's answer from the authorize URL it was opened with. */
  callback: (authorize: URL) => Record<string, string>;
  /** Token endpoint answer, from the form it received. */
  token: (form: URLSearchParams, authorize: URL) => Promise<{ status: number; body: unknown }>;
}

function harness(script: Script, over: { stored?: ChatGPTRecord; newAccount?: boolean; jwksFails?: boolean } = {}) {
  const record = memItem(over.stored ? encodeRecord(over.stored) : null);
  const host = memItem(null);
  let opened: URL | null = null;
  const forms: URLSearchParams[] = [];
  let resolveCb!: (p: URLSearchParams | null) => void;
  const listen = (): CallbackListener => ({
    redirectUri: "http://127.0.0.1:55555/auth/callback",
    next: new Promise((r) => (resolveCb = r)),
    close: () => {},
  });
  const fetchImpl = (async (url: string, init: RequestInit) => {
    expect(url).toBe(TOKEN_URL);
    const form = new URLSearchParams(String(init.body));
    forms.push(form);
    const r = await script.token(form, opened!);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof globalThis.fetch;
  const run = signIn({
    record: record.item,
    hostId: host.item,
    lockPath: lockPath(),
    openBrowser: (u) => {
      opened = new URL(u);
      resolveCb(new URLSearchParams(script.callback(opened)));
    },
    jwks: () => (over.jwksFails ? Promise.reject(new Error("offline")) : Promise.resolve(JWKS)),
    fetch: fetchImpl,
    listen,
    now: () => 1_800_000_000_000,
    ...(over.newAccount ? { newAccount: true } : {}),
  });
  return { run, record, host, forms, opened: () => opened! };
}

const FULL_SCOPE = "chatgpt.tokens.use.direct email offline_access openid profile resource.invoke";

const firstTime: Script = {
  callback: (a) => ({ code: "code-1", state: a.searchParams.get("state")!, client_id: "oaiapp_new", scope: FULL_SCOPE }),
  token: async (form, a) => ({
    status: 200,
    body: {
      access_token: "access-1",
      refresh_token: "refresh-1",
      expires_in: 3600,
      scope: FULL_SCOPE,
      id_token: await idToken({ aud: form.get("client_id")!, nonce: a.searchParams.get("nonce")!, email: "a@example.test" }),
    },
  }),
};

describe("sign-in flow", () => {
  test("first sign-in: dynamic registration, issued client id used for the exchange, record saved", async () => {
    const h = harness(firstTime);
    const r = await h.run;
    expect(r).toEqual({ ok: true, planUsage: true, email: "a@example.test" });
    const a = h.opened();
    expect(`${a.origin}${a.pathname}`).toBe(`${AUTH_ISSUER}/api/accounts/authorize`);
    expect(a.searchParams.get("client_id")).toBe("dynamic_agent_client");
    expect(a.searchParams.get("agent_name_hint")).toBe("Engine");
    expect(a.searchParams.get("ext_agent_host_id")).toMatch(/^urn:uuid:/);
    expect(a.searchParams.get("code_challenge_method")).toBe("S256");
    expect(a.searchParams.get("resource")).toBe("https://api.openai.com/v1");
    expect(a.searchParams.get("scope")).toContain("chatgpt.tokens.use.direct");
    const form = h.forms[0]!;
    expect(form.get("client_id")).toBe("oaiapp_new");
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("redirect_uri")).toBe("http://127.0.0.1:55555/auth/callback");
    expect(form.get("code_verifier")).toBeTruthy();
    expect(form.get("resource")).toBe("https://api.openai.com/v1");
    const saved = decodeRecord(h.record.get()!)!;
    expect(saved).toMatchObject({ issuedClientId: "oaiapp_new", sub: "user-1", access: "access-1", refresh: "refresh-1" });
    expect(h.host.get()).toBe(a.searchParams.get("ext_agent_host_id"));
  });

  test("PKCE: the challenge is S256 of the verifier sent at exchange", async () => {
    const h = harness(firstTime);
    await h.run;
    const { createHash } = await import("node:crypto");
    const v = h.forms[0]!.get("code_verifier")!;
    expect(createHash("sha256").update(v).digest("base64url")).toBe(h.opened().searchParams.get("code_challenge")!);
  });

  test("plan scope not granted → nothing saved", async () => {
    const h = harness({
      ...firstTime,
      token: async (form, a) => ({
        status: 200,
        body: { access_token: "a", refresh_token: "r", expires_in: 3600, scope: "openid email", id_token: await idToken({ aud: form.get("client_id")!, nonce: a.searchParams.get("nonce")! }) },
      }),
    });
    expect(await h.run).toMatchObject({ ok: false, detail: expect.stringContaining("not granted") });
    expect(h.record.get()).toBeNull();
  });

  test("wrong nonce, wrong audience, wrong issuer → refused, nothing saved", async () => {
    for (const bad of [{ nonce: "other" }, { aud: "oaiapp_someone_else" }, { iss: "https://evil.example" }, { noExp: true }]) {
      const h = harness({
        ...firstTime,
        token: async (form, a) => ({
          status: 200,
          body: {
            access_token: "a",
            refresh_token: "r",
            expires_in: 3600,
            scope: FULL_SCOPE,
            id_token: await idToken({ aud: form.get("client_id")!, nonce: a.searchParams.get("nonce")!, ...bad }),
          },
        }),
      });
      expect((await h.run).ok).toBe(false);
      expect(h.record.get()).toBeNull();
    }
  });

  test("OpenAI's keys unreachable → clear message before the browser opens", async () => {
    const h = harness(firstTime, { jwksFails: true });
    expect(await h.run).toMatchObject({ ok: false, detail: expect.stringContaining("sign-in keys") });
    expect(h.opened()).toBeNull();
    expect(h.forms).toHaveLength(0);
  });

  test("state mismatch → refused before any exchange", async () => {
    const h = harness({ ...firstTime, callback: () => ({ code: "c", state: "forged", client_id: "oaiapp_new" }) });
    expect((await h.run).ok).toBe(false);
    expect(h.forms).toHaveLength(0);
  });

  test("access_denied in the browser → clear message, no exchange", async () => {
    const h = harness({ ...firstTime, callback: (a) => ({ error: "access_denied", state: a.searchParams.get("state")! }) });
    expect(await h.run).toMatchObject({ ok: false, detail: expect.stringContaining("not allowed") });
    expect(h.forms).toHaveLength(0);
  });

  const stored: ChatGPTRecord = {
    issuedClientId: "oaiapp_known",
    sub: "user-1",
    scopes: [],
    access: "old",
    accessExpiresAt: 1,
    refresh: "old-r",
    savedAt: 1,
  };

  test("returning sign-in: issued client id, no agent_name_hint, no token in the URL", async () => {
    const h = harness({ ...firstTime, callback: (a) => ({ code: "c2", state: a.searchParams.get("state")!, scope: FULL_SCOPE }) }, { stored });
    expect((await h.run).ok).toBe(true);
    const a = h.opened().searchParams;
    expect(a.get("client_id")).toBe("oaiapp_known");
    expect(a.get("id_token_hint")).toBeNull();
    expect(a.get("agent_name_hint")).toBeNull();
    expect(h.forms[0]!.get("client_id")).toBe("oaiapp_known");
  });

  test("returning sign-in that comes back as another account → refused, old record kept", async () => {
    const h = harness(
      {
        callback: (a) => ({ code: "c2", state: a.searchParams.get("state")!, scope: FULL_SCOPE }),
        token: async (form, a) => ({
          status: 200,
          body: { access_token: "a", refresh_token: "r", expires_in: 3600, scope: FULL_SCOPE, id_token: await idToken({ aud: form.get("client_id")!, nonce: a.searchParams.get("nonce")!, sub: "user-2" }) },
        }),
      },
      { stored },
    );
    expect(await h.run).toMatchObject({ ok: false, detail: expect.stringContaining("--new-account") });
    expect(decodeRecord(h.record.get()!)!.access).toBe("old");
  });

  test("a callback naming a different client on reauth is rejected", () => {
    const r = readCallback(new URLSearchParams({ state: "s", code: "c", client_id: "oaiapp_other" }), { state: "s", issuedClientId: "oaiapp_known" });
    expect(r.ok).toBe(false);
  });

  test("authorize URL never carries a verifier", () => {
    const u = authorizeUrl({ redirectUri: "http://127.0.0.1:1/auth/callback", hostId: "h", state: "s", nonce: "n", challenge: "c" });
    expect(u).not.toContain("code_verifier");
  });
});

describe("loopback listener", () => {
  test("binds 127.0.0.1 only, answers one GET on /auth/callback, then closes", async () => {
    const l = listenForCallback(5_000);
    try {
      expect(l.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
      const base = l.redirectUri.slice(0, -CALLBACK_PATH.length);
      expect((await fetch(`${base}/other`)).status).toBe(404);
      const ok = await fetch(`${l.redirectUri}?code=c&state=s`);
      expect(ok.status).toBe(200);
      expect((await l.next)!.get("code")).toBe("c");
      // A second callback is never served: refused while closing, or the port is gone.
      const second = await fetch(`${l.redirectUri}?code=c2&state=s`).then(
        (r) => r.status,
        () => "closed",
      );
      expect(second === 404 || second === "closed").toBe(true);
    } finally {
      l.close();
    }
  });

  test("after its one callback the port stops accepting connections, with nobody calling close", async () => {
    const l = listenForCallback(60_000);
    try {
      expect((await fetch(`${l.redirectUri}?code=c&state=s`)).status).toBe(200);
      await l.next;
      const giveUp = Date.now() + 2_000;
      let accepting = true;
      while (accepting && Date.now() < giveUp) {
        accepting = await fetch(l.redirectUri, { headers: { connection: "close" } }).then(
          () => true,
          () => false,
        );
      }
      expect(accepting).toBe(false);
    } finally {
      l.close();
    }
  });

  test("deadline → null", async () => {
    const l = listenForCallback(10);
    try {
      expect(await l.next).toBeNull();
    } finally {
      l.close();
    }
  });
});

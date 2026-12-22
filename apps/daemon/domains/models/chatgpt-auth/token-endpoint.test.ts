import { test, expect, describe, spyOn } from "bun:test";
import { postTokenGrant, refreshGrant, TOKEN_URL, PLAN_RESOURCE } from "./token-endpoint.js";

function fake(status: number, body: unknown) {
  const seen: Array<{ url: string; init: RequestInit }> = [];
  const f = ((url: string, init: RequestInit) => {
    seen.push({ url, init });
    return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  }) as unknown as typeof globalThis.fetch;
  return { f, seen };
}

describe("token endpoint", () => {
  test("refresh grant: form POST to the token URL with issued client id and resource, no redirects", async () => {
    const { f, seen } = fake(200, { access_token: "a", refresh_token: "r", expires_in: 3600 });
    const r = await postTokenGrant(refreshGrant("oaiapp_x", "refresh-secret"), { fetch: f });
    expect(r.ok).toBe(true);
    expect(seen[0]!.url).toBe(TOKEN_URL);
    expect(seen[0]!.init.redirect).toBe("error");
    const form = new URLSearchParams(String(seen[0]!.init.body));
    expect(Object.fromEntries(form)).toEqual({ grant_type: "refresh_token", client_id: "oaiapp_x", refresh_token: "refresh-secret", resource: PLAN_RESOURCE });
  });

  for (const code of ["invalid_grant", "refresh_token_reused", "refresh_token_expired", "invalid_client"]) {
    test(`${code} → sign in again, detail never echoes the server`, async () => {
      const { f } = fake(400, { error: code, error_description: "server text refresh-secret" });
      const r = await postTokenGrant(refreshGrant("c", "refresh-secret"), { fetch: f });
      expect(r).toMatchObject({ ok: false, signInAgain: true });
      expect(JSON.stringify(r)).not.toContain("refresh-secret");
      expect(JSON.stringify(r)).not.toContain("server text");
    });
  }

  test("5xx → transient, not sign in again", async () => {
    const { f } = fake(503, { detail: "down" });
    expect(await postTokenGrant(refreshGrant("c", "r"), { fetch: f })).toMatchObject({ ok: false, signInAgain: false });
  });

  test("network failure → transient", async () => {
    const f = (() => Promise.reject(new TypeError("fetch failed"))) as unknown as typeof globalThis.fetch;
    expect(await postTokenGrant(refreshGrant("c", "r"), { fetch: f })).toMatchObject({ ok: false, signInAgain: false });
  });

  test("nothing the server sends reaches the console, whatever the status or the body", async () => {
    const serverText = ["server", "text", "for", "nobody"].join("-");
    const logged: string[] = [];
    const spies = (["log", "info", "debug", "warn", "error", "trace"] as const).map((m) =>
      spyOn(console, m).mockImplementation((...args: unknown[]) => void logged.push(Bun.inspect(args))),
    );
    try {
      for (const [status, body] of [
        [200, { access_token: serverText, refresh_token: serverText, expires_in: 3600 }],
        [200, { access_token: "", note: serverText }],
        [400, { error: "invalid_grant", error_description: serverText }],
        [401, { error: { code: serverText, message: serverText } }],
        [503, { detail: serverText }],
      ] as const) {
        await postTokenGrant(refreshGrant("c", "r"), { fetch: fake(status, body).f });
      }
      const page = (async () => new Response(`<html>${serverText}</html>`, { status: 502 })) as unknown as typeof fetch;
      await postTokenGrant(refreshGrant("c", "r"), { fetch: page });
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(logged.join("\n")).not.toContain(serverText);
  });

  test("200 with a body that is not a token response → transient error, nothing stored", async () => {
    const { f } = fake(200, { access_token: "" });
    expect(await postTokenGrant(refreshGrant("c", "r"), { fetch: f })).toMatchObject({ ok: false, signInAgain: false });
  });
});

/**
 * OpenAI's OAuth token endpoint for ChatGPT plan usage (sign-in docs, checked 2026-12-09):
 * a form POST, public client (no secret), the issued client id, `resource` on every grant.
 * Response bodies are parsed with a schema; nothing from them is logged or shown verbatim.
 */
import { z } from "zod";

export const AUTH_ISSUER = "https://auth.openai.com";
export const TOKEN_URL = `${AUTH_ISSUER}/api/accounts/oauth/token`;
export const AUTHORIZE_URL = `${AUTH_ISSUER}/api/accounts/authorize`;
export const PLAN_RESOURCE = "https://api.openai.com/v1";
/** Well below the lock's 30 s stale window, so a slow refresh is never taken over mid-flight. */
export const TOKEN_REQUEST_TIMEOUT_MS = 10_000;

export const TokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  id_token: z.string().min(1).optional(),
  scope: z.string().optional(),
  token_type: z.string().optional(),
});
export type TokenResponse = z.infer<typeof TokenResponseSchema>;

/** Refresh-token errors after which only a new sign-in helps (errors-and-recovery). */
const UNUSABLE_REFRESH = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
]);

export type TokenResult =
  | { ok: true; tokens: TokenResponse }
  /** `signInAgain`: the grant is dead (or the client id is wrong); retrying cannot help. */
  | { ok: false; signInAgain: boolean; detail: string };

function errorCodeOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const b = body as Record<string, unknown>;
  if (typeof b["error"] === "string") return b["error"];
  if (typeof b["error"] === "object" && b["error"] !== null) {
    const c = (b["error"] as Record<string, unknown>)["code"];
    return typeof c === "string" ? c : undefined;
  }
  return undefined;
}

export async function postTokenGrant(
  form: Record<string, string>,
  opts: { fetch?: typeof globalThis.fetch; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<TokenResult> {
  const f = opts.fetch ?? globalThis.fetch;
  const deadline = AbortSignal.timeout(opts.timeoutMs ?? TOKEN_REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await f(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(form).toString(),
      signal: opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline,
      redirect: "error",
    });
  } catch {
    return { ok: false, signInAgain: false, detail: "ChatGPT sign-in server not reachable" };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  if (res.ok) {
    const parsed = TokenResponseSchema.safeParse(body);
    return parsed.success
      ? { ok: true, tokens: parsed.data }
      : { ok: false, signInAgain: false, detail: "ChatGPT sign-in server sent an unexpected reply" };
  }
  const code = errorCodeOf(body);
  if (code === "invalid_client") return { ok: false, signInAgain: true, detail: "ChatGPT sign-in client is not valid; run chatgpt-sign-in again" };
  if (code !== undefined && UNUSABLE_REFRESH.has(code)) {
    return { ok: false, signInAgain: true, detail: "ChatGPT sign-in expired; run chatgpt-sign-in again" };
  }
  if (res.status === 400 || res.status === 401) {
    return { ok: false, signInAgain: true, detail: "ChatGPT sign-in was refused; run chatgpt-sign-in again" };
  }
  return { ok: false, signInAgain: false, detail: `ChatGPT sign-in server error (${res.status})` };
}

export function refreshGrant(issuedClientId: string, refreshToken: string): Record<string, string> {
  return { grant_type: "refresh_token", client_id: issuedClientId, refresh_token: refreshToken, resource: PLAN_RESOURCE };
}

/**
 * The ChatGPT sign-in record (Phase 2 S2c): what one successful sign-in leaves behind, kept in
 * one Keychain item (account CHATGPT_OAUTH) as base64url JSON, so it is one plain word for
 * `security -i` (the store's value charset has no quotes or braces).
 *
 * This record is NEVER read through `resolveSecret`: that memoizes for the process lifetime and
 * logs on every read, and the access token rotates hourly. See oauth-item-store.ts.
 */
import { z } from "zod";

export const ChatGPTRecordSchema = z.object({
  /** The per-account client id issued at registration (`oaiapp_…`), never `dynamic_agent_client`. */
  issuedClientId: z.string().min(1),
  /** Validated ID-token subject: the account identity. */
  sub: z.string().min(1),
  email: z.string().optional(),
  scopes: z.array(z.string()),
  /** Kept for `id_token_hint` on a later sign-in. */
  idToken: z.string().min(1),
  access: z.string().min(1),
  /** Unix ms, by our clock at receipt (expires_in added). */
  accessExpiresAt: z.number().int().positive(),
  refresh: z.string().min(1),
  savedAt: z.number().int().positive(),
});

export type ChatGPTRecord = z.infer<typeof ChatGPTRecordSchema>;

/** The scope without which nothing may use the plan (errors-and-recovery). */
export const PLAN_SCOPE = "chatgpt.tokens.use.direct";

export function encodeRecord(r: ChatGPTRecord): string {
  return Buffer.from(JSON.stringify(r), "utf8").toString("base64url");
}

/** null when the stored value is not a valid record (corrupt, old format): treat as signed out. */
export function decodeRecord(stored: string): ChatGPTRecord | null {
  try {
    const parsed = ChatGPTRecordSchema.safeParse(JSON.parse(Buffer.from(stored, "base64url").toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Access token usable for at least `skewMs` more. */
export function accessIsFresh(r: ChatGPTRecord, now: number, skewMs = 60_000): boolean {
  return r.accessExpiresAt - skewMs > now;
}

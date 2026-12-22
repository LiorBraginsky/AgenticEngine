import { z } from "zod";

export const ChatGPTRecordSchema = z.object({
  issuedClientId: z.string().min(1),
  sub: z.string().min(1),
  email: z.string().optional(),
  scopes: z.array(z.string()),
  access: z.string().min(1),
  accessExpiresAt: z.number().int().positive(),
  refresh: z.string().min(1),
  savedAt: z.number().int().positive(),
});

export type ChatGPTRecord = z.infer<typeof ChatGPTRecordSchema>;

export const PLAN_SCOPE = "chatgpt.tokens.use.direct";

export function encodeRecord(r: ChatGPTRecord): string {
  return Buffer.from(JSON.stringify(r), "utf8").toString("base64url");
}

export function decodeRecord(stored: string): ChatGPTRecord | null {
  try {
    const parsed = ChatGPTRecordSchema.safeParse(JSON.parse(Buffer.from(stored, "base64url").toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function accessIsFresh(r: ChatGPTRecord, now: number, skewMs = 60_000): boolean {
  return r.accessExpiresAt - skewMs > now;
}

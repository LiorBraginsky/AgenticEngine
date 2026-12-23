export const MAX_REPLY_BYTES = 256 * 1024;

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export async function readCapped(res: { readonly body: Response["body"] }, maxBytes: number = MAX_REPLY_BYTES): Promise<string | null> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export type JsonBody = { ok: true; body: unknown } | { ok: false; error: "too_large" | "bad_json" };

export async function readJsonBody(req: Request, opts: { maxBytes: number; whenEmpty?: unknown }): Promise<JsonBody> {
  if (Number(req.headers.get("content-length") ?? "0") > opts.maxBytes) return { ok: false, error: "too_large" };
  const text = await readCapped(req, opts.maxBytes);
  if (text === null) return { ok: false, error: "too_large" };
  if (text === "" && opts.whenEmpty !== undefined) return { ok: true, body: opts.whenEmpty };
  try {
    return { ok: true, body: JSON.parse(text) };
  } catch {
    return { ok: false, error: "bad_json" };
  }
}

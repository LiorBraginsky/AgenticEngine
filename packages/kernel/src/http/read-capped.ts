/** Reading an HTTP reply from a server the daemon does not trust: injectable fetch, body capped by bytes. */

export const MAX_REPLY_BYTES = 256 * 1024;

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

/** The body as text, counting bytes as they arrive; null once it passes the cap (chunked too). */
export async function readCapped(res: Response, maxBytes: number = MAX_REPLY_BYTES): Promise<string | null> {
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

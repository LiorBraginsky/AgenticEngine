/**
 * Logs each non-2xx model HTTP response as one line: vendor, status, retry-after. Retries
 * happen inside the AI SDK and are otherwise invisible: a slow turn shows up as one long
 * call with no cause. Never logs the URL, headers other than retry-after, or any body.
 */
export function withHttpStatusLog(vendor: string, fetchImpl?: typeof globalThis.fetch): typeof globalThis.fetch {
  const wrapped = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
    const res = await (fetchImpl ?? globalThis.fetch)(input, init);
    if (!res.ok) {
      const retryAfter = res.headers.get("retry-after");
      console.error(`[model-http] ${vendor} HTTP ${res.status}${retryAfter ? ` retry-after=${retryAfter}s` : ""}`);
    }
    return res;
  };
  return wrapped as typeof globalThis.fetch;
}

/**
 * Logs model HTTP attempts that fail or are slow, one line each: vendor, status (or the
 * network error name), retry-after, and time to response headers. Retries happen inside the
 * AI SDK and are otherwise invisible: a slow turn shows up as one long call with no cause.
 * Never logs the URL, headers other than retry-after, or any body.
 */
const SLOW_MS = 5_000;

export function withHttpStatusLog(
  vendor: string,
  fetchImpl?: typeof globalThis.fetch,
  now: () => number = Date.now,
): typeof globalThis.fetch {
  const wrapped = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
    const started = now();
    let res: Response;
    try {
      res = await (fetchImpl ?? globalThis.fetch)(input, init);
    } catch (err: unknown) {
      const name = err instanceof Error ? err.name : "error";
      console.error(`[model-http] ${vendor} no response (${name}) after ${now() - started}ms`);
      throw err;
    }
    const ms = now() - started;
    if (!res.ok) {
      const retryAfter = res.headers.get("retry-after");
      console.error(`[model-http] ${vendor} HTTP ${res.status}${retryAfter ? ` retry-after=${retryAfter}s` : ""} after ${ms}ms`);
    } else if (ms >= SLOW_MS) {
      console.error(`[model-http] ${vendor} HTTP ${res.status} slow: headers after ${ms}ms`);
    }
    return res;
  };
  return wrapped as typeof globalThis.fetch;
}

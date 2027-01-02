import { readCapped } from "@agentic/kernel";

const TIMEOUT_MS = 5_000;
const MAX_BYTES = 8 * 1024 * 1024;
const RETRY_MS = 5 * 60_000;

export interface EffortAsk {
  model: string;
  url: string;
  headers?: Record<string, string>;
  fetch: typeof globalThis.fetch;
  stop: AbortSignal | undefined;
}

export function effortsFromList<T>(read: (body: unknown, model: string) => T | undefined): (ask: EffortAsk) => Promise<T | undefined> {
  const known = new Map<string, { said: T | undefined; askedAt: number }>();
  return async (ask) => {
    const key = JSON.stringify([ask.url, ask.model]);
    const before = known.get(key);
    if (before && (before.said !== undefined || Date.now() - before.askedAt < RETRY_MS)) return before.said;
    const said = await askList(ask, read);
    if (!ask.stop?.aborted) known.set(key, { said, askedAt: Date.now() });
    return said;
  };
}

async function askList<T>({ model, url, headers, fetch, stop }: EffortAsk, read: (body: unknown, model: string) => T | undefined): Promise<T | undefined> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: headers ?? {}, signal: stop ? AbortSignal.any([stop, timeout]) : timeout, redirect: "error" });
    if (!res.ok) {
      await res.body?.cancel();
      return undefined;
    }
    return read(JSON.parse((await readCapped(res, MAX_BYTES)) ?? "null"), model);
  } catch {
    return undefined;
  }
}

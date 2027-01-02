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
  const underWay = new Map<string, Promise<unknown>>();
  const list = (ask: EffortAsk): Promise<unknown> => {
    const now = underWay.get(ask.url) ?? askList(ask).finally(() => underWay.delete(ask.url));
    underWay.set(ask.url, now);
    return now;
  };
  return async (ask) => {
    const key = JSON.stringify([ask.url, ask.model]);
    const before = known.get(key);
    if (before && (before.said !== undefined || Date.now() - before.askedAt < RETRY_MS)) return before.said;
    const body = await unlessStopped(list(ask), ask.stop);
    const said = body === undefined ? undefined : read(body, ask.model);
    if (!ask.stop?.aborted) known.set(key, { said, askedAt: Date.now() });
    return said;
  };
}

async function unlessStopped(body: Promise<unknown>, stop: AbortSignal | undefined): Promise<unknown> {
  if (stop === undefined) return body;
  const stopped = Promise.withResolvers<undefined>();
  const end = (): void => stopped.resolve(undefined);
  stop.addEventListener("abort", end, { once: true });
  if (stop.aborted) end();
  try {
    return await Promise.race([body, stopped.promise]);
  } finally {
    stop.removeEventListener("abort", end);
  }
}

async function askList({ url, headers, fetch }: EffortAsk): Promise<unknown> {
  try {
    const res = await fetch(url, { headers: headers ?? {}, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
    if (!res.ok) {
      await res.body?.cancel();
      return undefined;
    }
    return JSON.parse((await readCapped(res, MAX_BYTES)) ?? "null");
  } catch {
    return undefined;
  }
}

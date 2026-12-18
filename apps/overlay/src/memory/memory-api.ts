/**
 * memory-api (chunk-02, memory-transparency-ui) — pure token-gated fetch mapping.
 * ADR-0013: token in the Authorization: Bearer header ONLY — never logged, never in a
 * URL/query. Every path maps to a discriminated FetchResult so the UI renders an honest
 * state (never a stuck "Loading…"). fetchFn is injected → unit-testable without network.
 */
import { createDaemonClient } from "@agentic/daemon-client";
import type { HatchView, ThreadSummary } from "./types.js";

export type FetchResult<T> =
  | { kind: "ok"; data: T }
  | { kind: "unauthorized" }
  | { kind: "unreachable" };

export interface MemoryApiDeps {
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
  baseUrl: string;
  token: string;
  timeoutMs?: number;
}

/** The memory GETs this client sends (the thread one with its id). */
type MemoryGet = { id: "memory.threads" } | { id: "memory.thread"; threadId: string };

/**
 * A GET through the daemon client (ADR-0013: token in the header only). The timer is
 * `deps.timeoutMs` or the route's own (ROUTE_IO) and covers the body read too. 401 → unauthorized;
 * another non-2xx, no answer, an unreadable body or a refused request → unreachable.
 */
async function getJson<T>(deps: MemoryApiDeps, req: MemoryGet): Promise<FetchResult<T>> {
  const client = createDaemonClient({ fetchFn: deps.fetchFn, baseUrl: deps.baseUrl, token: deps.token });
  const options = { ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }), read: (res: Response): Promise<unknown> => (res.ok ? res.json() : Promise.resolve(undefined)) };
  const sent = req.id === "memory.thread" ? await client.send(req.id, { params: { id: req.threadId } }, options) : await client.send(req.id, undefined, options);
  if (sent.kind !== "response") return { kind: "unreachable" };
  if (sent.status === 401) return { kind: "unauthorized" };
  if (!sent.ok) return { kind: "unreachable" };
  return { kind: "ok", data: sent.value as T };
}

export function fetchThreads(deps: MemoryApiDeps): Promise<FetchResult<{ threads: ThreadSummary[] }>> {
  return getJson(deps, { id: "memory.threads" });
}
export function fetchThread(deps: MemoryApiDeps, threadId: string): Promise<FetchResult<HatchView>> {
  return getJson(deps, { id: "memory.thread", threadId });
}

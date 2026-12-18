/**
 * memory-api — the memory reads the overlay sends: the conversation feed (a page at a time) and
 * the facts. ADR-0013: token in the Authorization: Bearer header ONLY — never logged, never in a
 * URL/query. Replies cross a trust boundary, so each is parsed with its route's ROUTE_IO schema.
 * Every path maps to a discriminated FetchResult so the UI renders an honest state (never a stuck
 * "Loading…"). fetchFn is injected → unit-testable without network.
 */
import { createDaemonClient, parseReply } from "@agentic/daemon-client";
import type { ConversationReply, FactsReply } from "@agentic/contracts";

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

type MemoryGet =
  | { id: "memory.conversation"; query: { limit?: string; before?: string } }
  | { id: "memory.facts" };

/**
 * A GET through the daemon client. The timer is `deps.timeoutMs` or the route's own (ROUTE_IO)
 * and covers the body read too. 401 → unauthorized; another non-2xx, no answer, an unreadable or
 * malformed body, or a refused request → unreachable.
 */
async function getChecked<T>(deps: MemoryApiDeps, req: MemoryGet): Promise<FetchResult<T>> {
  const client = createDaemonClient({ fetchFn: deps.fetchFn, baseUrl: deps.baseUrl, token: deps.token });
  const options = { ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }), read: (res: Response): Promise<unknown> => (res.ok ? res.json() : Promise.resolve(undefined)) };
  const sent = req.id === "memory.conversation"
    ? await client.send(req.id, { query: req.query }, options)
    : await client.send(req.id, undefined, options);
  if (sent.kind !== "response") return { kind: "unreachable" };
  if (sent.status === 401) return { kind: "unauthorized" };
  if (!sent.ok) return { kind: "unreachable" };
  const checked = parseReply(req.id, sent.status, sent.value);
  return checked.ok ? { kind: "ok", data: checked.data as T } : { kind: "unreachable" }; // data is that route's schema output
}

/** One page of the conversation, newest first; `before` is the cursor a previous page returned. */
export function fetchConversationPage(deps: MemoryApiDeps, before?: string, limit?: number): Promise<FetchResult<ConversationReply>> {
  const query = { ...(limit === undefined ? {} : { limit: String(limit) }), ...(before === undefined ? {} : { before }) };
  return getChecked(deps, { id: "memory.conversation", query });
}

/** Every fact Engine keeps about the user. */
export function fetchFacts(deps: MemoryApiDeps): Promise<FetchResult<FactsReply>> {
  return getChecked(deps, { id: "memory.facts" });
}

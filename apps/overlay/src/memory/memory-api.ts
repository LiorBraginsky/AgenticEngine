import { createDaemonClient, parseReply } from "@agentic/daemon-client";
import type { ConversationReply, FactsReply, NowReply } from "@agentic/contracts";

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
  | { id: "memory.facts" }
  | { id: "memory.now" };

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
  return checked.ok ? { kind: "ok", data: checked.data as T } : { kind: "unreachable" };
}

export function fetchConversationPage(deps: MemoryApiDeps, before?: string, limit?: number): Promise<FetchResult<ConversationReply>> {
  const query = { ...(limit === undefined ? {} : { limit: String(limit) }), ...(before === undefined ? {} : { before }) };
  return getChecked(deps, { id: "memory.conversation", query });
}

export function fetchFacts(deps: MemoryApiDeps): Promise<FetchResult<FactsReply>> {
  return getChecked(deps, { id: "memory.facts" });
}

export function fetchNow(deps: MemoryApiDeps): Promise<FetchResult<NowReply>> {
  return getChecked(deps, { id: "memory.now" });
}

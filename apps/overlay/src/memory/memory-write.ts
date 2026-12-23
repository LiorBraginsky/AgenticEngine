import { createDaemonClient, type DaemonClient, type Sent } from "@agentic/daemon-client";
import type { MemoryApiDeps } from "./memory-api.js";

export type WriteResult =
  | { kind: "ok" }
  | { kind: "unauthorized" }
  | { kind: "stale" }
  | { kind: "bad_request" }
  | { kind: "unreachable" };

async function post(deps: MemoryApiDeps, send: (client: DaemonClient, opts: { readonly timeoutMs: number | undefined; readonly headers: { readonly "Content-Type": string } }) => Promise<Sent>): Promise<WriteResult> {
  const client = createDaemonClient({ fetchFn: deps.fetchFn, baseUrl: deps.baseUrl, token: deps.token });
  const sent = await send(client, { timeoutMs: deps.timeoutMs, headers: { "Content-Type": "application/json" } });
  if (sent.kind !== "response") return { kind: "unreachable" };
  if (sent.status === 204 || sent.status === 200) return { kind: "ok" };
  if (sent.status === 401) return { kind: "unauthorized" };
  if (sent.status === 404) return { kind: "stale" };
  if (sent.status === 400 || sent.status === 413) return { kind: "bad_request" };
  return { kind: "unreachable" };
}

export function forgetFact(deps: MemoryApiDeps, factId: string): Promise<WriteResult> {
  return post(deps, (c, o) => c.send("memory.forget", { body: { target_type: "fact", fact_id: factId, reason: "hatch-forget" } }, o));
}

export function forgetMessage(deps: MemoryApiDeps, messageId: string): Promise<WriteResult> {
  return post(deps, (c, o) => c.send("memory.forget", { body: { target_type: "message", message_id: messageId } }, o));
}

export function forgetDay(deps: MemoryApiDeps, from: number, to: number): Promise<WriteResult> {
  return post(deps, (c, o) => c.send("memory.forget", { body: { target_type: "day", from, to } }, o));
}

export function editFact(deps: MemoryApiDeps, factId: string, replacement: string): Promise<WriteResult> {
  return post(deps, (c, o) => c.send("memory.edit", { body: { target_type: "fact", fact_id: factId, replacement, reason: "hatch-fact-edit" } }, o));
}

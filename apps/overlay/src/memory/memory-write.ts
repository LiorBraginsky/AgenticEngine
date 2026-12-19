/**
 * memory-write (chunk-03, memory-transparency-ui) — token-gated POST mutations.
 * ADR-0013: token rides Authorization: Bearer ONLY — never logged, never in a URL/query/body-key.
 * The daemon returns 204 No Content on success (NOT JSON), so this deliberately does NOT reuse
 * memory-api's getJson (which parses JSON and would throw on the empty body). Every HTTP status
 * maps to a discriminated WriteResult so the UI renders an honest state — never a fake success.
 *
 * ctx { actor:"user", authored_by:"human" } is FIXED server-side (http-routes.ts HTTP_CTX) — the
 * client sends NO ctx. forget targets a FACT by its stable uuid (target_type:"fact" + fact_id).
 *
 * chunk-05 (FACT-EDIT): `/memory/edit` accepts a `target_type:"fact"` discriminator (mirrors
 * the forget route's `fact_id` shape) — `editFact` below is that variant (ADR-0012 5a "correct
 * what the agent remembers"). `editMessage` (the MESSAGE-scoped variant) is REMOVED
 * (hybrid-retrieval chunk-01, spec §3.7 R1, ADR-0012 rider Ruling 1): archive = read-only
 * immutable history, memory (facts) = the ONLY editable surface. The daemon route now returns
 * 400 `bad_body` for a message-shaped body (no `target_type:"fact"`).
 */
import { createDaemonClient, type DaemonClient, type Sent } from "@agentic/daemon-client";
import type { MemoryApiDeps } from "./memory-api.js";

export type WriteResult =
  | { kind: "ok" }            // 204 No Content (or 200 with a count) — the mutation landed
  | { kind: "unauthorized" }  // 401 — token rejected (locked)
  | { kind: "stale" }         // 404 target_not_found — target gone; a refresh reconciles the view
  | { kind: "bad_request" }   // 400 bad_body / bad_target_shape — client contract bug; never fake success
  | { kind: "unreachable" };  // 5xx / network error / timeout — daemon down

/** A POST through the daemon client (Content-Type capitalised, no body read). A network error,
 *  a timeout or a refused request → unreachable. */
async function post(deps: MemoryApiDeps, send: (client: DaemonClient, opts: { readonly timeoutMs: number | undefined; readonly headers: { readonly "Content-Type": string } }) => Promise<Sent>): Promise<WriteResult> {
  const client = createDaemonClient({ fetchFn: deps.fetchFn, baseUrl: deps.baseUrl, token: deps.token }); // ADR-0013 — header only
  const sent = await send(client, { timeoutMs: deps.timeoutMs, headers: { "Content-Type": "application/json" } });
  if (sent.kind !== "response") return { kind: "unreachable" }; // network failure / abort
  if (sent.status === 204 || sent.status === 200) return { kind: "ok" }; // 200: a message or day forget
  if (sent.status === 401) return { kind: "unauthorized" };
  if (sent.status === 404) return { kind: "stale" };
  if (sent.status === 400) return { kind: "bad_request" };
  return { kind: "unreachable" }; // 5xx or any other unexpected status
}

/** Forget a distilled fact — durable "release the reference" (ADR-0015). Keys on the fact's
 *  stable uuid; the daemon deletes exactly that row and never scrubs the source messages. */
export function forgetFact(deps: MemoryApiDeps, factId: string): Promise<WriteResult> {
  return post(deps, (c, o) => c.send("memory.forget", { body: { target_type: "fact", fact_id: factId, reason: "hatch-forget" } }, o));
}

/** Forget one message of the conversation: the daemon erases its text and what was derived from it. */
export function forgetMessage(deps: MemoryApiDeps, messageId: string): Promise<WriteResult> {
  return post(deps, (c, o) => c.send("memory.forget", { body: { target_type: "message", message_id: messageId } }, o));
}

/** Forget every message created in [from, to) (epoch ms): the overlay sends one local calendar day. */
export function forgetDay(deps: MemoryApiDeps, from: number, to: number): Promise<WriteResult> {
  return post(deps, (c, o) => c.send("memory.forget", { body: { target_type: "day", from, to } }, o));
}

/** Edit a FACT's text — "correct what the agent remembers" (ADR-0012 5a). Keys on the fact's
 *  stable uuid (target_type:"fact" + fact_id); the daemon updates the distilled_facts row's text
 *  and stamps authored_by:"human" server-side (5e-protected). A 404 → the fact is gone (stale). */
export function editFact(deps: MemoryApiDeps, factId: string, replacement: string): Promise<WriteResult> {
  return post(deps, (c, o) => c.send("memory.edit", { body: { target_type: "fact", fact_id: factId, replacement, reason: "hatch-fact-edit" } }, o));
}

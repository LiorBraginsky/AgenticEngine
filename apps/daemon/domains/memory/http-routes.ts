/**
 * Memory HTTP route handler — MF-05 T2.1a + T2.1c.
 *
 * Pure function over (req, url, deps): no side effects beyond reading from deps.
 * The kernel router checks access before any handler here runs (route table in
 * @agentic/contracts): Host guard; like the settings, connectors, rituals and speak-first routes,
 * it accepts a request with no Origin header (a local program) and refuses one whose Origin is
 * not on the allowlist with 403; the token is still required on every route.
 *
 * T2.1a: read routes — GET /memory/threads + GET /memory/thread/:id, bearer-token gated
 *   (ADR-0013 read-token rider / spec §3.5 Option A end-state; 401 on missing/bad token).
 * T2.1c: write routes — POST /memory/edit + POST /memory/forget, bearer-token gated.
 * chunk-05 FACT-EDIT: POST /memory/edit gained an additive `target_type:"fact"` branch
 *   (mirrors the forget route's uuid `fact_id` discriminator) — updates a distilled_facts
 *   row's TEXT and stamps authored_by:"human" (ADR-0012 5a).
 * hybrid-retrieval chunk-01 (spec §3.7 R1, ADR-0012 rider Ruling 1 removal-note): the
 *   message-edit branch (target_type absent or "message") is REMOVED — a message-shaped body
 *   now returns 400 bad_body (same posture as the forget route's removed message branch).
 *   `target_type:"fact"` is the ONLY accepted shape; the underlying `WriteGate.edit` /
 *   `mutations` kind `'correction'` / `readThreadArchive` COALESCE machinery is UNCHANGED
 *   (ADR-0015 B1) — only this HTTP entry point + the Hatch.edit façade (retired, dead code)
 *   are gone.
 *
 * ctx is FIXED server-side for all write routes: { actor: "user", authored_by: "human" }.
 * Every HTTP-originated mutation is treated as a human operator action (the point of the
 * token gate). This means the 5e machine-clobber guard in WriteGate will NEVER fire on
 * the HTTP path.
 *
 * 409 has TWO distinct conditions, differentiated by the `error` body [critic m7]:
 *   (1) thread_live (thread-forget 2e §0.5) — the route refuses to content-erase a currently-
 *       live conversation ({error:"thread_live"}). This is the FIRST real 409 case.
 *   (2) a RESERVED future non-human-actor 5e refusal (never reached on today's human-only HTTP
 *       path; HTTP_CTX is fixed human). If introduced, it carries a DIFFERENT `error` code.
 *
 * CORS seam (chunk-01, memory-transparency-ui): the router reflects an allowlisted Origin so the
 * overlay webview (a cross-origin caller — ADR-0005 engine-owned native surface) can read the
 * token-gated JSON — never `*`, purely additive response headers; the bearer-token gate
 * (ADR-0013 rider) is unchanged.
 */

import { CONVERSATION_DEFAULT_LIMIT, ConversationQuery } from "@agentic/contracts";
import { decodeCursor, readConversationPage } from "./conversation-feed.js";
import type { Hatch } from "./hatch.js";
import type { MemoryStore } from "./store.js";
import type { WriteContext } from "./write-gate.js";
import { CALLER_GUARDED_HOST, createSurfaceRouter, type HttpSurfaceBinding, type TokenVerifier } from "@agentic/kernel";

/** Hoisted (was duplicated at the fact-forget branch + handleEdit) — one module-scope regex. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MemoryHttpDeps {
  hatch: Hatch;
  store: MemoryStore;
  /** Added by T2.1b. Used by T2.1c write routes for bearer-token gating. */
  tokenStore: TokenVerifier;
  /** thread-forget 2e §0.5: point-in-time liveness (TOCTOU accepted). A refcount>0 means ≥1
   *  socket has this thread adopted; erasing a live thread is refused 409. */
  isThreadLive: (threadId: string) => boolean;
}

/**
 * The fixed server-side WriteContext for all HTTP-originated mutations.
 * The HTTP caller IS the human operator at the hatch (enforced by the bearer token
 * whose file is 0o600 owner-only on disk). Machine ctx is NEVER used on this path.
 */
const HTTP_CTX: WriteContext = { actor: "user", authored_by: "human" };

/**
 * Handle a request whose pathname starts with `/memory/` (the caller applied the Host guard).
 *
 * Returns a Response for every matched route, and a 404 for any unrecognised path within this
 * family so the caller never falls through to the WS upgrade path.
 */
export async function handleMemoryHttp(
  req: Request,
  url: URL,
  deps: MemoryHttpDeps,
): Promise<Response> {
  return createSurfaceRouter("memory", memoryRoutes(deps), deps.tokenStore).handle(req, { url, hostPort: CALLER_GUARDED_HOST });
}

/** The thread id as sent, decoded; undefined for a malformed percent-sequence (e.g. "%ZZ"). */
function decodeId(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

/** The memory routes, bound to the route table's ids. */
export function memoryRoutes(deps: MemoryHttpDeps): HttpSurfaceBinding<"memory"> {
  return {
    routes: {
      // GET /memory/threads — token-gated read (ADR-0013 Option A end-state; spec §3.5)
      "memory.threads": () => Response.json({ threads: deps.store.listThreads() }),
      // GET /memory/thread/:id — token-gated read. Past the token, a malformed target → 400.
      "memory.thread": {
        check: (_req, { params }) =>
          decodeId(params.id ?? "") === undefined ? Response.json({ error: "bad_target_shape" }, { status: 400 }) : undefined,
        handle: async (_req, { params }) => Response.json(await deps.hatch.view(decodeId(params.id ?? "") ?? "")),
      },
      // GET /memory/conversation — token-gated read: all threads as one feed, newest first.
      "memory.conversation": (_req, { url }) => handleConversation(url, deps),
      // GET /memory/facts — token-gated read: what the Engine knows, as the thread view shows it.
      "memory.facts": () => Response.json(deps.hatch.facts()),
      // POST /memory/forget and /memory/edit — token-gated (ADR-0013 Option B)
      "memory.forget": (req) => handleForget(req, deps),
      "memory.edit": (req) => handleEdit(req, deps),
    },
    // All other /memory/* paths and methods: 404, past the token.
    fallback: () => new Response("Not Found", { status: 404 }),
  };
}

/** A bad limit or cursor is a 400 with a short code; nothing of the query is logged. */
function handleConversation(url: URL, deps: MemoryHttpDeps): Response {
  const q = ConversationQuery.safeParse({
    limit: url.searchParams.get("limit") ?? undefined,
    before: url.searchParams.get("before") ?? undefined,
  });
  if (!q.success) {
    const field = q.error.issues[0]?.path[0];
    return Response.json({ error: field === "before" ? "bad_cursor" : "bad_limit" }, { status: 400 });
  }
  const before = q.data.before === undefined ? undefined : decodeCursor(q.data.before);
  if (q.data.before !== undefined && before === undefined) return Response.json({ error: "bad_cursor" }, { status: 400 });
  return Response.json(readConversationPage(deps.store, q.data.limit ?? CONVERSATION_DEFAULT_LIMIT, before));
}

// ─── Write route helpers ──────────────────────────────────────────────────────

async function handleForget(req: Request, deps: MemoryHttpDeps): Promise<Response> {
  // Parse + validate body
  const parsed = await parseBody(req);
  if (!parsed.ok) return Response.json({ error: "bad_body" }, { status: 400 });

  const { target_type, reason, fact_id, thread_id } = parsed.data;
  // reason is optional
  const reasonStr = typeof reason === "string" ? reason : undefined;

  // v2-04: fact-forget is the ONLY user forget path (D-V6a-bis).
  // target_type:"message" user route REMOVED — returns 400 bad_body.
  // also_forget_sources (option B) REMOVED — forgetFactById is always called.
  //
  // v2-07: target_type:fact REQUIRES a valid uuid-shaped fact_id (the precise
  // durable-delete intent). The text/provenance forgetFact path is NO LONGER
  // HTTP-reachable (it over-deletes all facts sharing a thread provenance —
  // store.ts deleteMachineFactsByForget). The overlay always sends fact_id.
  // The WriteGate.forgetFact primitive survives for its unit tests but has no
  // caller route.
  try {
    if (target_type === "fact") {
      // FACT path — durable delete of the stable-id row, never scrubs (B1 structural invariant)
      // v2-07: fact_id REQUIRED and must be uuid-shaped; any other shape → 400 bad_body.
      if (typeof fact_id === "string" && fact_id && UUID_RE.test(fact_id)) {
        // Precise durable-delete: exactly the targeted stable-id row (never over-deletes)
        deps.hatch.forgetFactById(fact_id, HTTP_CTX, reasonStr);
        return new Response(null, { status: 204 });
      }
      // fact_id absent or not uuid-shaped → 400 bad_body
      // (The text/provenance forgetFact fallback is removed — it was the over-delete root.)
      return Response.json({ error: "bad_body" }, { status: 400 });
    } else if (target_type === "thread") {
      // thread-forget 2e (spec §3.3): additive branch — mirrors the fact branch's UUID discipline.
      if (typeof thread_id !== "string" || !thread_id || !UUID_RE.test(thread_id)) {
        return Response.json({ error: "bad_body" }, { status: 400 });
      }
      // §0.5 live-guard: refuse to content-erase a currently-live conversation (its append/flush legs
      // would silently re-acquire plaintext after the erase). thread_live is a DISTINCT 409 from the
      // reserved future 5e-actor refusal — differentiated by the `error` body [critic m7].
      if (deps.isThreadLive(thread_id)) {
        return Response.json({ error: "thread_live" }, { status: 409 });
      }
      // NIT-5: the body's free-text `reason` is intentionally NOT forwarded — it would land un-erasable
      // in mutations.reason. forgetThread persists a fixed tombstone reason; `reason` stays metadata.
      const result = deps.hatch.forgetThread(thread_id, HTTP_CTX);
      if (result.ok) return new Response(null, { status: 204 });               // applied AND idempotent repeat
      if (result.reason === "not_found") return Response.json({ error: "target_not_found" }, { status: 404 });
      // refused_machine is unreachable on the human-only HTTP path (HTTP_CTX); map defensively.
      return Response.json({ error: "internal" }, { status: 500 });
    } else {
      // target_type:"message", missing, or any unrecognised value → 400 bad_body
      return Response.json({ error: "bad_body" }, { status: 400 });
    }
  } catch (err: unknown) {
    return mapWriteError(err);
  }
}

async function handleEdit(req: Request, deps: MemoryHttpDeps): Promise<Response> {
  // Parse + validate body
  const parsed = await parseBody(req);
  if (!parsed.ok) return Response.json({ error: "bad_body" }, { status: 400 });

  const { target_type, replacement, reason, fact_id } = parsed.data;
  const reasonStr = typeof reason === "string" ? reason : undefined;

  // chunk-05 FACT-EDIT: target_type:"fact" edits a distilled_facts row's TEXT + stamps
  // authored_by='human' (ADR-0012 5a). Mirrors the forget route's uuid fact_id discriminator.
  // Security-adjacent: runs only past the router's token gate, reuses HTTP_CTX (fixed human).
  //
  // hybrid-retrieval chunk-01 (spec §3.7 R1, ADR-0012 rider Ruling 1 removal-note): the
  // MESSAGE-edit branch (target_type absent or "message") is REMOVED. Archive is read-only
  // immutable history; facts are the ONLY editable surface. Same posture as the forget route's
  // removed message branch (:216-217 above) — target_type:"fact" is the ONLY accepted shape.
  if (target_type === "fact") {
    if (typeof replacement !== "string" || replacement === "") {
      return Response.json({ error: "bad_body" }, { status: 400 });
    }
    if (typeof fact_id !== "string" || !fact_id || !UUID_RE.test(fact_id)) {
      return Response.json({ error: "bad_body" }, { status: 400 });
    }
    try {
      const applied = deps.hatch.editFact(fact_id, replacement, HTTP_CTX, reasonStr);
      return applied
        ? new Response(null, { status: 204 })
        : Response.json({ error: "target_not_found" }, { status: 404 });
    } catch (err: unknown) {
      return mapWriteError(err);
    }
  }

  // target_type:"message", missing, or any unrecognised value → 400 bad_body
  return Response.json({ error: "bad_body" }, { status: 400 });
}

// ─── Shared utilities ─────────────────────────────────────────────────────────

type ParseResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false };

async function parseBody(req: Request): Promise<ParseResult> {
  try {
    const json = await req.json();
    if (typeof json !== "object" || json === null || Array.isArray(json)) {
      return { ok: false };
    }
    return { ok: true, data: json as Record<string, unknown> };
  } catch {
    return { ok: false };
  }
}

/**
 * Map thrown errors from Hatch write operations to HTTP responses.
 *
 * Error conditions:
 *   1. "not found" throw from WriteGate.threadOf → 404 target_not_found. hybrid-retrieval
 *      chunk-01 (spec §3.7 R1): the message-edit HTTP branch (the one production path that
 *      could reach this via threadOf) is REMOVED; `hatch.editFact`/`hatch.forgetFactById`
 *      (the surviving callers below) never throw it — kept as defense-in-depth, not
 *      currently reachable from either write route.
 *   2. UUID-shape seam invariant throw from store.tombstoneFact → 400 bad_target_shape
 *      (defensive — normally unreachable via intent-dispatch: the fact path never calls
 *      tombstoneFact; kept as defense-in-depth for the same reason as (1)).
 *   3. Everything else → log + 500 internal
 *
 * NOTE: these regexes are coupled to the exact throw messages in write-gate.ts / store.ts:
 *   "not found"                           — thrown by WriteGate.threadOf
 *   "use forget() to tombstone+scrub..."  — thrown by store.tombstoneFact UUID-guard
 * If more throw sites are added, typed error codes (a discriminated Error subclass or
 * an error-code enum) are the upgrade path — avoid multiplying regex fragments.
 */
function mapWriteError(err: unknown): Response {
  const msg = err instanceof Error ? err.message : String(err);
  if (/not found/i.test(msg)) {
    return Response.json({ error: "target_not_found" }, { status: 404 });
  }
  if (/use forget\(\) to tombstone\+scrub a message/i.test(msg)) {
    return Response.json({ error: "bad_target_shape" }, { status: 400 });
  }
  console.error("[memory-http] internal error:", err);
  return Response.json({ error: "internal" }, { status: 500 });
}

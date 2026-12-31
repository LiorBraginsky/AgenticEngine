import { CONVERSATION_DEFAULT_LIMIT, ConversationQuery, ForgetRequest, NowRemoveRequest, type NowReply } from "@agentic/contracts";
import { decodeCursor, readConversationPage } from "./conversation-feed.js";
import type { Hatch } from "./hatch.js";
import type { MemoryStore } from "./store.js";
import type { RememberedFact } from "./memory-provider.js";
import type { WriteContext } from "./write-gate.js";
import { CALLER_GUARDED_HOST, createSurfaceRouter, readJsonBody, type HttpSurfaceBinding, type TokenVerifier } from "@agentic/kernel";

const MAX_BODY_BYTES = 64 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MemoryHttpDeps {
  hatch: Hatch;
  store: MemoryStore;
  tokenStore: TokenVerifier;
  now?: { read(): NowReply; remove(lineId: string, text: string): boolean };
  recalledFacts?: (messageId: string) => readonly string[] | undefined;
  rememberedFacts?: (messageId: string) => readonly RememberedFact[] | undefined;
}

const HTTP_CTX: WriteContext = { actor: "user", authored_by: "human" };

export async function handleMemoryHttp(
  req: Request,
  url: URL,
  deps: MemoryHttpDeps,
): Promise<Response> {
  return createSurfaceRouter("memory", memoryRoutes(deps), deps.tokenStore).handle(req, { url, hostPort: CALLER_GUARDED_HOST });
}

function decodeId(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

export function memoryRoutes(deps: MemoryHttpDeps): HttpSurfaceBinding<"memory"> {
  return {
    routes: {
      "memory.threads": () => Response.json({ threads: deps.store.listThreads() }),
      "memory.thread": {
        check: (_req, { params }) =>
          decodeId(params.id ?? "") === undefined ? Response.json({ error: "bad_target_shape" }, { status: 400 }) : undefined,
        handle: async (_req, { params }) => Response.json(await deps.hatch.view(decodeId(params.id ?? "") ?? "")),
      },
      "memory.conversation": (_req, { url }) => handleConversation(url, deps),
      "memory.facts": () => Response.json(deps.hatch.facts()),
      "memory.now": () => Response.json(deps.now?.read() ?? { on: false, lines: [] }),
      "memory.now-remove": (req) => handleNowRemove(req, deps),
      "memory.forget": (req) => handleForget(req, deps),
      "memory.edit": (req) => handleEdit(req, deps),
    },
    fallback: () => new Response("Not Found", { status: 404 }),
  };
}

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
  return Response.json(readConversationPage(deps.store, q.data.limit ?? CONVERSATION_DEFAULT_LIMIT, before, { recalled: deps.recalledFacts, remembered: deps.rememberedFacts }));
}

async function handleNowRemove(req: Request, deps: MemoryHttpDeps): Promise<Response> {
  const parsed = await parseBody(req);
  if (!parsed.ok) return parsed.res;
  const body = NowRemoveRequest.safeParse(parsed.data);
  if (!body.success) return Response.json({ error: "bad_body" }, { status: 400 });
  return deps.now?.remove(body.data.line_id, body.data.text) === true ? new Response(null, { status: 204 }) : Response.json({ error: "not_found" }, { status: 404 });
}

async function handleForget(req: Request, deps: MemoryHttpDeps): Promise<Response> {
  const parsed = await parseBody(req);
  if (!parsed.ok) return parsed.res;
  const body = ForgetRequest.safeParse(parsed.data);
  if (!body.success) return Response.json({ error: "bad_body" }, { status: 400 });
  try {
    deps.hatch.forgetFactById(body.data.fact_id, HTTP_CTX, body.data.reason);
    return new Response(null, { status: 204 });
  } catch (err: unknown) {
    return mapWriteError(err);
  }
}

async function handleEdit(req: Request, deps: MemoryHttpDeps): Promise<Response> {
  const parsed = await parseBody(req);
  if (!parsed.ok) return parsed.res;

  const { target_type, replacement, reason, fact_id } = parsed.data;
  const reasonStr = typeof reason === "string" ? reason : undefined;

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

  return Response.json({ error: "bad_body" }, { status: 400 });
}

type ParseResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; res: Response };

async function parseBody(req: Request): Promise<ParseResult> {
  const read = await readJsonBody(req, { maxBytes: MAX_BODY_BYTES });
  if (!read.ok && read.error === "too_large") return { ok: false, res: Response.json({ error: "too_large" }, { status: 413 }) };
  if (!read.ok || typeof read.body !== "object" || read.body === null || Array.isArray(read.body)) {
    return { ok: false, res: Response.json({ error: "bad_body" }, { status: 400 }) };
  }
  return { ok: true, data: read.body as Record<string, unknown> };
}

function mapWriteError(err: unknown): Response {
  const msg = err instanceof Error ? err.message : String(err);
  if (/not found/i.test(msg)) {
    return Response.json({ error: "target_not_found" }, { status: 404 });
  }
  if (/received a message id/.test(msg)) {
    return Response.json({ error: "bad_target_shape" }, { status: 400 });
  }
  console.error("[memory-http] internal error:", err);
  return Response.json({ error: "internal" }, { status: 500 });
}

/**
 * Speak-first HTTP surface (spec proactivity-speak-first D6), used by the overlay:
 *   GET  /proactive?epoch=&after=     new outbox items (cards and cues)
 *   GET  /proactive/status            level, mute, silenced triggers, every check's state
 *   POST /proactive/items/<id>        {event: opened|dismissed|why|mute_today|never|say}
 *   POST /proactive/unmute            clear "mute today"
 *   POST /proactive/restore           {key}: un-silence one trigger
 *   POST /proactive/offer             a trigger source outside the daemon process (a local tool,
 *                                     the e2e tests) offers {trigger, text, action?}: same
 *                                     policy as in-process offers; answers 202 at once
 *
 * Gates, as for /settings (CLAUDE.md): Host is loopback + bound port; an Origin, when present,
 * is on the overlay allowlist; bearer per-install token on every request except the CORS
 * preflight. Bodies are at most 4 KB and parsed with zod.
 */
import { z } from "zod";
import { isOriginAllowed } from "../origin.js";
import type { TokenStore } from "../memory/token-store.js";
import { CARD_EVENTS, type Proactivity } from "./service.js";
import type { ProactiveOffer } from "./types.js";

export const PROACTIVE_PATH = "/proactive";
const MAX_BODY_BYTES = 4 * 1024;

export function isProactivePath(pathname: string): boolean {
  return pathname === PROACTIVE_PATH || pathname.startsWith(`${PROACTIVE_PATH}/`);
}

export interface ProactiveHttpDeps {
  proactivity: Proactivity;
  tokenStore: TokenStore;
}

const EventBody = z.object({ event: z.enum(CARD_EVENTS) }).strict();
const RestoreBody = z.object({ key: z.string().min(1).max(200) }).strict();
const ITEM_RE = /^\/proactive\/items\/([0-9a-f-]{36})$/;

async function readBody(req: Request): Promise<unknown> {
  if (Number(req.headers.get("content-length") ?? "0") > MAX_BODY_BYTES) return TOO_LARGE;
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength > MAX_BODY_BYTES) return TOO_LARGE;
  try {
    return JSON.parse(new TextDecoder().decode(buf));
  } catch {
    return undefined;
  }
}
const TOO_LARGE = Symbol("too_large");

export async function handleProactiveHttp(req: Request, port: number, deps: ProactiveHttpDeps): Promise<Response> {
  const host = req.headers.get("host") ?? "";
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return new Response("forbidden host", { status: 403 });
  const origin = req.headers.get("origin");
  if (origin !== null && !isOriginAllowed(origin)) return new Response("Forbidden origin", { status: 403 });
  const cors: Record<string, string> = origin !== null ? { "access-control-allow-origin": origin, vary: "Origin" } : {};
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: { ...cors, "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "authorization, content-type", "access-control-max-age": "600" },
    });
  }
  const res = await route(req, deps);
  for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
  return res;
}

async function route(req: Request, deps: ProactiveHttpDeps): Promise<Response> {
  if (!deps.tokenStore.verify(req.headers.get("authorization"))) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  const path = url.pathname;
  const p = deps.proactivity;

  if (path === PROACTIVE_PATH) {
    if (req.method !== "GET") return Response.json({ error: "method_not_allowed" }, { status: 405 });
    const after = Number(url.searchParams.get("after") ?? "0");
    return Response.json(p.list(url.searchParams.get("epoch"), Number.isSafeInteger(after) && after >= 0 ? after : 0));
  }
  if (path === `${PROACTIVE_PATH}/status`) {
    if (req.method !== "GET") return Response.json({ error: "method_not_allowed" }, { status: 405 });
    return Response.json(await p.status());
  }
  if (req.method !== "POST") return Response.json({ error: "method_not_allowed" }, { status: 405 });
  const body = await readBody(req);
  if (body === TOO_LARGE) return Response.json({ error: "too_large" }, { status: 413 });

  if (path === `${PROACTIVE_PATH}/offer`) {
    if (body === undefined) return Response.json({ error: "bad_body" }, { status: 400 });
    // offer() parses the body itself (zod) and never throws; a speak attempt may take up to 30 s,
    // so the caller is not kept waiting for it.
    void p.offer(body as ProactiveOffer).then((d) => {
      if (d.delivered === "dropped") console.error(`[proactivity] offer over HTTP dropped: ${d.reason}`);
    });
    return Response.json({ accepted: true }, { status: 202 });
  }
  if (path === `${PROACTIVE_PATH}/unmute`) {
    return p.unmute() ? Response.json({ ok: true }) : Response.json({ error: "not_saved" }, { status: 500 });
  }
  if (path === `${PROACTIVE_PATH}/restore`) {
    const b = RestoreBody.safeParse(body);
    if (!b.success) return Response.json({ error: "bad_body" }, { status: 400 });
    return p.restore(b.data.key) ? Response.json({ ok: true }) : Response.json({ error: "not_saved" }, { status: 500 });
  }
  const m = ITEM_RE.exec(path);
  if (m) {
    const b = EventBody.safeParse(body);
    if (!b.success) return Response.json({ error: "bad_body" }, { status: 400 });
    const r = p.event(m[1] as string, b.data.event);
    return r.ok ? Response.json({ ok: true }) : Response.json({ error: r.error }, { status: r.status });
  }
  return Response.json({ error: "not_found" }, { status: 404 });
}

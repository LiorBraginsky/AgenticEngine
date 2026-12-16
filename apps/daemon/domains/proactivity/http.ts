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
 * The kernel router checks access before any handler here runs (route table in
 * @agentic/contracts), as for /settings: Host is loopback + bound port; an Origin, when present,
 * is on the overlay allowlist; bearer per-install token on every request except the CORS
 * preflight. Bodies are at most 4 KB (32 KB for /offer) and parsed with zod.
 */
import { z } from "zod";
import { claims, createSurfaceRouter, type Handler, type HttpSurfaceBinding } from "@agentic/kernel";
import { readJson } from "../settings/http-routes.js";
import type { TokenStore } from "../memory/token-store.js";
import { CARD_EVENTS, type Proactivity } from "./service.js";
import type { ProactiveOffer } from "./types.js";

export const PROACTIVE_PATH = "/proactive";
const MAX_BODY_BYTES = 4 * 1024;
/** An offer's text may be up to 4000 characters (cut to one sentence later); UTF-8 and JSON escapes need room. */
const MAX_OFFER_BYTES = 32 * 1024;

export function isProactivePath(pathname: string): boolean {
  return claims("proactive", pathname);
}

export interface ProactiveHttpDeps {
  proactivity: Proactivity;
  tokenStore: TokenStore;
}

const EventBody = z.object({ event: z.enum(CARD_EVENTS) }).strict();
const RestoreBody = z.object({ key: z.string().min(1).max(200) }).strict();

export async function handleProactiveHttp(req: Request, port: number, deps: ProactiveHttpDeps): Promise<Response> {
  return createSurfaceRouter("proactive", proactiveRoutes(deps), deps.tokenStore).handle(req, { hostPort: port });
}

const methodNotAllowed = (): Response => Response.json({ error: "method_not_allowed" }, { status: 405 });

/** A POST route that reads its JSON body (at most `maxBytes`) before anything else. */
function withBody(maxBytes: number, fn: (body: unknown, id: string) => Response): Handler {
  return async (req, { params }) => {
    const read = await readJson(req, maxBytes);
    return read.ok ? fn(read.body, params.id ?? "") : read.res;
  };
}

/** The speak-first routes, bound to the route table's ids. */
export function proactiveRoutes(deps: ProactiveHttpDeps): HttpSurfaceBinding<"proactive"> {
  const p = deps.proactivity;
  return {
    routes: {
      "proactive.list": (_req, { url }) => {
        const after = Number(url.searchParams.get("after") ?? "0");
        return Response.json(p.list(url.searchParams.get("epoch"), Number.isSafeInteger(after) && after >= 0 ? after : 0));
      },
      "proactive.status": async () => Response.json(await p.status()),
      "proactive.item": withBody(MAX_BODY_BYTES, (body, id) => {
        const b = EventBody.safeParse(body);
        if (!b.success) return Response.json({ error: "bad_body" }, { status: 400 });
        const r = p.event(id, b.data.event);
        return r.ok ? Response.json({ ok: true }) : Response.json({ error: r.error }, { status: r.status });
      }),
      // Never reads its body.
      "proactive.unmute": () => (p.unmute() ? Response.json({ ok: true }) : Response.json({ error: "not_saved" }, { status: 500 })),
      "proactive.restore": withBody(MAX_BODY_BYTES, (body) => {
        const b = RestoreBody.safeParse(body);
        if (!b.success) return Response.json({ error: "bad_body" }, { status: 400 });
        return p.restore(b.data.key) ? Response.json({ ok: true }) : Response.json({ error: "not_saved" }, { status: 500 });
      }),
      "proactive.offer": withBody(MAX_OFFER_BYTES, (body) => {
        // offer() parses the body itself (zod) and never throws; a speak attempt may take up to 30 s,
        // so the caller is not kept waiting for it.
        void p
          .offer(body as ProactiveOffer)
          .then((d) => {
            if (d.delivered === "dropped") console.error(`[proactivity] offer over HTTP dropped: ${d.reason}`);
          })
          .catch((err: unknown) => console.error("[proactivity] offer over HTTP failed:", err instanceof Error ? err.message : String(err)));
        return Response.json({ accepted: true }, { status: 202 });
      }),
    },
    // No route for the path and method: a known path's other method is 405. Quirk: so is any method
    // but POST on an unknown path (a GET too), and a POST there reads its body (4 KB) before its 404.
    fallback: async (req, { pathKnown }) => {
      if (pathKnown || req.method !== "POST") return methodNotAllowed();
      const read = await readJson(req, MAX_BODY_BYTES);
      return read.ok ? Response.json({ error: "not_found" }, { status: 404 }) : read.res;
    },
  };
}

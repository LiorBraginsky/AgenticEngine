import { z } from "zod";
import type { Handler, HttpSurfaceBinding } from "@agentic/kernel";
import { readJson } from "../settings/index.js";
import { CARD_EVENTS, type Proactivity } from "./service.js";
import type { ProactiveOffer } from "./types.js";

const MAX_BODY_BYTES = 4 * 1024;
const MAX_OFFER_BYTES = 32 * 1024;

export interface ProactiveHttpDeps {
  proactivity: Proactivity;
}

const EventBody = z.object({ event: z.enum(CARD_EVENTS) }).strict();
const RestoreBody = z.object({ key: z.string().min(1).max(200) }).strict();

const methodNotAllowed = (): Response => Response.json({ error: "method_not_allowed" }, { status: 405 });

function withBody(maxBytes: number, fn: (body: unknown, id: string) => Response): Handler {
  return async (req, { params }) => {
    const read = await readJson(req, maxBytes);
    return read.ok ? fn(read.body, params.id ?? "") : read.res;
  };
}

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
      "proactive.unmute": () => (p.unmute() ? Response.json({ ok: true }) : Response.json({ error: "not_saved" }, { status: 500 })),
      "proactive.restore": withBody(MAX_BODY_BYTES, (body) => {
        const b = RestoreBody.safeParse(body);
        if (!b.success) return Response.json({ error: "bad_body" }, { status: 400 });
        return p.restore(b.data.key) ? Response.json({ ok: true }) : Response.json({ error: "not_saved" }, { status: 500 });
      }),
      "proactive.offer": withBody(MAX_OFFER_BYTES, (body) => {
        void p
          .offer(body as ProactiveOffer)
          .then((d) => {
            if (d.delivered === "dropped") console.error(`[proactivity] offer over HTTP dropped: ${d.reason}`);
          })
          .catch((err: unknown) => console.error("[proactivity] offer over HTTP failed:", err instanceof Error ? err.message : String(err)));
        return Response.json({ accepted: true }, { status: 202 });
      }),
    },
    fallback: async (req, { pathKnown }) => {
      if (pathKnown || req.method !== "POST") return methodNotAllowed();
      const read = await readJson(req, MAX_BODY_BYTES);
      return read.ok ? Response.json({ error: "not_found" }, { status: 404 }) : read.res;
    },
  };
}

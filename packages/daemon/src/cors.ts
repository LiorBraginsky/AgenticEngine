/**
 * CORS reflection for the daemon's token-gated HTTP surfaces (/memory, /connectors).
 *
 * Only an allowlisted Origin (origin.ts) is reflected, never `*`. These are purely additive
 * response headers: the bearer-token gate on each surface is unchanged, and a preflight never
 * checks the token (a browser sends OPTIONS without credentials). Each surface decides for
 * itself whether a disallowed Origin is refused outright before reaching here.
 */
import { isOriginAllowed } from "./origin.js";

const CORS_ALLOW_HEADERS = "authorization, content-type";

/** `access-control-allow-origin` + `vary` iff the Origin is allowlisted; otherwise none. */
export function corsHeaders(origin: string | null): Record<string, string> {
  return isOriginAllowed(origin) ? { "access-control-allow-origin": origin as string, vary: "Origin" } : {};
}

/** 204 preflight answer for `methods` (e.g. "GET, POST, OPTIONS"); no CORS headers for a disallowed Origin. */
export function preflightResponse(origin: string | null, methods: string): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders(origin),
      "access-control-allow-methods": methods,
      "access-control-allow-headers": CORS_ALLOW_HEADERS,
      "access-control-max-age": "600",
    },
  });
}

/** Stamp the CORS reflection onto a route's response (in place) and return it. */
export function withCors(res: Response, origin: string | null): Response {
  for (const [k, v] of Object.entries(corsHeaders(origin))) res.headers.set(k, v);
  return res;
}

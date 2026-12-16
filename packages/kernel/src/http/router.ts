/**
 * The one place the daemon checks access. Every request goes through here: the route table
 * (@agentic/contracts) says which surface claims its path and which route answers it; the
 * surface's policy says which gates run, in which order, and what each refusal says. Domains
 * bind a handler to each route id and a fallback for paths or methods no route has; a route that
 * names a feature may be left unbound when the feature is off. The token verifier is injected, so
 * the kernel reaches no domain.
 */
import {
  CLAIM_ORDER,
  HTTP_ROUTES,
  SURFACES,
  type CheckBeforeTokenOf,
  type FeatureRouteIdOf,
  type HttpSurfaceId,
  type Refusal,
  type Route,
  type RouteId,
  type RouteIdOf,
  type RouteSpec,
  type SurfaceId,
  type SurfacePolicy,
} from "@agentic/contracts";
import { preflightResponse, withCors } from "./cors.js";
import { isOriginAllowed } from "./origin.js";

export interface TokenVerifier {
  /** The Authorization header as sent (`Bearer <token>`). */
  verify(authorization: string | null): boolean;
  /** The Sec-WebSocket-Protocol header as sent (the token itself). */
  verifyToken(subprotocol: string | null): boolean;
}

export interface RouteContext {
  readonly url: URL;
  /** The route's `:name` path parameters, as written in the path (not decoded). */
  readonly params: Readonly<Record<string, string>>;
}
export type Handler = (req: Request, ctx: RouteContext) => Response | Promise<Response>;
/** A handler with an input check; a surface may run the check before the token gate (SurfaceQuirks.checkBeforeToken). */
export interface CheckedBinding {
  readonly check: (req: Request, ctx: RouteContext) => Response | undefined;
  readonly handle: Handler;
}
export type HttpBinding = Handler | CheckedBinding;

export interface FallbackContext {
  readonly url: URL;
  /** Some route of the surface has this path (with another method). */
  readonly pathKnown: boolean;
}
/** What a surface answers when none of its routes has the path and method. */
export type Fallback = (req: Request, ctx: FallbackContext) => Response | Promise<Response>;

export interface HttpSurfaceBinding<S extends HttpSurfaceId> {
  /** A route its surface checks before the token must supply that check. */
  readonly routes: { readonly [I in RouteIdOf<S>]: I extends CheckBeforeTokenOf<S> ? CheckedBinding : HttpBinding };
  readonly fallback: Fallback;
}

export interface SocketBinding<D> {
  /** The feature switch, read on every upgrade; off answers the surface's `off` refusal. */
  readonly enabled?: () => boolean;
  /** The data the accepted socket carries. */
  readonly data: () => D;
}
export interface SocketSurfaceBinding<D> {
  /** Every route is bound but one whose feature is off: unbound, it answers the surface's `off` refusal. */
  readonly routes: { readonly [I in Exclude<RouteIdOf<"socket">, FeatureRouteIdOf<"socket">>]: SocketBinding<D> } & {
    readonly [I in FeatureRouteIdOf<"socket">]?: SocketBinding<D>;
  };
}

export type Bindings<D> = { readonly [S in HttpSurfaceId]: HttpSurfaceBinding<S> } & { readonly socket: SocketSurfaceBinding<D> };

/** The router's decision to accept a WebSocket: the caller performs the upgrade. */
export class Upgrade<D> {
  constructor(
    readonly route: RouteId,
    readonly data: D,
  ) {}
}

export interface HandleOptions {
  /** The parsed request URL, when the caller has it. */
  readonly url?: URL;
  /** The bound port for the Host guard. */
  readonly hostPort: number;
}

/** One surface alone: the Host guard runs with `hostPort`, or the caller states it has applied it already. */
export interface SurfaceHandleOptions {
  readonly url?: URL;
  readonly hostPort: number | typeof CALLER_GUARDED_HOST;
}
/** `hostPort` value of a single-surface call whose caller has applied the Host guard itself. */
export const CALLER_GUARDED_HOST = "caller-guarded";

export interface Router<D> {
  handle(req: Request, opts: HandleOptions): Response | Promise<Response> | Upgrade<D>;
}

export interface SurfaceRouter {
  handle(req: Request, opts: SurfaceHandleOptions): Promise<Response>;
}

// ── The table, compiled once ──────────────────────────────────────────────────────────────────

interface Compiled {
  readonly route: Route;
  readonly re: RegExp;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function compile(route: Route): Compiled {
  const params: Readonly<Record<string, string>> = "params" in route ? route.params : {};
  const trailing = SURFACES[route.surface].quirks.trailingSegments?.includes(route.id) === true;
  const source = route.path
    .split("/")
    .map((seg) => (seg.startsWith(":") ? `(?<${seg.slice(1)}>${params[seg.slice(1)] ?? "[^/]+"})` : escapeRe(seg)))
    .join("/");
  return { route, re: new RegExp(`^${source}${trailing ? "(?:/.*)?" : ""}$`) };
}

const COMPILED: ReadonlyMap<SurfaceId, readonly Compiled[]> = new Map(
  CLAIM_ORDER.map((s) => [s, HTTP_ROUTES.filter((r) => r.surface === s).map(compile)]),
);
const compiledOf = (s: SurfaceId): readonly Compiled[] => COMPILED.get(s) ?? [];

/** Whether `surface` claims `pathname` (as written, before any segment handling). */
export function claims(surface: SurfaceId, pathname: string): boolean {
  const p = SURFACES[surface];
  if (p.quirks.exactPathsOnly) return compiledOf(surface).some((c) => c.route.path === pathname);
  if (!p.claims) return false;
  return p.claims.exact.includes(pathname) || p.claims.prefixes.some((prefix) => pathname.startsWith(prefix));
}

/** The surface that answers `pathname`: the first in CLAIM_ORDER that claims it. */
export function surfaceOf(pathname: string): SurfaceId {
  return CLAIM_ORDER.find((s) => claims(s, pathname)) ?? "socket";
}

// ── Gates ─────────────────────────────────────────────────────────────────────────────────────

function refuse(r: Refusal): Response {
  return "text" in r ? new Response(r.text, { status: r.status }) : Response.json(r.json, { status: r.status });
}

function hostOk(req: Request, port: number): boolean {
  const host = req.headers.get("host") ?? "";
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

function logRefusal(policy: SurfacePolicy, route: RouteId | undefined, req: Request, url: URL): void {
  const log = policy.refusalLog;
  if (!log || (log.routes && (route === undefined || !log.routes.includes(route)))) return;
  // Never the credential: the path or the Origin, and the reason.
  const detail = log.detail === "path" ? { path: url.pathname } : { origin: req.headers.get("origin") };
  console.error(log.line, { ...detail, reason: "bad-or-missing-token" });
}

const segmentPath = (pathname: string): string => `/${pathname.split("/").filter((p) => p !== "").join("/")}`;

interface Match {
  readonly route: Route;
  readonly params: Readonly<Record<string, string>>;
}

function match(compiled: readonly Compiled[], method: string, path: string): Match | undefined {
  for (const c of compiled) {
    if (c.route.method !== method) continue;
    const m = c.re.exec(path);
    if (m) return { route: c.route, params: { ...m.groups } };
  }
  return undefined;
}

type LooseHttpBinding = { readonly routes: Readonly<Record<string, HttpBinding>>; readonly fallback: Fallback };

const handlerOf = (b: HttpBinding): Handler => (typeof b === "function" ? b : b.handle);

async function answerHttp(surface: HttpSurfaceId, binding: LooseHttpBinding, verifier: TokenVerifier, req: Request, url: URL, hostPort: number | undefined): Promise<Response> {
  const policy = SURFACES[surface];
  const { quirks } = policy;
  if (hostPort !== undefined && !quirks.noHostGuard && !hostOk(req, hostPort)) return refuse(policy.refusals.host);
  const compiled = compiledOf(surface);
  const path = quirks.segmentPaths ? segmentPath(url.pathname) : url.pathname;

  // A tokenless route has no Origin gate, no preflight and no CORS.
  const tokenless = compiled.find((c) => c.route.auth === "oauth-state" && c.re.test(path));
  if (tokenless) {
    const hit = match([tokenless], req.method, path);
    if (hit) return handlerOf(binding.routes[hit.route.id]!)(req, { url, params: hit.params });
    if (quirks.tokenlessWrongMethod) return refuse(quirks.tokenlessWrongMethod);
  }

  const origin = req.headers.get("origin");
  if (origin !== null && !isOriginAllowed(origin)) return refuse(policy.refusals.origin);
  if (req.method === "OPTIONS" && policy.preflight) return preflightResponse(origin, policy.preflight.methods, policy.preflight.headers);
  const stamp = (res: Response): Response => (policy.cors ? withCors(res, origin) : res);

  const hit = match(compiled, req.method, path);
  const fallback = async (): Promise<Response> => stamp(await binding.fallback(req, { url, pathKnown: compiled.some((c) => c.re.test(path)) }));
  if (!hit && quirks.fallbackBeforeToken) return fallback();
  const bound = hit ? binding.routes[hit.route.id] : undefined;
  const ctx: RouteContext = { url, params: hit?.params ?? {} };
  const checkFirst = hit !== undefined && quirks.checkBeforeToken?.includes(hit.route.id) === true;
  if (checkFirst && bound && typeof bound !== "function") {
    const early = bound.check(req, ctx);
    if (early) return stamp(early);
  }

  if (!verifier.verify(req.headers.get("authorization"))) {
    logRefusal(policy, hit?.route.id, req, url);
    return stamp(refuse(policy.refusals.token));
  }

  if (!bound) return fallback();
  if (!checkFirst && typeof bound !== "function") {
    const early = bound.check(req, ctx);
    if (early) return stamp(early);
  }
  return stamp(await handlerOf(bound)(req, ctx));
}

function answerSocket<D>(binding: SocketSurfaceBinding<D>, verifier: TokenVerifier, req: Request, url: URL, hostPort: number | undefined): Response | Upgrade<D> {
  const policy = SURFACES.socket;
  const { quirks } = policy;
  if (hostPort !== undefined && !quirks.noHostGuard && !hostOk(req, hostPort)) return refuse(policy.refusals.host);
  if (!verifier.verifyToken(req.headers.get("sec-websocket-protocol"))) {
    logRefusal(policy, undefined, req, url);
    return refuse(policy.refusals.token);
  }
  const compiled = compiledOf("socket");
  const route = compiled.find((c) => c.re.test(url.pathname))?.route ?? compiled.find((c) => c.route.id === quirks.unknownPathRoute)?.route;
  const off = policy.refusals.off;
  if (!route) return refuse(off);
  // Unbound: the route's feature is off (bindings are checked to be total for the other routes).
  const bound: SocketBinding<D> | undefined = (binding.routes as Readonly<Record<string, SocketBinding<D> | undefined>>)[route.id];
  const isOff = (): boolean => bound === undefined || (bound.enabled !== undefined && !bound.enabled());
  const featureFirst = quirks.featureBeforeOrigin?.includes(route.id) === true;
  if (featureFirst && isOff()) return refuse(off);
  const origin = req.headers.get("origin");
  const originOk = route.auth === "socket-local" ? origin === null : isOriginAllowed(origin);
  if (!originOk) return refuse(policy.refusals.origin);
  if (!featureFirst && isOff()) return refuse(off);
  if (bound === undefined) return refuse(off);
  return new Upgrade(route.id, bound.data());
}

// ── Routers ───────────────────────────────────────────────────────────────────────────────────

/** Throws unless every route of `surface` that names no feature is bound. */
function assertBound(surface: SurfaceId, routes: Readonly<Record<string, unknown>>): void {
  const table: readonly RouteSpec[] = HTTP_ROUTES;
  const missing = table.filter((r) => r.surface === surface && r.feature === undefined && routes[r.id] === undefined).map((r) => r.id);
  if (missing.length > 0) throw new Error(`[router] routes with no binding: ${missing.join(", ")}`);
}

/** The daemon's router: every surface of the table, each bound. */
export function createRouter<D>(bindings: Bindings<D>, verifier: TokenVerifier): Router<D> {
  for (const s of CLAIM_ORDER) assertBound(s, bindings[s].routes);
  return {
    handle(req, opts) {
      const url = opts.url ?? new URL(req.url);
      const surface = surfaceOf(url.pathname);
      if (surface === "socket") return answerSocket(bindings.socket, verifier, req, url, opts.hostPort);
      return answerHttp(surface, bindings[surface], verifier, req, url, opts.hostPort);
    },
  };
}

/** One HTTP surface alone: every request is taken as that surface's (the caller routed it there). */
export function createSurfaceRouter<S extends HttpSurfaceId>(surface: S, binding: HttpSurfaceBinding<S>, verifier: TokenVerifier): SurfaceRouter {
  assertBound(surface, binding.routes);
  return {
    handle: (req, opts) => answerHttp(surface, binding, verifier, req, opts.url ?? new URL(req.url), opts.hostPort === CALLER_GUARDED_HOST ? undefined : opts.hostPort),
  };
}

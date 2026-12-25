import {
  CLAIM_ORDER,
  HTTP_ROUTES,
  SURFACES,
  type FeatureRouteIdOf,
  type HttpSurfaceId,
  type Refusal,
  type Route,
  type RouteId,
  type RouteIdOf,
  type RouteSpec,
  type SurfaceId,
  type SurfacePolicy,
  type SwitchableSurfaceId,
} from "@agentic/contracts";
import { preflightResponse, withCors } from "./cors.js";
import { isOriginAllowed } from "./origin.js";

export interface TokenVerifier {
  verify(authorization: string | null): boolean;
  verifyToken(subprotocol: string | null): boolean;
}

export interface RouteContext {
  readonly url: URL;
  readonly params: Readonly<Record<string, string>>;
}
export type Handler = (req: Request, ctx: RouteContext) => Response | Promise<Response>;
export interface CheckedBinding {
  readonly check: (req: Request, ctx: RouteContext) => Response | undefined;
  readonly handle: Handler;
}
export type HttpBinding = Handler | CheckedBinding;

export interface FallbackContext {
  readonly url: URL;
  readonly pathKnown: boolean;
}
export type Fallback = (req: Request, ctx: FallbackContext) => Response | Promise<Response>;

export interface HttpSurfaceBinding<S extends HttpSurfaceId> {
  readonly routes: { readonly [I in RouteIdOf<S>]: HttpBinding };
  readonly fallback: Fallback;
}

export interface SocketBinding<D> {
  readonly enabled?: () => boolean;
  readonly data: () => D;
}
export interface SocketSurfaceBinding<D> {
  readonly routes: { readonly [I in Exclude<RouteIdOf<"socket">, FeatureRouteIdOf<"socket">>]: SocketBinding<D> } & {
    readonly [I in FeatureRouteIdOf<"socket">]?: SocketBinding<D>;
  };
}

export type Bindings<D> = { readonly [S in Exclude<HttpSurfaceId, SwitchableSurfaceId>]: HttpSurfaceBinding<S> } & {
  readonly [S in SwitchableSurfaceId]?: HttpSurfaceBinding<S>;
} & { readonly socket: SocketSurfaceBinding<D> };

export class Upgrade<D> {
  constructor(
    readonly route: RouteId,
    readonly data: D,
  ) {}
}

export interface HandleOptions {
  readonly url?: URL;
  readonly hostPort: number;
}

export interface SurfaceHandleOptions {
  readonly url?: URL;
  readonly hostPort: number | typeof CALLER_GUARDED_HOST;
}
export const CALLER_GUARDED_HOST = "caller-guarded";

export interface Router<D> {
  handle(req: Request, opts: HandleOptions): Response | Promise<Response> | Upgrade<D>;
}

export interface SurfaceRouter {
  handle(req: Request, opts: SurfaceHandleOptions): Promise<Response>;
}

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

export function claims(surface: SurfaceId, pathname: string): boolean {
  const p = SURFACES[surface];
  if (p.quirks.exactPathsOnly) return compiledOf(surface).some((c) => c.route.path === pathname);
  if (!p.claims) return false;
  return p.claims.exact.includes(pathname) || p.claims.prefixes.some((prefix) => pathname.startsWith(prefix));
}

export function surfaceOf(pathname: string): SurfaceId {
  return CLAIM_ORDER.find((s) => claims(s, pathname)) ?? "socket";
}

function refuse(r: Refusal): Response {
  return "text" in r ? new Response(r.text, { status: r.status }) : Response.json(r.json, { status: r.status });
}

function hostOk(req: Request, port: number): boolean {
  const host = req.headers.get("host") ?? "";
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

const MAX_LOGGED_CHARS = 80;

function logRefusal(policy: SurfacePolicy, route: RouteId | undefined, req: Request, url: URL): void {
  const log = policy.refusalLog;
  if (!log || (log.routes && (route === undefined || !log.routes.includes(route)))) return;
  const detail = log.detail === "path" ? { path: url.pathname.slice(0, MAX_LOGGED_CHARS) } : { origin: req.headers.get("origin")?.slice(0, MAX_LOGGED_CHARS) ?? null };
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

async function answerHttp(surface: HttpSurfaceId, binding: LooseHttpBinding | undefined, verifier: TokenVerifier, req: Request, url: URL, hostPort: number | undefined): Promise<Response> {
  const policy = SURFACES[surface];
  const { quirks } = policy;
  if (hostPort !== undefined && !hostOk(req, hostPort)) return refuse(policy.refusals.host);
  const compiled = compiledOf(surface);
  const path = quirks.segmentPaths ? segmentPath(url.pathname) : url.pathname;

  const tokenless = compiled.find((c) => c.route.auth === "oauth-state" && c.re.test(path));
  if (tokenless && binding) {
    const hit = match([tokenless], req.method, path);
    if (hit) return handlerOf(binding.routes[hit.route.id]!)(req, { url, params: hit.params });
    if (quirks.tokenlessWrongMethod) return refuse(quirks.tokenlessWrongMethod);
  }

  const origin = req.headers.get("origin");
  if (origin !== null && !isOriginAllowed(origin)) return refuse(policy.refusals.origin);
  if (req.method === "OPTIONS" && policy.preflight) return preflightResponse(origin, policy.preflight.methods, policy.preflight.headers);
  const stamp = (res: Response): Response => (policy.cors ? withCors(res, origin) : res);

  const hit = match(compiled, req.method, path);
  if (!verifier.verify(req.headers.get("authorization"))) {
    logRefusal(policy, hit?.route.id, req, url);
    return stamp(refuse(policy.refusals.token));
  }

  if (!binding) return stamp(refuse(policy.refusals.off ?? SURFACES.socket.refusals.off));
  const bound = hit ? binding.routes[hit.route.id] : undefined;
  if (!bound) return stamp(await binding.fallback(req, { url, pathKnown: compiled.some((c) => c.re.test(path)) }));
  const ctx: RouteContext = { url, params: hit?.params ?? {} };
  if (typeof bound !== "function") {
    const early = bound.check(req, ctx);
    if (early) return stamp(early);
  }
  return stamp(await handlerOf(bound)(req, ctx));
}

function answerSocket<D>(binding: SocketSurfaceBinding<D>, verifier: TokenVerifier, req: Request, url: URL, hostPort: number | undefined): Response | Upgrade<D> {
  const policy = SURFACES.socket;
  const { quirks } = policy;
  if (hostPort !== undefined && !hostOk(req, hostPort)) return refuse(policy.refusals.host);
  if (!verifier.verifyToken(req.headers.get("sec-websocket-protocol"))) {
    logRefusal(policy, undefined, req, url);
    return refuse(policy.refusals.token);
  }
  const route = compiledOf("socket").find((c) => c.re.test(url.pathname))?.route;
  const off = policy.refusals.off;
  if (!route) return refuse(off);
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

function assertBound(surface: SurfaceId, routes: Readonly<Record<string, unknown>>): void {
  const table: readonly RouteSpec[] = HTTP_ROUTES;
  const missing = table.filter((r) => r.surface === surface && r.feature === undefined && routes[r.id] === undefined).map((r) => r.id);
  if (missing.length > 0) throw new Error(`[router] routes with no binding: ${missing.join(", ")}`);
}

function urlOf(req: Request): URL | undefined {
  try {
    return new URL(req.url);
  } catch {
    return undefined;
  }
}

export function createRouter<D>(bindings: Bindings<D>, verifier: TokenVerifier): Router<D> {
  for (const s of CLAIM_ORDER) {
    const binding = bindings[s];
    if (binding || s === "socket" || SURFACES[s].refusals.off === undefined) assertBound(s, binding?.routes ?? {});
  }
  return {
    handle(req, opts) {
      const url = opts.url ?? urlOf(req);
      if (url === undefined) return refuse(SURFACES.socket.refusals.host);
      const surface = surfaceOf(url.pathname);
      if (surface === "socket") return answerSocket(bindings.socket, verifier, req, url, opts.hostPort);
      return answerHttp(surface, bindings[surface], verifier, req, url, opts.hostPort);
    },
  };
}

export function createSurfaceRouter<S extends HttpSurfaceId>(surface: S, binding: HttpSurfaceBinding<S>, verifier: TokenVerifier): SurfaceRouter {
  assertBound(surface, binding.routes);
  return {
    handle: async (req, opts) => {
      const url = opts.url ?? urlOf(req);
      if (url === undefined) return refuse(SURFACES[surface].refusals.host);
      return answerHttp(surface, binding, verifier, req, url, opts.hostPort === CALLER_GUARDED_HOST ? undefined : opts.hostPort);
    },
  };
}

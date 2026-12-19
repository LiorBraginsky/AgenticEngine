/**
 * The daemon's route table: every HTTP route and WebSocket path it answers, with its auth level,
 * and per surface the access policy the kernel router applies. Pure data: no handlers, no
 * runtime imports. The daemon binds a handler to each route id; the overlay's client can be
 * derived from the same table.
 */

/**
 * Who may call a route:
 * - `token`: the bearer token in Authorization; an Origin, when present, must be allowlisted.
 * - `oauth-state`: no token by design (a browser redirect cannot carry one); the handler checks a
 *   pending one-time state.
 * - `socket`: the token as the WebSocket subprotocol and an allowlisted Origin.
 * - `socket-local`: the token as the subprotocol and no Origin at all (a local process).
 */
export const AUTH_LEVELS = ["token", "oauth-state", "socket", "socket-local"] as const;
export type AuthLevel = (typeof AUTH_LEVELS)[number];

export const SURFACE_IDS = ["connectors", "memory", "rituals", "settings", "proactive", "socket"] as const;
export type SurfaceId = (typeof SURFACE_IDS)[number];
export type HttpSurfaceId = Exclude<SurfaceId, "socket">;

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * The features that gate a route and are decided once, when the daemon starts. A route naming a
 * feature needs no binding: unbound, the router answers its surface's `off` refusal at the point
 * of the gate order where the feature switch is read today.
 */
export const FEATURE_IDS = ["external-agents"] as const;
export type FeatureId = (typeof FEATURE_IDS)[number];

interface RouteSpecBase {
  readonly surface: SurfaceId;
  readonly method: HttpMethod;
  /** The path; a `:name` segment is a parameter of one segment unless `params` gives its pattern. */
  readonly path: string;
  /** A parameter's own pattern (regular expression source, no anchors). */
  readonly params?: Readonly<Record<string, string>>;
}

/** The one tokenless route; `oauth-state` on any other id does not compile. */
export const OAUTH_STATE_ROUTE_ID = "connectors.oauth-callback";

/**
 * A route: `id` is its stable name (handlers are bound to it), `auth` who may call it, `feature`
 * the start-time feature it belongs to. Only socket routes name one: only the socket surface has
 * an `off` refusal.
 */
export type RouteSpec = RouteSpecBase &
  (
    | { readonly id: typeof OAUTH_STATE_ROUTE_ID; readonly auth: "oauth-state" }
    | { readonly id: string; readonly auth: Exclude<AuthLevel, "oauth-state"> }
  ) &
  ({ readonly surface: HttpSurfaceId; readonly feature?: never } | { readonly surface: "socket"; readonly feature?: FeatureId });

/** In each surface, the first route whose method and path match answers. */
export const HTTP_ROUTES = [
  { id: "connectors.oauth-callback", surface: "connectors", method: "GET", path: "/connectors/oauth/callback", auth: "oauth-state" },
  { id: "connectors.list", surface: "connectors", method: "GET", path: "/connectors", auth: "token" },
  { id: "connectors.add", surface: "connectors", method: "POST", path: "/connectors", auth: "token" },
  { id: "connectors.import", surface: "connectors", method: "POST", path: "/connectors/import/claude-desktop", auth: "token" },
  { id: "connectors.apps-call", surface: "connectors", method: "POST", path: "/connectors/apps/call", auth: "token" },
  { id: "connectors.open-link", surface: "connectors", method: "POST", path: "/connectors/open-link", auth: "token" },
  { id: "connectors.catalog", surface: "connectors", method: "GET", path: "/connectors/catalog", auth: "token" },
  { id: "connectors.catalog-add", surface: "connectors", method: "POST", path: "/connectors/catalog/:entry/add", params: { entry: "[a-z0-9-]{1,24}" }, auth: "token" },
  { id: "connectors.oauth-start", surface: "connectors", method: "POST", path: "/connectors/:id/oauth/start", auth: "token" },
  { id: "connectors.check", surface: "connectors", method: "POST", path: "/connectors/:id/check", auth: "token" },
  { id: "connectors.update", surface: "connectors", method: "PATCH", path: "/connectors/:id", auth: "token" },
  { id: "connectors.remove", surface: "connectors", method: "DELETE", path: "/connectors/:id", auth: "token" },

  { id: "memory.threads", surface: "memory", method: "GET", path: "/memory/threads", auth: "token" },
  { id: "memory.thread", surface: "memory", method: "GET", path: "/memory/thread/:id", params: { id: ".+" }, auth: "token" },
  { id: "memory.forget", surface: "memory", method: "POST", path: "/memory/forget", auth: "token" },
  { id: "memory.edit", surface: "memory", method: "POST", path: "/memory/edit", auth: "token" },
  { id: "memory.conversation", surface: "memory", method: "GET", path: "/memory/conversation", auth: "token" },
  { id: "memory.facts", surface: "memory", method: "GET", path: "/memory/facts", auth: "token" },

  { id: "rituals.view", surface: "rituals", method: "GET", path: "/rituals", auth: "token" },
  { id: "rituals.create", surface: "rituals", method: "POST", path: "/rituals", auth: "token" },
  { id: "rituals.run-start", surface: "rituals", method: "POST", path: "/rituals/runs/:id/start", auth: "token" },
  { id: "rituals.run-skip", surface: "rituals", method: "POST", path: "/rituals/runs/:id/skip", auth: "token" },
  { id: "rituals.delete", surface: "rituals", method: "POST", path: "/rituals/:id/delete", auth: "token" },
  { id: "rituals.update", surface: "rituals", method: "POST", path: "/rituals/:id", auth: "token" },
  { id: "commitments.delete", surface: "rituals", method: "POST", path: "/commitments/:id/delete", auth: "token" },
  { id: "commitments.update", surface: "rituals", method: "POST", path: "/commitments/:id", auth: "token" },

  { id: "settings.view", surface: "settings", method: "GET", path: "/settings", auth: "token" },
  { id: "settings.save", surface: "settings", method: "PUT", path: "/settings", auth: "token" },
  { id: "settings.key", surface: "settings", method: "POST", path: "/settings/key", auth: "token" },
  { id: "settings.voice-models", surface: "settings", method: "GET", path: "/settings/voice-models", auth: "token" },
  { id: "settings.voice-models-download", surface: "settings", method: "POST", path: "/settings/voice-models/download", auth: "token" },
  { id: "settings.voice-models-remove", surface: "settings", method: "POST", path: "/settings/voice-models/remove", auth: "token" },
  { id: "settings.local-models", surface: "settings", method: "GET", path: "/settings/local-models", auth: "token" },
  { id: "settings.remote-models", surface: "settings", method: "GET", path: "/settings/remote-models", auth: "token" },
  { id: "settings.engine-models", surface: "settings", method: "GET", path: "/settings/engine-models", auth: "token" },
  { id: "settings.engine-models-download", surface: "settings", method: "POST", path: "/settings/engine-models/download", auth: "token" },
  { id: "settings.engine-models-remove", surface: "settings", method: "POST", path: "/settings/engine-models/remove", auth: "token" },
  { id: "settings.engine-models-add", surface: "settings", method: "POST", path: "/settings/engine-models/add", auth: "token" },
  { id: "settings.model-catalog", surface: "settings", method: "GET", path: "/settings/model-catalog", auth: "token" },
  { id: "settings.turns", surface: "settings", method: "GET", path: "/settings/turns", auth: "token" },

  { id: "proactive.list", surface: "proactive", method: "GET", path: "/proactive", auth: "token" },
  { id: "proactive.status", surface: "proactive", method: "GET", path: "/proactive/status", auth: "token" },
  { id: "proactive.item", surface: "proactive", method: "POST", path: "/proactive/items/:id", params: { id: "[0-9a-f-]{36}" }, auth: "token" },
  { id: "proactive.unmute", surface: "proactive", method: "POST", path: "/proactive/unmute", auth: "token" },
  { id: "proactive.restore", surface: "proactive", method: "POST", path: "/proactive/restore", auth: "token" },
  { id: "proactive.offer", surface: "proactive", method: "POST", path: "/proactive/offer", auth: "token" },

  { id: "socket.main", surface: "socket", method: "GET", path: "/", auth: "socket" },
  { id: "socket.voice", surface: "socket", method: "GET", path: "/voice", auth: "socket" },
  { id: "socket.bridge", surface: "socket", method: "GET", path: "/bridge", auth: "socket-local", feature: "external-agents" },
] as const satisfies readonly RouteSpec[];

export type Route = (typeof HTTP_ROUTES)[number];
export type RouteId = Route["id"];
export type RouteIdOf<S extends SurfaceId> = Extract<Route, { surface: S }>["id"];
/** The routes of surface `S` that name a feature: their binding may be left out. */
export type FeatureRouteIdOf<S extends SurfaceId> = Extract<Route, { surface: S; feature: FeatureId }>["id"];

/** A fixed refusal: plain text or a JSON object. */
export type Refusal =
  | { readonly status: number; readonly text: string }
  | { readonly status: number; readonly json: Readonly<Record<string, string>> };

/**
 * Today's differences between surfaces, kept so every answer stays byte-exact. Each entry is one
 * behaviour a later fix can remove on its own.
 */
export interface SurfaceQuirks {
  /** Paths are split on "/" with empty segments dropped before they are matched (rituals). */
  readonly segmentPaths?: true;
  /** Routes that also match with more segments after their pattern (rituals run start/skip). */
  readonly trailingSegments?: readonly RouteId[];
  /** The tokenless route's path with another method: refused right after the Host guard, before the Origin gate and the preflight (connectors). */
  readonly tokenlessWrongMethod?: Refusal;
  /** Socket routes whose feature switch is read before the Origin rule (bridge; voice reads it after). */
  readonly featureBeforeOrigin?: readonly RouteId[];
  /** The surface claims only the exact paths of its routes, not its prefixes (settings). */
  readonly exactPathsOnly?: true;
}

/** Every surface checks first that the Host header is 127.0.0.1 or localhost with the bound port. */
export interface SurfacePolicy {
  /** Paths the surface answers: exact paths and prefixes (a prefix ends in "/"). Absent with `quirks.exactPathsOnly`, where the route paths are the claims. */
  readonly claims?: { readonly exact: readonly string[]; readonly prefixes: readonly string[] };
  /** Allowlisted Origins are reflected (CORS) on every answer past the Origin gate. */
  readonly cors: boolean;
  /** The CORS preflight (answered before the token, which a preflight never carries). */
  readonly preflight: { readonly methods: string; readonly headers: string } | null;
  readonly refusals: { readonly host: Refusal; readonly origin: Refusal; readonly token: Refusal };
  /** Token refusals that are logged, with the path or the Origin (never the credential). All when `routes` is absent. */
  readonly refusalLog?: { readonly line: string; readonly detail: "path" | "origin"; readonly routes?: readonly RouteId[] };
  readonly quirks: SurfaceQuirks;
}

/** The socket surface: its refusal when a socket's feature is off is part of its policy. */
export interface SocketSurfacePolicy extends SurfacePolicy {
  readonly refusals: SurfacePolicy["refusals"] & { readonly off: Refusal };
}

export type SurfacePolicies = { readonly [S in HttpSurfaceId]: SurfacePolicy } & { readonly socket: SocketSurfacePolicy };

const FORBIDDEN_HOST: Refusal = { status: 403, text: "forbidden host" };
const FORBIDDEN_ORIGIN: Refusal = { status: 403, text: "Forbidden origin" };
const UNAUTHORIZED: Refusal = { status: 401, json: { error: "Unauthorized" } };
const CORS_HEADERS = "authorization, content-type";

const SURFACE_POLICIES = {
  connectors: {
    claims: { exact: ["/connectors"], prefixes: ["/connectors/"] },
    cors: true,
    preflight: { methods: "GET, POST, PATCH, DELETE, OPTIONS", headers: CORS_HEADERS },
    refusals: { host: FORBIDDEN_HOST, origin: { status: 403, json: { error: "forbidden_origin" } }, token: { status: 401, json: { error: "unauthorized" } } },
    refusalLog: { line: "[connectors-http] rejected:", detail: "path" },
    quirks: { tokenlessWrongMethod: { status: 405, json: { error: "method_not_allowed" } } },
  },
  memory: {
    claims: { exact: [], prefixes: ["/memory/"] },
    cors: true,
    preflight: { methods: "GET, POST, OPTIONS", headers: CORS_HEADERS },
    refusals: { host: FORBIDDEN_HOST, origin: FORBIDDEN_ORIGIN, token: UNAUTHORIZED },
    refusalLog: { line: "[memory-http] read rejected:", detail: "path", routes: ["memory.threads", "memory.thread", "memory.conversation", "memory.facts"] },
    quirks: {},
  },
  rituals: {
    claims: { exact: ["/rituals"], prefixes: ["/rituals/", "/commitments/"] },
    cors: true,
    preflight: { methods: "GET, POST, OPTIONS", headers: CORS_HEADERS },
    refusals: { host: FORBIDDEN_HOST, origin: FORBIDDEN_ORIGIN, token: UNAUTHORIZED },
    quirks: { segmentPaths: true, trailingSegments: ["rituals.run-start", "rituals.run-skip"] },
  },
  settings: {
    cors: true,
    preflight: { methods: "GET, PUT, POST, OPTIONS", headers: `${CORS_HEADERS}, if-match` },
    refusals: { host: FORBIDDEN_HOST, origin: FORBIDDEN_ORIGIN, token: UNAUTHORIZED },
    quirks: { exactPathsOnly: true },
  },
  proactive: {
    claims: { exact: ["/proactive"], prefixes: ["/proactive/"] },
    cors: true,
    preflight: { methods: "GET, POST, OPTIONS", headers: CORS_HEADERS },
    refusals: { host: FORBIDDEN_HOST, origin: FORBIDDEN_ORIGIN, token: UNAUTHORIZED },
    quirks: {},
  },
  // Every path no other surface claims. Its refusals never carried CORS headers.
  socket: {
    claims: { exact: [], prefixes: ["/"] },
    cors: false,
    preflight: null,
    refusals: { host: FORBIDDEN_HOST, origin: FORBIDDEN_ORIGIN, token: { status: 401, text: "Unauthorized" }, off: { status: 404, text: "Not found" } },
    refusalLog: { line: "[daemon] WS upgrade rejected:", detail: "origin" },
    quirks: { featureBeforeOrigin: ["socket.bridge"] },
  },
} as const satisfies SurfacePolicies;

export const SURFACES: SurfacePolicies = SURFACE_POLICIES;

/** The order in which surfaces claim a path; the socket takes what is left. */
export const CLAIM_ORDER: readonly SurfaceId[] = ["connectors", "memory", "rituals", "settings", "proactive", "socket"];

/** Freezes `value` and everything it holds, so the policy cannot be changed at run time. */
function deepFreeze(value: unknown): void {
  if (typeof value !== "object" || value === null) return;
  for (const inner of Object.values(value)) deepFreeze(inner);
  Object.freeze(value);
}
deepFreeze(HTTP_ROUTES);
deepFreeze(SURFACE_POLICIES);
deepFreeze(CLAIM_ORDER);
deepFreeze(FEATURE_IDS);

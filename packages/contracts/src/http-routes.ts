export const AUTH_LEVELS = ["token", "oauth-state", "socket", "socket-local"] as const;
export type AuthLevel = (typeof AUTH_LEVELS)[number];

export const SURFACE_IDS = ["connectors", "memory", "rituals", "settings", "proactive", "tasks", "socket"] as const;
export type SurfaceId = (typeof SURFACE_IDS)[number];
export type HttpSurfaceId = Exclude<SurfaceId, "socket">;

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export const FEATURE_IDS = ["external-agents"] as const;
export type FeatureId = (typeof FEATURE_IDS)[number];

interface RouteSpecBase {
  readonly surface: SurfaceId;
  readonly method: HttpMethod;
  readonly path: string;
  readonly params?: Readonly<Record<string, string>>;
}

const UUID_PARAM = { id: "[0-9a-f-]{36}" } as const;

export const OAUTH_STATE_ROUTE_ID = "connectors.oauth-callback";

export type RouteSpec = RouteSpecBase &
  (
    | { readonly id: typeof OAUTH_STATE_ROUTE_ID; readonly auth: "oauth-state" }
    | { readonly id: string; readonly auth: Exclude<AuthLevel, "oauth-state"> }
  ) &
  ({ readonly surface: HttpSurfaceId; readonly feature?: never } | { readonly surface: "socket"; readonly feature?: FeatureId });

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
  { id: "memory.now", surface: "memory", method: "GET", path: "/memory/now", auth: "token" },
  { id: "memory.now-remove", surface: "memory", method: "POST", path: "/memory/now/remove", auth: "token" },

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
  { id: "settings.key-remove", surface: "settings", method: "POST", path: "/settings/key/remove", auth: "token" },
  { id: "settings.voice-models", surface: "settings", method: "GET", path: "/settings/voice-models", auth: "token" },
  { id: "settings.voice-models-download", surface: "settings", method: "POST", path: "/settings/voice-models/download", auth: "token" },
  { id: "settings.voice-models-stop", surface: "settings", method: "POST", path: "/settings/voice-models/stop", auth: "token" },
  { id: "settings.voice-models-remove", surface: "settings", method: "POST", path: "/settings/voice-models/remove", auth: "token" },
  { id: "settings.voice-services", surface: "settings", method: "GET", path: "/settings/voice-services", auth: "token" },
  { id: "settings.voice-services-voices", surface: "settings", method: "GET", path: "/settings/voice-services/voices", auth: "token" },
  { id: "settings.voice-sample", surface: "settings", method: "GET", path: "/settings/voice-sample", auth: "token" },
  { id: "settings.local-models", surface: "settings", method: "GET", path: "/settings/local-models", auth: "token" },
  { id: "settings.remote-models", surface: "settings", method: "GET", path: "/settings/remote-models", auth: "token" },
  { id: "settings.engine-models", surface: "settings", method: "GET", path: "/settings/engine-models", auth: "token" },
  { id: "settings.engine-models-download", surface: "settings", method: "POST", path: "/settings/engine-models/download", auth: "token" },
  { id: "settings.engine-models-remove", surface: "settings", method: "POST", path: "/settings/engine-models/remove", auth: "token" },
  { id: "settings.engine-models-add", surface: "settings", method: "POST", path: "/settings/engine-models/add", auth: "token" },
  { id: "settings.model-catalog", surface: "settings", method: "GET", path: "/settings/model-catalog", auth: "token" },
  { id: "settings.usage", surface: "settings", method: "GET", path: "/settings/usage", auth: "token" },
  { id: "settings.turns", surface: "settings", method: "GET", path: "/settings/turns", auth: "token" },
  { id: "settings.rules", surface: "settings", method: "GET", path: "/settings/rules", auth: "token" },
  { id: "settings.rules-answer", surface: "settings", method: "POST", path: "/settings/rules/answer", auth: "token" },
  { id: "settings.rules-edit", surface: "settings", method: "POST", path: "/settings/rules/edit", auth: "token" },
  { id: "settings.open", surface: "settings", method: "POST", path: "/settings/open", auth: "token" },

  { id: "proactive.list", surface: "proactive", method: "GET", path: "/proactive", auth: "token" },
  { id: "proactive.status", surface: "proactive", method: "GET", path: "/proactive/status", auth: "token" },
  { id: "proactive.item", surface: "proactive", method: "POST", path: "/proactive/items/:id", params: { id: "[0-9a-f-]{36}" }, auth: "token" },
  { id: "proactive.unmute", surface: "proactive", method: "POST", path: "/proactive/unmute", auth: "token" },
  { id: "proactive.restore", surface: "proactive", method: "POST", path: "/proactive/restore", auth: "token" },
  { id: "proactive.offer", surface: "proactive", method: "POST", path: "/proactive/offer", auth: "token" },

  { id: "tasks.list", surface: "tasks", method: "GET", path: "/tasks", auth: "token" },
  { id: "tasks.mode", surface: "tasks", method: "POST", path: "/tasks/mode", auth: "token" },
  { id: "tasks.folders", surface: "tasks", method: "GET", path: "/tasks/folders", auth: "token" },
  { id: "tasks.folders-remove", surface: "tasks", method: "POST", path: "/tasks/folders/remove", auth: "token" },
  { id: "tasks.view", surface: "tasks", method: "GET", path: "/tasks/:id", params: UUID_PARAM, auth: "token" },
  { id: "tasks.answer", surface: "tasks", method: "POST", path: "/tasks/:id/answer", params: UUID_PARAM, auth: "token" },
  { id: "tasks.stop", surface: "tasks", method: "POST", path: "/tasks/:id/stop", params: UUID_PARAM, auth: "token" },
  { id: "tasks.continue", surface: "tasks", method: "POST", path: "/tasks/:id/continue", params: UUID_PARAM, auth: "token" },
  { id: "tasks.thinking", surface: "tasks", method: "POST", path: "/tasks/:id/thinking", params: UUID_PARAM, auth: "token" },
  { id: "tasks.message", surface: "tasks", method: "POST", path: "/tasks/:id/message", params: UUID_PARAM, auth: "token" },
  { id: "tasks.open-file", surface: "tasks", method: "POST", path: "/tasks/:id/open-file", params: UUID_PARAM, auth: "token" },

  { id: "socket.main", surface: "socket", method: "GET", path: "/", auth: "socket" },
  { id: "socket.voice", surface: "socket", method: "GET", path: "/voice", auth: "socket" },
  { id: "socket.bridge", surface: "socket", method: "GET", path: "/bridge", auth: "socket-local", feature: "external-agents" },
] as const satisfies readonly RouteSpec[];

export type Route = (typeof HTTP_ROUTES)[number];
export type RouteId = Route["id"];
export type RouteIdOf<S extends SurfaceId> = Extract<Route, { surface: S }>["id"];
export type FeatureRouteIdOf<S extends SurfaceId> = Extract<Route, { surface: S; feature: FeatureId }>["id"];

export type Refusal =
  | { readonly status: number; readonly text: string }
  | { readonly status: number; readonly json: Readonly<Record<string, string>> };

export interface SurfaceQuirks {
  readonly segmentPaths?: true;
  readonly trailingSegments?: readonly RouteId[];
  readonly tokenlessWrongMethod?: Refusal;
  readonly featureBeforeOrigin?: readonly RouteId[];
  readonly exactPathsOnly?: true;
}

export interface SurfacePolicy {
  readonly claims?: { readonly exact: readonly string[]; readonly prefixes: readonly string[] };
  readonly cors: boolean;
  readonly preflight: { readonly methods: string; readonly headers: string } | null;
  readonly refusals: { readonly host: Refusal; readonly origin: Refusal; readonly token: Refusal; readonly off?: Refusal };
  readonly refusalLog?: { readonly line: string; readonly detail: "path" | "origin"; readonly routes?: readonly RouteId[] };
  readonly quirks: SurfaceQuirks;
}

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
    refusalLog: { line: "[memory-http] read rejected:", detail: "path", routes: ["memory.threads", "memory.thread", "memory.conversation", "memory.facts", "memory.now"] },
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
  tasks: {
    claims: { exact: ["/tasks"], prefixes: ["/tasks/"] },
    cors: true,
    preflight: { methods: "GET, POST, OPTIONS", headers: CORS_HEADERS },
    refusals: { host: FORBIDDEN_HOST, origin: FORBIDDEN_ORIGIN, token: UNAUTHORIZED, off: { status: 404, json: { error: "not_found" } } },
    quirks: {},
  },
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

export type SwitchableSurfaceId = {
  [S in HttpSurfaceId]: (typeof SURFACE_POLICIES)[S]["refusals"] extends { readonly off: Refusal } ? S : never;
}[HttpSurfaceId];

export const CLAIM_ORDER: readonly SurfaceId[] = ["connectors", "memory", "rituals", "settings", "proactive", "tasks", "socket"];

function deepFreeze(value: unknown): void {
  if (typeof value !== "object" || value === null) return;
  for (const inner of Object.values(value)) deepFreeze(inner);
  Object.freeze(value);
}
deepFreeze(HTTP_ROUTES);
deepFreeze(SURFACE_POLICIES);
deepFreeze(CLAIM_ORDER);
deepFreeze(FEATURE_IDS);

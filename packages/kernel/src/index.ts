/** The kernel: the daemon's shared machinery below the domains. It imports only @agentic/contracts. */
export { ALLOWED_ORIGINS, isOriginAllowed } from "./http/origin.js";
export { corsHeaders, preflightResponse, withCors } from "./http/cors.js";
export {
  CALLER_GUARDED_HOST,
  claims,
  createRouter,
  createSurfaceRouter,
  surfaceOf,
  Upgrade,
  type Bindings,
  type CheckedBinding,
  type Fallback,
  type FallbackContext,
  type Handler,
  type HandleOptions,
  type HttpBinding,
  type HttpSurfaceBinding,
  type RouteContext,
  type Router,
  type SocketBinding,
  type SurfaceHandleOptions,
  type SocketSurfaceBinding,
  type SurfaceRouter,
  type TokenVerifier,
} from "./http/router.js";

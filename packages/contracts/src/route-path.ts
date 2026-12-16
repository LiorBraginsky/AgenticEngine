/**
 * A route's method and path, built from the route table alone, so a client needs only a route id.
 * Pure: it reads the table and nothing else.
 */
import { HTTP_ROUTES, type HttpMethod, type Route, type RouteId } from "./http-routes.js";

/** The `:name` parameters of a path template. */
type ParamNames<P extends string> = P extends `${string}:${infer Name}/${infer Rest}`
  ? Name | ParamNames<`/${Rest}`>
  : P extends `${string}:${infer Name}`
    ? Name
    : never;

/** The route spec of `I`. */
export type RouteOf<I extends RouteId> = Extract<Route, { id: I }>;

/** The parameter names of route `I` (never when it has none). */
export type RouteParamName<I extends RouteId> = ParamNames<RouteOf<I>["path"]>;

/** The parameters `pathOf` takes for route `I`: each `:name` of its path, as a string. */
export type RouteParams<I extends RouteId> = { readonly [K in RouteParamName<I>]: string };

/** A route with no parameter takes no second argument; one with parameters must get them all. */
export type PathArgs<I extends RouteId> = [RouteParamName<I>] extends [never] ? [] : [params: RouteParams<I>];

const BY_ID: ReadonlyMap<string, Route> = new Map(HTTP_ROUTES.map((r) => [r.id, r]));

/** The frozen route spec of `id`. Throws on an id the table does not have. */
export function routeOf<I extends RouteId>(id: I): RouteOf<I> {
  const route = BY_ID.get(id);
  if (route === undefined) throw new Error(`[route-path] unknown route id: ${String(id)}`);
  return route as RouteOf<I>;
}

/** The method of route `id`. */
export function methodOf<I extends RouteId>(id: I): RouteOf<I>["method"] {
  const method: HttpMethod = routeOf(id).method;
  return method as RouteOf<I>["method"];
}

/** Encodes one parameter value; a lone surrogate is refused with the same error style as the rest. */
function encodeParam(routeId: string, name: string, value: string): string {
  try {
    return encodeURIComponent(value);
  } catch (err) {
    if (err instanceof URIError) throw new Error(`[route-path] ${routeId}: parameter "${name}" is not well-formed Unicode`);
    throw err;
  }
}

/**
 * The path of route `id`, each `:name` segment replaced by `encodeURIComponent(params[name])`.
 * The router does not decode parameters, so a handler sees the encoded value. Throws on an unknown
 * id; on a parameter that is missing (own properties only), empty or not a string; on a value that
 * is exactly "." or ".." (URL parsing resolves it as a dot segment and the request lands on
 * another route), whatever the route's pattern; and on a value that is not well-formed Unicode.
 */
export function pathOf<I extends RouteId>(id: I, ...args: PathArgs<I>): string {
  const route = routeOf(id);
  const params: Readonly<Record<string, unknown>> = args[0] ?? {};
  return route.path
    .split("/")
    .map((seg) => {
      if (!seg.startsWith(":")) return seg;
      const name = seg.slice(1);
      const value = Object.hasOwn(params, name) ? params[name] : undefined;
      if (typeof value !== "string" || value === "") throw new Error(`[route-path] ${route.id}: parameter "${name}" is missing or empty`);
      if (value === "." || value === "..") throw new Error(`[route-path] ${route.id}: parameter "${name}" is a dot segment ("${value}")`);
      return encodeParam(route.id, name, value);
    })
    .join("/");
}

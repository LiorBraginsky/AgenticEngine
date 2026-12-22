import { HTTP_ROUTES, type HttpMethod, type Route, type RouteId } from "./http-routes.js";

type ParamNames<P extends string> = P extends `${string}:${infer Name}/${infer Rest}`
  ? Name | ParamNames<`/${Rest}`>
  : P extends `${string}:${infer Name}`
    ? Name
    : never;

export type RouteOf<I extends RouteId> = Extract<Route, { id: I }>;

export type RouteParamName<I extends RouteId> = ParamNames<RouteOf<I>["path"]>;

export type RouteParams<I extends RouteId> = { readonly [K in RouteParamName<I>]: string };

export type PathArgs<I extends RouteId> = [RouteParamName<I>] extends [never] ? [] : [params: RouteParams<I>];

const BY_ID: ReadonlyMap<string, Route> = new Map(HTTP_ROUTES.map((r) => [r.id, r]));

export function routeOf<I extends RouteId>(id: I): RouteOf<I> {
  const route = BY_ID.get(id);
  if (route === undefined) throw new Error(`[route-path] unknown route id: ${String(id)}`);
  return route as RouteOf<I>;
}

export function methodOf<I extends RouteId>(id: I): RouteOf<I>["method"] {
  const method: HttpMethod = routeOf(id).method;
  return method as RouteOf<I>["method"];
}

function encodeParam(routeId: string, name: string, value: string): string {
  try {
    return encodeURIComponent(value);
  } catch (err) {
    if (err instanceof URIError) throw new Error(`[route-path] ${routeId}: parameter "${name}" is not well-formed Unicode`);
    throw err;
  }
}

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

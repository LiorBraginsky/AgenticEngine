/**
 * pathOf against the REAL router: for every route in the table, the path pathOf builds, requested
 * with the route's method, is answered by that same route id. Fake handlers record which route
 * answered and the parameters it saw; the verifier accepts everything (access is not under test).
 */
import { describe, expect, test } from "bun:test";
import { HTTP_ROUTES, methodOf, pathOf, routeOf, type HttpSurfaceId, type RouteId } from "@agentic/contracts";
import { createRouter, Upgrade, type Bindings, type HttpBinding, type HttpSurfaceBinding } from "./router.js";

const PORT = 7777;
const OVERLAY = "tauri://localhost";
const UUID = "0b5c2f3e-8a3b-4c1d-9e2f-1a2b3c4d5e6f";

const answeredBy = (id: string): HttpBinding => (_req, ctx) => Response.json({ route: id, params: ctx.params });

function httpBinding<S extends HttpSurfaceId>(surface: S): HttpSurfaceBinding<S> {
  const routes = Object.fromEntries(
    HTTP_ROUTES.filter((r) => r.surface === surface).map((r) => [r.id, r.id === "memory.thread" ? { check: () => undefined, handle: answeredBy(r.id) } : answeredBy(r.id)]),
  );
  return { routes: routes as HttpSurfaceBinding<S>["routes"], fallback: () => Response.json({ fallback: true }, { status: 404 }) };
}

const bindings: Bindings<RouteId> = {
  connectors: httpBinding("connectors"),
  memory: httpBinding("memory"),
  rituals: httpBinding("rituals"),
  settings: httpBinding("settings"),
  proactive: httpBinding("proactive"),
  socket: {
    routes: {
      "socket.main": { data: () => "socket.main" },
      "socket.voice": { data: () => "socket.voice" },
      "socket.bridge": { data: () => "socket.bridge" },
    },
  },
};
const router = createRouter(bindings, { verify: () => true, verifyToken: () => true });

type Answer = { readonly route: string; readonly params: Readonly<Record<string, string>>; readonly pathname: string } | { readonly fallback: true; readonly pathname: string };

/** Requests `path` with `method` the way a client does (the URL is parsed, so dot segments are resolved). */
async function ask(method: string, path: string, socketLocal = false): Promise<Answer> {
  const req = new Request(`http://127.0.0.1:${PORT}${path}`, {
    method,
    headers: { host: `127.0.0.1:${PORT}`, "sec-websocket-protocol": "token", ...(socketLocal ? {} : { origin: OVERLAY }) },
  });
  const pathname = new URL(req.url).pathname;
  const out = await router.handle(req, { hostPort: PORT });
  if (out instanceof Upgrade) return { route: out.route, params: {}, pathname };
  const body = (await out.json()) as { route?: string; params?: Record<string, string>; fallback?: true };
  return body.route !== undefined ? { route: body.route, params: body.params ?? {}, pathname } : { fallback: true, pathname };
}

const askRoute = (id: RouteId, path: string): Promise<Answer> => ask(methodOf(id), path, routeOf(id).auth === "socket-local");
const loosePathOf = pathOf as (id: RouteId, params?: Readonly<Record<string, string>>) => string;
const paramNames = (path: string): string[] => path.split("/").filter((s) => s.startsWith(":")).map((s) => s.slice(1));

/** Per route with parameters: values that satisfy its `params` pattern (or one segment), adversarial where the pattern allows. */
const ANY_SEGMENT = ["x", "a/b", "a?b", "a#b", "a b", "%2F", "100%", "é", "日本", "💡", "...", "a..b", "catalog", "oauth", "runs", "delete", "start", "skip", "check"];
const SAMPLES: Readonly<Record<string, readonly string[]>> = {
  // [a-z0-9-]{1,24}: encoding never changes such a value; anything it would change cannot match.
  "connectors.catalog-add": ["github", "a-b-1", "x".repeat(24)],
  "connectors.oauth-start": ANY_SEGMENT,
  "connectors.check": ANY_SEGMENT,
  "connectors.update": ANY_SEGMENT,
  "connectors.remove": ANY_SEGMENT,
  // .+ (any characters): encoded, a "/" is %2F and stays one segment of the parameter.
  "memory.thread": [...ANY_SEGMENT, "thread/with/slashes", "a/b?c=d#e f%2F日本"],
  "rituals.run-start": ANY_SEGMENT,
  "rituals.run-skip": ANY_SEGMENT,
  "rituals.delete": ANY_SEGMENT,
  "rituals.update": [...ANY_SEGMENT, "r/1?x=y#z %", "ritual 🎉/ünï"],
  "commitments.delete": ANY_SEGMENT,
  "commitments.update": ANY_SEGMENT,
  // [0-9a-f-]{36}: a uuid; encoding never changes it.
  "proactive.item": [UUID, "ffffffff-ffff-ffff-ffff-ffffffffffff"],
};

describe("pathOf(id) is routed to id by the real router", () => {
  test("every route with parameters has samples (a new one must be added here)", () => {
    const withParams = HTTP_ROUTES.filter((r) => paramNames(r.path).length > 0).map((r) => r.id);
    expect(Object.keys(SAMPLES).sort()).toEqual([...withParams].sort());
  });

  test("the samples satisfy each route's own parameter pattern", () => {
    for (const route of HTTP_ROUTES) {
      const patterns: Readonly<Record<string, string>> = "params" in route ? route.params : {};
      for (const name of paramNames(route.path)) {
        const re = new RegExp(`^(?:${patterns[name] ?? "[^/]+"})$`);
        for (const value of SAMPLES[route.id] ?? []) expect({ route: route.id, value, ok: re.test(encodeURIComponent(value)) }).toEqual({ route: route.id, value, ok: true });
      }
    }
  });

  test("every route, HTTP and socket, with every sample", async () => {
    for (const route of HTTP_ROUTES) {
      const names = paramNames(route.path);
      const values = names.length > 0 ? (SAMPLES[route.id] ?? []) : [undefined];
      for (const value of values) {
        const params = value === undefined ? undefined : Object.fromEntries(names.map((n) => [n, value]));
        const path = loosePathOf(route.id, params);
        const answer = await askRoute(route.id, path);
        expect({ id: route.id, value, answer: "route" in answer ? answer.route : "fallback" }).toEqual({ id: route.id, value, answer: route.id });
        // The router does not decode: the handler sees the encoded value, which decodes to the original.
        if ("route" in answer && params) {
          for (const n of names) {
            expect(answer.params[n]).toBe(encodeURIComponent(params[n]!));
            expect(decodeURIComponent(answer.params[n]!)).toBe(params[n]!);
          }
        }
      }
    }
  });

  test("characters an encoded value cannot carry do not satisfy catalog-add or proactive.item (today's patterns)", async () => {
    for (const value of ["GitHub", "a b", "a/b", "é", "x".repeat(25)]) {
      expect(await askRoute("connectors.catalog-add", pathOf("connectors.catalog-add", { entry: value }))).toMatchObject({ fallback: true });
    }
    for (const value of ["not-a-uuid", UUID.toUpperCase(), `${UUID}/x`]) {
      expect(await askRoute("proactive.item", pathOf("proactive.item", { id: value }))).toMatchObject({ fallback: true });
    }
  });
});

/**
 * Today's behaviour, pinned, not endorsed: a parameter that is exactly "." or ".." is a dot segment.
 * encodeURIComponent leaves dots alone and URL parsing (as fetch does) resolves the segment, so
 * the request reaches another route, the surface's fallback, or the socket surface. Every other
 * sample above routes to its own id.
 */
describe("dot-segment parameters route elsewhere (found, not fixed)", () => {
  const CASES: readonly (readonly [RouteId, string, string, string])[] = [
    // [id, value, resolved pathname, what answers]
    ["connectors.oauth-start", ".", "/connectors/oauth/start", "fallback"],
    ["connectors.oauth-start", "..", "/oauth/start", "socket.main"],
    ["connectors.check", ".", "/connectors/check", "fallback"],
    ["connectors.check", "..", "/check", "socket.main"],
    ["connectors.update", ".", "/connectors/", "fallback"],
    ["connectors.update", "..", "/", "socket.main"],
    ["connectors.remove", ".", "/connectors/", "fallback"],
    ["connectors.remove", "..", "/", "socket.main"],
    ["memory.thread", ".", "/memory/thread/", "fallback"],
    ["memory.thread", "..", "/memory/", "fallback"],
    ["rituals.run-start", ".", "/rituals/runs/start", "fallback"],
    ["rituals.run-start", "..", "/rituals/start", "rituals.update"],
    ["rituals.run-skip", ".", "/rituals/runs/skip", "fallback"],
    ["rituals.run-skip", "..", "/rituals/skip", "rituals.update"],
    ["rituals.delete", ".", "/rituals/delete", "rituals.update"],
    ["rituals.delete", "..", "/delete", "socket.main"],
    ["rituals.update", ".", "/rituals/", "rituals.create"],
    ["rituals.update", "..", "/", "socket.main"],
    ["commitments.delete", ".", "/commitments/delete", "commitments.update"],
    ["commitments.delete", "..", "/delete", "socket.main"],
    ["commitments.update", ".", "/commitments/", "fallback"],
    ["commitments.update", "..", "/", "socket.main"],
  ];

  test("every route whose pattern admits a dot segment is listed", () => {
    const admits = HTTP_ROUTES.filter((r) => {
      const patterns: Readonly<Record<string, string>> = "params" in r ? r.params : {};
      return paramNames(r.path).some((n) => new RegExp(`^(?:${patterns[n] ?? "[^/]+"})$`).test(".."));
    }).map((r) => r.id);
    expect([...new Set(CASES.map(([id]) => id))].sort()).toEqual([...admits].sort());
  });

  for (const [id, value, pathname, answeredBy] of CASES) {
    test(`${id} with "${value}" → ${pathname} → ${answeredBy}`, async () => {
      const params = Object.fromEntries(paramNames(routeOf(id).path).map((n) => [n, value]));
      const answer = await askRoute(id, loosePathOf(id, params));
      expect(answer.pathname).toBe(pathname);
      expect("route" in answer ? answer.route : "fallback").toBe(answeredBy);
    });
  }
});

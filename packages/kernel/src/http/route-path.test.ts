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
  tasks: httpBinding("tasks"),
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

const ANY_SEGMENT = ["x", "a/b", "a?b", "a#b", "a b", "%2F", "100%", "é", "日本", "💡", "...", "a..b", "catalog", "oauth", "runs", "delete", "start", "skip", "check"];
const SAMPLES: Readonly<Record<string, readonly string[]>> = {
  "connectors.catalog-add": ["github", "a-b-1", "x".repeat(24)],
  "connectors.oauth-start": ANY_SEGMENT,
  "connectors.check": ANY_SEGMENT,
  "connectors.update": ANY_SEGMENT,
  "connectors.remove": ANY_SEGMENT,
  "memory.thread": [...ANY_SEGMENT, "thread/with/slashes", "a/b?c=d#e f%2F日本"],
  "rituals.run-start": ANY_SEGMENT,
  "rituals.run-skip": ANY_SEGMENT,
  "rituals.delete": ANY_SEGMENT,
  "rituals.update": [...ANY_SEGMENT, "r/1?x=y#z %", "ritual 🎉/ünï"],
  "commitments.delete": ANY_SEGMENT,
  "commitments.update": ANY_SEGMENT,
  "proactive.item": [UUID, "ffffffff-ffff-ffff-ffff-ffffffffffff"],
  "tasks.view": [UUID],
  "tasks.answer": [UUID],
  "tasks.stop": [UUID],
  "tasks.continue": [UUID],
  "tasks.thinking": [UUID],
  "tasks.message": [UUID],
  "tasks.open-file": [UUID],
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
        expect(path === route.path).toBe(names.length === 0);
        const answer = await askRoute(route.id, path);
        expect({ id: route.id, value, answer: "route" in answer ? answer.route : "fallback" }).toEqual({ id: route.id, value, answer: route.id });
        const found = "route" in answer ? answer.params : {};
        for (const [n, sent] of Object.entries(params ?? {})) {
          expect(found[n]).toBe(encodeURIComponent(sent));
          expect(decodeURIComponent(found[n]!)).toBe(sent);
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

describe("dot-segment parameters", () => {
  test("why: a raw dot-segment URL is resolved by URL parsing and answered by another route", async () => {
    const answer = await ask("POST", "/rituals/./delete");
    expect(answer.pathname).toBe("/rituals/delete");
    expect("route" in answer ? answer.route : "fallback").toBe("rituals.update");
  });

  for (const route of HTTP_ROUTES.filter((r) => paramNames(r.path).length > 0)) {
    for (const value of [".", ".."]) {
      test(`pathOf(${route.id}) refuses "${value}"`, () => {
        const params = Object.fromEntries(paramNames(route.path).map((n) => [n, value]));
        expect(() => loosePathOf(route.id, params)).toThrow(`[route-path] ${route.id}: parameter`);
        expect(() => loosePathOf(route.id, params)).toThrow("is a dot segment");
      });
    }
  }
});

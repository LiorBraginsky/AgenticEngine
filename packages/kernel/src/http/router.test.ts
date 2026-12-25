import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { HTTP_ROUTES, type HttpSurfaceId, type RouteIdOf } from "@agentic/contracts";
import {
  CALLER_GUARDED_HOST,
  createRouter,
  createSurfaceRouter,
  surfaceOf,
  Upgrade,
  type Bindings,
  type Fallback,
  type HandleOptions,
  type Handler,
  type HttpBinding,
  type HttpSurfaceBinding,
  type SurfaceHandleOptions,
  type TokenVerifier,
} from "./router.js";

const PORT = 7777;
const HOST = `127.0.0.1:${PORT}`;
const OVERLAY = "tauri://localhost";
const FOREIGN = "https://foreign.example";
const TOKEN = ["fake", "token"].join("-");
const verifier: TokenVerifier = {
  verify: (h) => h === `Bearer ${TOKEN}`,
  verifyToken: (p) => p === TOKEN,
};

const logged: string[] = [];
let errorSpy: ReturnType<typeof spyOn> | undefined;
beforeAll(() => {
  errorSpy = spyOn(console, "error").mockImplementation((...args: unknown[]) => void logged.push(JSON.stringify(args)));
});
afterAll(() => {
  errorSpy?.mockRestore();
});

const answeredBy = (id: string): Handler => (_req, ctx) => Response.json({ route: id, params: ctx.params });
const defaultFallback: Fallback = (_req, ctx) => Response.json({ fallback: true, pathKnown: ctx.pathKnown }, { status: 404 });

function httpBinding<S extends HttpSurfaceId>(surface: S, over: Partial<Record<RouteIdOf<S>, HttpBinding>> = {}, fallback = defaultFallback): HttpSurfaceBinding<S> {
  const routes = Object.fromEntries(HTTP_ROUTES.filter((r) => r.surface === surface).map((r) => [r.id, answeredBy(r.id)]));
  return { routes: { ...routes, ...over } as HttpSurfaceBinding<S>["routes"], fallback };
}

type SocketData = { route: string };
function bindings(o: { voice?: boolean; bridge?: boolean; memory?: HttpSurfaceBinding<"memory"> } = {}): Bindings<SocketData> {
  return {
    connectors: httpBinding("connectors"),
    memory: o.memory ?? httpBinding("memory", {}, () => new Response("Not Found", { status: 404 })),
    rituals: httpBinding("rituals"),
    settings: httpBinding("settings"),
    proactive: httpBinding("proactive"),
    socket: {
      routes: {
        "socket.main": { data: () => ({ route: "main" }) },
        "socket.voice": { enabled: () => o.voice ?? true, data: () => ({ route: "voice" }) },
        "socket.bridge": { enabled: () => o.bridge ?? true, data: () => ({ route: "bridge" }) },
      },
    },
  };
}

interface Ask {
  method?: string;
  token?: string | null;
  origin?: string | null;
  host?: string;
  subprotocol?: string | null;
}

function request(path: string, a: Ask = {}): Request {
  const headers: Record<string, string> = { host: a.host ?? HOST };
  const token = a.token === undefined ? TOKEN : a.token;
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const origin = a.origin === undefined ? OVERLAY : a.origin;
  if (origin !== null) headers.origin = origin;
  const sub = a.subprotocol === undefined ? TOKEN : a.subprotocol;
  if (sub !== null) headers["sec-websocket-protocol"] = sub;
  return new Request(`http://${HOST}${path}`, { method: a.method ?? "GET", headers });
}

async function ask(path: string, a: Ask = {}, b = bindings()): Promise<{ status: number; body: string; headers: Headers } | Upgrade<SocketData>> {
  const r = await createRouter(b, verifier).handle(request(path, a), { hostPort: PORT });
  if (r instanceof Upgrade) return r;
  return { status: r.status, body: await r.text(), headers: r.headers };
}

async function http(path: string, a: Ask = {}, b = bindings()): Promise<{ status: number; body: string; headers: Headers }> {
  const r = await ask(path, a, b);
  if (r instanceof Upgrade) throw new Error(`${path} was upgraded`);
  return r;
}

describe("claims", () => {
  test("each path goes to the surface that claims it; the socket takes the rest", () => {
    const cases: Array<[string, string]> = [
      ["/connectors", "connectors"],
      ["/connectors/x/y", "connectors"],
      ["/memory/threads", "memory"],
      ["/memory", "socket"],
      ["/rituals", "rituals"],
      ["/rituals/", "rituals"],
      ["/commitments/x", "rituals"],
      ["/commitments", "socket"],
      ["/settings", "settings"],
      ["/settings/turns", "settings"],
      ["/settings/no-such-path", "socket"],
      ["/settings/", "socket"],
      ["/proactive", "proactive"],
      ["/proactive/x", "proactive"],
      ["/proactive-x", "socket"],
      ["/", "socket"],
      ["/voice", "socket"],
    ];
    expect(cases.map(([p]) => [p, surfaceOf(p)])).toEqual(cases);
  });
});

describe("HTTP surfaces", () => {
  test("the good case reaches the route's handler with its parameters, and the Origin is reflected", async () => {
    const r = await http("/connectors/abc/check", { method: "POST" });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ route: "connectors.check", params: { id: "abc" } });
    expect(r.headers.get("access-control-allow-origin")).toBe(OVERLAY);
    expect(r.headers.get("vary")).toBe("Origin");
  });

  test("the first route in the table whose method and path match answers", async () => {
    expect(JSON.parse((await http("/connectors/catalog")).body).route).toBe("connectors.catalog");
    expect(JSON.parse((await http("/connectors/catalog", { method: "PATCH" })).body).route).toBe("connectors.update");
  });

  test("a wrong Host is refused before anything else; without a host port the caller guarded it", async () => {
    for (const path of ["/connectors", "/memory/threads", "/rituals", "/settings", "/proactive"]) {
      const r = await http(path, { host: "evil.example:7777", token: null, origin: FOREIGN });
      expect([path, r.status, r.body]).toEqual([path, 403, "forbidden host"]);
    }
    const unguarded = await createSurfaceRouter("memory", httpBinding("memory"), verifier).handle(request("/memory/threads", { host: "evil.example" }), { hostPort: CALLER_GUARDED_HOST });
    expect(unguarded.status).toBe(200);
  });

  test("a caller cannot leave the host port out by accident: the types demand it on both routers", () => {
    type MayBeLeftOut<O> = Record<never, never> extends Pick<O, "hostPort" & keyof O> ? true : undefined extends O["hostPort" & keyof O] ? true : false;
    const wholeRouter: MayBeLeftOut<HandleOptions> = false;
    const oneSurface: MayBeLeftOut<SurfaceHandleOptions> = false;
    expect([wholeRouter, oneSurface]).toEqual([false, false]);
  });

  test("a foreign Origin is refused with the surface's own body; no Origin at all passes", async () => {
    expect(await http("/connectors", { origin: FOREIGN }).then((r) => [r.status, r.body])).toEqual([403, '{"error":"forbidden_origin"}']);
    expect(await http("/settings", { origin: FOREIGN }).then((r) => [r.status, r.body])).toEqual([403, "Forbidden origin"]);
    const none = await http("/settings", { origin: null });
    expect(none.status).toBe(200);
    expect(none.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("a preflight is answered before the token with the surface's methods and headers", async () => {
    const r = await http("/settings", { method: "OPTIONS", token: null });
    expect(r.status).toBe(204);
    expect(r.headers.get("access-control-allow-methods")).toBe("GET, PUT, POST, OPTIONS");
    expect(r.headers.get("access-control-allow-headers")).toBe("authorization, content-type, if-match");
    expect(r.headers.get("access-control-allow-origin")).toBe(OVERLAY);
    const c = await http("/connectors/no/such", { method: "OPTIONS", token: null });
    expect(c.headers.get("access-control-allow-methods")).toBe("GET, POST, PATCH, DELETE, OPTIONS");
  });

  test("every token route of the table is refused without the token, with the surface's body and CORS", async () => {
    for (const r of HTTP_ROUTES.filter((x) => x.auth === "token")) {
      const path = r.path.replace(/:[a-z]+/g, "00000000-0000-4000-8000-000000000000");
      const a = await http(path, { method: r.method, token: null });
      expect([r.id, a.status]).toEqual([r.id, 401]);
      expect([r.id, a.headers.get("access-control-allow-origin")]).toEqual([r.id, OVERLAY]);
      const wrong = await http(path, { method: r.method, token: "not-it" });
      expect([r.id, wrong.status]).toEqual([r.id, 401]);
    }
    expect((await http("/connectors", { token: null })).body).toBe('{"error":"unauthorized"}');
    expect((await http("/rituals", { token: null })).body).toBe('{"error":"Unauthorized"}');
  });

  test("a path or method no route has gets the fallback after the token, told whether the path is known", async () => {
    expect((await http("/proactive/no-such", { token: null })).status).toBe(401);
    expect(JSON.parse((await http("/proactive/no-such")).body)).toEqual({ fallback: true, pathKnown: false });
    expect(JSON.parse((await http("/proactive/status", { method: "POST" })).body)).toEqual({ fallback: true, pathKnown: true });
  });

  test("the tokenless route has no token, Origin or CORS gate; its other methods are refused first", async () => {
    const r = await http("/connectors/oauth/callback?state=s&code=c", { token: null, origin: FOREIGN });
    expect(JSON.parse(r.body).route).toBe("connectors.oauth-callback");
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
    for (const method of ["POST", "OPTIONS"]) {
      const w = await http("/connectors/oauth/callback", { method, token: null, origin: FOREIGN });
      expect([method, w.status, w.body]).toEqual([method, 405, '{"error":"method_not_allowed"}']);
    }
    expect((await http("/connectors/oauth/callback/", { token: null })).status).toBe(401);
  });

  test("memory: an unknown path and a route's own input check answer only after the token", async () => {
    const memory = httpBinding("memory", { "memory.thread": { check: () => new Response("bad id", { status: 400 }), handle: answeredBy("memory.thread") } }, () => new Response("Not Found", { status: 404 }));
    for (const path of ["/memory/no-such", "/memory/thread/x", "/memory/threads"]) {
      const refused = await http(path, { token: null }, bindings({ memory }));
      expect([path, refused.status, refused.body]).toEqual([path, 401, '{"error":"Unauthorized"}']);
    }
    const unknown = await http("/memory/no-such", {}, bindings({ memory }));
    expect([unknown.status, unknown.body, unknown.headers.get("access-control-allow-origin")]).toEqual([404, "Not Found", OVERLAY]);
    expect((await http("/memory/thread/x", {}, bindings({ memory }))).status).toBe(400);
  });

  test("rituals: empty segments are dropped and run start takes more segments", async () => {
    expect(JSON.parse((await http("/rituals/")).body).route).toBe("rituals.view");
    const start = JSON.parse((await http("/rituals//runs/r1/start/more/", { method: "POST" })).body);
    expect(start).toEqual({ route: "rituals.run-start", params: { id: "r1" } });
    expect(JSON.parse((await http("/rituals/r1/delete/extra", { method: "POST" })).body).fallback).toBe(true);
  });

  test("a parameter with its own pattern refuses other shapes (fallback, not the route)", async () => {
    expect(JSON.parse((await http("/proactive/items/not-a-uuid", { method: "POST" })).body).fallback).toBe(true);
    expect(JSON.parse((await http("/connectors/catalog/UPPER/add", { method: "POST" })).body).fallback).toBe(true);
    expect(JSON.parse((await http("/memory/thread/a/b")).body).params).toEqual({ id: "a/b" });
  });
});

describe("refusal log", () => {
  test("names the path (or the Origin on the socket path) and the reason, never the credential", async () => {
    logged.length = 0;
    await http("/connectors/x", { token: "wrong-one" });
    await http("/memory/threads", { token: null });
    await http("/memory/forget", { method: "POST", token: null });
    await http("/rituals", { token: null });
    await http("/", { subprotocol: "wrong-one" });
    expect(logged.map((l) => JSON.parse(l))).toEqual([
      ["[connectors-http] rejected:", { path: "/connectors/x", reason: "bad-or-missing-token" }],
      ["[memory-http] read rejected:", { path: "/memory/threads", reason: "bad-or-missing-token" }],
      ["[daemon] WS upgrade rejected:", { origin: OVERLAY, reason: "bad-or-missing-token" }],
    ]);
  });

  test("stays one short line, however long the path or the Origin is", async () => {
    logged.length = 0;
    const long = "x".repeat(8_000);
    await http(`/connectors/${long}`, { token: null });
    await http(`/memory/thread/${long}`, { token: null });
    await http("/", { subprotocol: null, origin: `https://${long}` });
    expect(logged.map((l) => (JSON.parse(l) as [string])[0])).toEqual(["[connectors-http] rejected:", "[memory-http] read rejected:", "[daemon] WS upgrade rejected:"]);
    expect(Math.max(...logged.map((l) => l.length))).toBeLessThan(200);
  });
});

describe("socket paths", () => {
  test("the token is the subprotocol; without it every path is refused", async () => {
    for (const path of ["/", "/voice", "/bridge", "/anything"]) {
      const r = await http(path, { subprotocol: null });
      expect([path, r.status, r.body]).toEqual([path, 401, "Unauthorized"]);
    }
    const viaHeader = await http("/", { subprotocol: null });
    expect(viaHeader.status).toBe(401);
  });

  test("every socket path checks the Host first, before the token", async () => {
    for (const path of ["/", "/voice", "/bridge", "/anything"]) {
      for (const host of ["evil.example", `127.0.0.1:${PORT + 1}`, `localhost.evil.example:${PORT}`]) {
        const r = await http(path, { host, origin: path === "/bridge" ? null : OVERLAY });
        expect([path, host, r.status, r.body]).toEqual([path, host, 403, "forbidden host"]);
        const noToken = await http(path, { host, subprotocol: null });
        expect([path, host, noToken.status]).toEqual([path, host, 403]);
      }
    }
    expect((await ask("/", { host: `localhost:${PORT}` })) instanceof Upgrade).toBe(true);
  });

  test("main and voice need an allowlisted Origin; a path no socket route has is refused, never main", async () => {
    for (const [path, route] of [["/", "socket.main"], ["/voice", "socket.voice"]] as const) {
      const r = await ask(path);
      expect(r instanceof Upgrade ? [path, r.route] : [path, r.status]).toEqual([path, route]);
      const noOrigin = await http(path, { origin: null });
      expect([path, noOrigin.status, noOrigin.body]).toEqual([path, 403, "Forbidden origin"]);
    }
    for (const path of ["/no-such", "/voice/", "//", "/bridge/x"]) {
      const r = await http(path);
      expect([path, r.status, r.body]).toEqual([path, 404, "Not found"]);
    }
  });

  test("bridge takes no Origin at all, and its switch is read before the Origin rule", async () => {
    const r = await ask("/bridge", { origin: null });
    expect(r instanceof Upgrade && r.data).toEqual({ route: "bridge" });
    expect(await http("/bridge", { origin: OVERLAY }).then((x) => [x.status, x.body])).toEqual([403, "Forbidden origin"]);
    expect(await http("/bridge", { origin: OVERLAY }, bindings({ bridge: false })).then((x) => [x.status, x.body])).toEqual([404, "Not found"]);
  });

  test("voice's switch is read after both gates, on every request", async () => {
    let on = false;
    const b = bindings();
    const live: Bindings<SocketData> = { ...b, socket: { routes: { ...b.socket.routes, "socket.voice": { enabled: () => on, data: () => ({ route: "voice" }) } } } };
    expect(await http("/voice", { origin: FOREIGN }, live).then((x) => x.status)).toBe(403);
    expect(await http("/voice", {}, live).then((x) => [x.status, x.body])).toEqual([404, "Not found"]);
    on = true;
    expect((await ask("/voice", {}, live)) instanceof Upgrade).toBe(true);
  });
});

test("no refusal log line holds the token", () => {
  expect(logged.length).toBeGreaterThan(0);
  expect(logged.filter((l) => l.includes(TOKEN))).toEqual([]);
});

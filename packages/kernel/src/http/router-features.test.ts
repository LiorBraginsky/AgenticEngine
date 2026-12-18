/** A route that names a feature may be left unbound (the feature is off); every other route must be bound. */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { HTTP_ROUTES, type HttpSurfaceId, type RouteIdOf, type RouteSpec } from "@agentic/contracts";
import { createRouter, createSurfaceRouter, Upgrade, type Bindings, type HttpSurfaceBinding, type SocketSurfaceBinding, type TokenVerifier } from "./router.js";

const PORT = 7777;
const HOST = `127.0.0.1:${PORT}`;
const OVERLAY = "tauri://localhost";
const FOREIGN = "https://foreign.example";
/** The fake verifier's one accepted token (built here, not a key-shaped literal). */
const TOKEN = ["fake", "token"].join("-");
const verifier: TokenVerifier = { verify: (h) => h === `Bearer ${TOKEN}`, verifyToken: (p) => p === TOKEN };

// Refusals are logged; keep them out of the test output.
let errorSpy: ReturnType<typeof spyOn> | undefined;
beforeAll(() => {
  errorSpy = spyOn(console, "error").mockImplementation(() => undefined);
});
afterAll(() => {
  errorSpy?.mockRestore();
});

function httpBinding<S extends HttpSurfaceId>(surface: S): HttpSurfaceBinding<S> {
  const routes = Object.fromEntries(HTTP_ROUTES.filter((r) => r.surface === surface).map((r) => [r.id, () => Response.json({ route: r.id })]));
  return { routes: routes as unknown as HttpSurfaceBinding<S>["routes"], fallback: () => new Response("fallback", { status: 404 }) };
}

type SocketData = { route: string };
function bindings(socket: SocketSurfaceBinding<SocketData>["routes"]): Bindings<SocketData> {
  return {
    connectors: httpBinding("connectors"),
    memory: httpBinding("memory"),
    rituals: httpBinding("rituals"),
    settings: httpBinding("settings"),
    proactive: httpBinding("proactive"),
    socket: { routes: socket },
  };
}
const MAIN = { data: () => ({ route: "main" }) };
const VOICE = { data: () => ({ route: "voice" }) };
/** The bridge's feature off: today's way (bound, switch off) and the new one (not bound). */
const switchedOff = bindings({ "socket.main": MAIN, "socket.voice": VOICE, "socket.bridge": { enabled: () => false, data: () => ({ route: "bridge" }) } });
const unbound = bindings({ "socket.main": MAIN, "socket.voice": VOICE });

interface Ask {
  origin?: string | null;
  subprotocol?: string | null;
  host?: string;
}
function request(path: string, a: Ask): Request {
  const headers: Record<string, string> = { host: a.host ?? HOST };
  if (a.origin !== undefined && a.origin !== null) headers.origin = a.origin;
  const sub = a.subprotocol === undefined ? TOKEN : a.subprotocol;
  if (sub !== null) headers["sec-websocket-protocol"] = sub;
  return new Request(`http://${HOST}${path}`, { headers });
}
async function answer(b: Bindings<SocketData>, path: string, a: Ask): Promise<string> {
  const r = await createRouter(b, verifier).handle(request(path, a), { hostPort: PORT });
  if (r instanceof Upgrade) return `upgrade ${r.route}`;
  return JSON.stringify({ status: r.status, headers: [...r.headers.entries()], body: await r.text() });
}

describe("a feature route left unbound", () => {
  test("only the bridge names a feature, and only socket routes may", () => {
    const table: readonly RouteSpec[] = HTTP_ROUTES;
    expect(table.filter((r) => r.feature !== undefined).map((r) => [r.id, r.surface, r.feature])).toEqual([["socket.bridge", "socket", "external-agents"]]);
    // @ts-expect-error -- an HTTP route has no `off` refusal, so it cannot name a feature.
    const http: RouteSpec = { id: "x.y", surface: "settings", method: "GET", path: "/x", auth: "token", feature: "external-agents" };
    expect(http.surface).toBe("settings");
  });

  test("answers byte for byte what a bound route with its switch off answers, in every gate case", async () => {
    const cases: [string, Ask][] = [
      ["no token", { subprotocol: null }],
      ["wrong token", { subprotocol: "nope" }],
      ["no token, foreign Host", { subprotocol: null, host: "evil.example" }],
      ["token, no Origin", {}],
      ["token, overlay Origin", { origin: OVERLAY }],
      ["token, foreign Origin", { origin: FOREIGN }],
      ["token, foreign Host", { host: "evil.example" }],
    ];
    for (const [name, a] of cases) {
      for (const path of ["/bridge", "/bridge/", "/bridge?x=1"]) {
        expect([name, path, await answer(unbound, path, a)]).toEqual([name, path, await answer(switchedOff, path, a)]);
      }
    }
  });

  test("the token is still refused first; the off refusal comes before the Origin rule, as the bridge's switch does", async () => {
    expect(JSON.parse(await answer(unbound, "/bridge", { subprotocol: null }))).toMatchObject({ status: 401, body: "Unauthorized" });
    expect(JSON.parse(await answer(unbound, "/bridge", { origin: FOREIGN }))).toMatchObject({ status: 404, body: "Not found" });
    expect(JSON.parse(await answer(unbound, "/bridge", {}))).toMatchObject({ status: 404, body: "Not found" });
  });

  test("bound and switched on it upgrades as before; the other socket paths are untouched", async () => {
    const on = bindings({ "socket.main": MAIN, "socket.voice": VOICE, "socket.bridge": { data: () => ({ route: "bridge" }) } });
    expect(await answer(on, "/bridge", {})).toBe("upgrade socket.bridge");
    expect(await answer(unbound, "/", { origin: OVERLAY })).toBe("upgrade socket.main");
    expect(await answer(unbound, "/voice", { origin: OVERLAY })).toBe("upgrade socket.voice");
  });
});

describe("a route that names no feature must be bound", () => {
  test("a socket route left out does not compile and is refused when the router is built", () => {
    const missing = { "socket.main": MAIN } as unknown as SocketSurfaceBinding<SocketData>["routes"];
    expect(() => createRouter(bindings(missing), verifier)).toThrow("routes with no binding: socket.voice");
    // @ts-expect-error -- socket.voice names no feature, so its binding is required.
    const typed: SocketSurfaceBinding<SocketData>["routes"] = { "socket.main": MAIN };
    expect(Object.keys(typed)).toEqual(["socket.main"]);
  });

  test("an HTTP route left out is refused by both routers", () => {
    const full = httpBinding("settings");
    const rest = Object.fromEntries(Object.entries(full.routes).filter(([id]) => id !== "settings.turns"));
    const partial = { ...full, routes: rest } as unknown as HttpSurfaceBinding<"settings">;
    expect(() => createSurfaceRouter("settings", partial, verifier)).toThrow("routes with no binding: settings.turns");
    const b = bindings({ "socket.main": MAIN, "socket.voice": VOICE });
    expect(() => createRouter({ ...b, settings: partial }, verifier)).toThrow("routes with no binding: settings.turns");
    const ids: readonly RouteIdOf<"settings">[] = ["settings.turns"];
    expect(ids).toHaveLength(1);
  });
});

/**
 * The token gate, driven by the route table, on the real daemon (its own process, as the app
 * starts it), in both feature configurations (external agents and voice on; both off).
 *
 * Every HTTP route whose auth level is `token` refuses a request without the token and one with a
 * wrong token (401, with its surface's refusal), and lets the right token past the gate: what
 * answers then is the route's handler (or its surface's fallback), never the gate's 401 or 403.
 * Every socket path refuses an upgrade without the token, with a wrong one, or with the token in a
 * list of subprotocols; with the right token it opens while its feature is on. Path parameters get a fresh id on every request.
 *
 * The routes reachable without the token are listed here by hand (PUBLIC_ROUTES): a route the
 * table declares without the token fails this file until it is added to that list on purpose.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { HTTP_ROUTES, type Route, type RouteId } from "@agentic/contracts";
import { VOICE_WS_PATH } from "@agentic/voice-wire";
import { ALLOWED_ORIGIN, Installation, localModelSettings, type Daemon } from "../safety-net/harness.js";
import { ScriptedModel } from "../safety-net/scripted-model.js";

/** The routes anyone may call without the token: the OAuth callback (a browser redirect carries none). */
const PUBLIC_ROUTES: readonly RouteId[] = ["connectors.oauth-callback"];
/** How many HTTP routes the table has behind the token. */
const TOKEN_ROUTE_COUNT = 37;

/** The body of a 401 from the token gate, per surface. */
const TOKEN_REFUSAL: Record<string, string> = {
  connectors: '{"error":"unauthorized"}',
  memory: '{"error":"Unauthorized"}',
  rituals: '{"error":"Unauthorized"}',
  settings: '{"error":"Unauthorized"}',
  proactive: '{"error":"Unauthorized"}',
  socket: "Unauthorized",
};

/** Bodies that keep a write harmless past the gate (no save, no download, no key); others send {}. */
const BODIES: Partial<Record<RouteId, unknown>> = {
  "settings.save": { version: 999 },
  "settings.key": { provider: "no-such-provider", value: "x" },
  "settings.voice-models-download": { model: "no-such-model" },
  "settings.voice-models-remove": { model: "no-such-model" },
};

const tokenRoutes = HTTP_ROUTES.filter((r) => r.auth === "token");
const socketRoutes = HTTP_ROUTES.filter((r) => r.auth === "socket" || r.auth === "socket-local");

/** A token of the right shape that is not the daemon's. */
function wrongToken(right: string): string {
  for (;;) {
    const t = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
    if (t !== right) return t;
  }
}

/** A fresh value for a path parameter that its pattern in the table accepts. */
function freshParam(pattern: string): string {
  const fullMatch = new RegExp(`^(?:${pattern})$`);
  const candidates = [crypto.randomUUID(), `e2e-${crypto.randomUUID().slice(0, 8)}`];
  const ok = candidates.find((c) => fullMatch.test(c));
  if (ok === undefined) throw new Error(`no fresh id fits the parameter pattern ${pattern}`);
  return ok;
}

/** The route's path with every `:name` replaced by a fresh id. */
function freshPath(route: Route): string {
  const params: Readonly<Record<string, string>> = "params" in route ? route.params : {};
  return route.path
    .split("/")
    .map((seg) => (seg.startsWith(":") ? freshParam(params[seg.slice(1)] ?? "[^/]+") : seg))
    .join("/");
}

const hasBody = (route: Route): boolean => route.method !== "GET" && route.method !== "DELETE";

async function call(d: Daemon, route: Route, token: string | null): Promise<{ status: number; body: string }> {
  const res = await d.request(route.method, freshPath(route), { token, ...(hasBody(route) ? { json: BODIES[route.id] ?? {} } : {}) });
  return { status: res.status, body: await res.text() };
}

/** A WebSocket upgrade request that is refused: its status and body. */
async function upgradeAnswer(d: Daemon, path: string, token: string | null, origin: string | null): Promise<string> {
  const res = await fetch(d.url(path), {
    headers: {
      Upgrade: "websocket",
      Connection: "Upgrade",
      "Sec-WebSocket-Key": Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64"),
      "Sec-WebSocket-Version": "13",
      ...(token !== null ? { "Sec-WebSocket-Protocol": token } : {}),
      ...(origin !== null ? { Origin: origin } : {}),
    },
  });
  return `${res.status} ${await res.text()}`;
}

describe("the route table's auth levels", () => {
  test("the routes without the token are exactly the listed public ones", () => {
    expect(HTTP_ROUTES.filter((r) => r.auth === "oauth-state").map((r): RouteId => r.id)).toEqual([...PUBLIC_ROUTES]);
    const gated = HTTP_ROUTES.filter((r) => !PUBLIC_ROUTES.includes(r.id));
    expect(gated.filter((r) => r.auth !== "token" && r.auth !== "socket" && r.auth !== "socket-local").map((r) => r.id)).toEqual([]);
  });

  test(`${TOKEN_ROUTE_COUNT} HTTP routes need the token; the main and voice sockets need an Origin, the bridge none`, () => {
    expect(tokenRoutes).toHaveLength(TOKEN_ROUTE_COUNT);
    expect(socketRoutes.map((r) => `${r.id} ${r.auth}`)).toEqual(["socket.main socket", "socket.voice socket", "socket.bridge socket-local"]);
  });

  test("route ids are unique, and the voice socket path is the voice wire's", () => {
    const ids = HTTP_ROUTES.map((r) => r.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    expect(HTTP_ROUTES.find((r) => r.id === "socket.voice")?.path).toBe(VOICE_WS_PATH);
  });
});

const CONFIGS = [
  { name: "external agents and voice on", voice: true, env: { AGENTIC_EXTERNAL_AGENTS: "1" }, openSockets: ["socket.main", "socket.voice", "socket.bridge"] },
  { name: "external agents and voice off", voice: false, env: {}, openSockets: ["socket.main"] },
] as const;

let model: ScriptedModel | undefined;
beforeAll(() => {
  model = new ScriptedModel(() => ({ text: "ok" }));
});
afterAll(async () => {
  await model?.stop();
});

for (const config of CONFIGS) {
  describe(`the token gate, ${config.name}`, () => {
    let inst: Installation | undefined;
    let d: Daemon;

    beforeAll(async () => {
      inst = new Installation({ settings: localModelSettings(model!.baseUrl, { voice: { enabled: config.voice } }), env: { ...config.env } });
      d = await inst.start();
    }, 30_000);
    afterAll(async () => {
      await inst?.dispose();
    });

    for (const route of tokenRoutes) {
      test(`${route.id}: ${route.method} ${route.path}`, async () => {
        const refusal = `401 ${TOKEN_REFUSAL[route.surface]}`;
        const none = await call(d, route, null);
        const wrong = await call(d, route, wrongToken(d.token));
        const right = await call(d, route, d.token);
        expect(`${none.status} ${none.body}`).toBe(refusal);
        expect(`${wrong.status} ${wrong.body}`).toBe(refusal);
        expect([401, 403]).not.toContain(right.status);
      });
    }

    test("the public route answers the same with and without the token", async () => {
      for (const id of PUBLIC_ROUTES) {
        const route = HTTP_ROUTES.find((r) => r.id === id)!;
        const path = `${route.path}?state=${crypto.randomUUID()}&code=unknown`;
        const without = await d.request(route.method, path, { token: null, origin: null });
        const withToken = await d.request(route.method, path);
        expect([without.status, await without.text()]).toEqual([withToken.status, await withToken.text()]);
        expect([401, 403]).not.toContain(without.status);
      }
    });

    for (const route of socketRoutes) {
      test(`${route.id}: upgrade to ${route.path}`, async () => {
        const origin = route.auth === "socket" ? ALLOWED_ORIGIN : null;
        expect(await upgradeAnswer(d, route.path, null, origin)).toBe(`401 ${TOKEN_REFUSAL.socket}`);
        expect(await upgradeAnswer(d, route.path, wrongToken(d.token), origin)).toBe(`401 ${TOKEN_REFUSAL.socket}`);
        expect(await upgradeAnswer(d, route.path, `${d.token}, other`, origin)).toBe(`401 ${TOKEN_REFUSAL.socket}`);
        const open = (config.openSockets as readonly string[]).includes(route.id);
        expect(await d.upgrade(route.path, d.token, origin)).toBe(open ? "101" : "404");
      });
    }
  });
}

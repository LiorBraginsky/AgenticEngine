import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { HTTP_ROUTES, SURFACES, type HttpSurfaceId } from "@agentic/contracts";
import { createRouter, Upgrade, type Bindings, type HttpSurfaceBinding } from "./router.js";

const PORT = 7777;
const HOST = `127.0.0.1:${PORT}`;
const OVERLAY = "tauri://localhost";
const TOKEN = ["fake", "token"].join("-");
const TASK = "/tasks/0b5c2f3e-8a3b-4c1d-9e2f-1a2b3c4d5e6f";
const verifier = { verify: (h: string | null) => h === `Bearer ${TOKEN}`, verifyToken: (p: string | null) => p === TOKEN };

let errorSpy: ReturnType<typeof spyOn> | undefined;
beforeAll(() => {
  errorSpy = spyOn(console, "error").mockImplementation(() => undefined);
});
afterAll(() => errorSpy?.mockRestore());

function httpBinding<S extends HttpSurfaceId>(surface: S): HttpSurfaceBinding<S> {
  const routes = Object.fromEntries(HTTP_ROUTES.filter((r) => r.surface === surface).map((r) => [r.id, () => Response.json({ route: r.id })]));
  return { routes: routes as unknown as HttpSurfaceBinding<S>["routes"], fallback: () => new Response("fallback", { status: 404 }) };
}

const unbound: Bindings<string> = {
  connectors: httpBinding("connectors"),
  memory: httpBinding("memory"),
  rituals: httpBinding("rituals"),
  settings: httpBinding("settings"),
  proactive: httpBinding("proactive"),
  socket: { routes: { "socket.main": { data: () => "main" }, "socket.voice": { data: () => "voice" } } },
};

async function answer(b: Bindings<string>, method: string, path: string, headers: Record<string, string>): Promise<string> {
  const r = await createRouter(b, verifier).handle(new Request(`http://${HOST}${path}`, { method, headers: { host: HOST, ...headers } }), { hostPort: PORT });
  return r instanceof Upgrade ? `upgrade ${r.route}` : `${r.status} ${await r.text()}`;
}
const withToken = { authorization: `Bearer ${TOKEN}`, origin: OVERLAY };

describe("a switchable HTTP surface nobody binds", () => {
  test("tasks is the only one", () => {
    expect(Object.entries(SURFACES).filter(([id, p]) => id !== "socket" && p.refusals.off !== undefined).map(([id]) => id)).toEqual(["tasks"]);
  });

  test("every route and unknown path of it answers the off refusal", async () => {
    for (const [method, path] of [["GET", "/tasks"], ["GET", TASK], ["POST", `${TASK}/answer`], ["DELETE", "/tasks"], ["GET", "/tasks/x/y"]] as const) {
      expect([method, path, await answer(unbound, method, path, withToken)]).toEqual([method, path, '404 {"error":"not_found"}']);
    }
  });

  test("the Host, Origin and token gates still come first", async () => {
    expect(await answer(unbound, "GET", "/tasks", { ...withToken, host: "evil.example" })).toBe("403 forbidden host");
    expect(await answer(unbound, "GET", "/tasks", { ...withToken, origin: "https://foreign.example" })).toBe("403 Forbidden origin");
    expect(await answer(unbound, "GET", "/tasks", { origin: OVERLAY })).toBe('401 {"error":"Unauthorized"}');
  });

  test("bound, its routes answer; bound in part, or another surface left out, the router does not start", async () => {
    expect(await answer({ ...unbound, tasks: httpBinding("tasks") }, "POST", `${TASK}/stop`, withToken)).toBe('200 {"route":"tasks.stop"}');
    const part = httpBinding("tasks");
    const routes = { ...part.routes, "tasks.answer": undefined } as unknown as typeof part.routes;
    expect(() => createRouter({ ...unbound, tasks: { ...part, routes } }, verifier)).toThrow("routes with no binding: tasks.answer");
    expect(() => createRouter({ ...unbound, rituals: undefined } as unknown as Bindings<string>, verifier)).toThrow("routes with no binding: rituals.view");
    expect(() => createRouter({ ...unbound, socket: undefined } as unknown as Bindings<string>, verifier)).toThrow("routes with no binding: socket.main");
  });
});

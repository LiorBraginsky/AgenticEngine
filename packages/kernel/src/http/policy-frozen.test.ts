/** The route table, the surface policies and the Origin allowlist cannot be changed at run time. */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { CLAIM_ORDER, HTTP_ROUTES, SURFACES } from "@agentic/contracts";
import { ALLOWED_ORIGINS, isOriginAllowed } from "./origin.js";
import { createSurfaceRouter, surfaceOf, type HttpSurfaceBinding } from "./router.js";

/** Every object reachable from `value` that is not frozen, by its path. */
function unfrozen(value: unknown, path: string): string[] {
  if (typeof value !== "object" || value === null) return [];
  const own = Object.isFrozen(value) ? [] : [path];
  return [...own, ...Object.entries(value).flatMap(([k, v]) => unfrozen(v, `${path}.${k}`))];
}

/** A write through a cast, as a careless or hostile caller would try it. */
type Writable = Record<string, unknown> & unknown[];
const writable = (v: unknown): Writable => v as Writable;

const PORT = 7777;
const TOKEN = ["fake", "token"].join("-");
const verifier = { verify: (h: string | null) => h === `Bearer ${TOKEN}`, verifyToken: (p: string | null) => p === TOKEN };
const memory: HttpSurfaceBinding<"memory"> = {
  routes: {
    "memory.threads": () => Response.json({ route: "memory.threads" }),
    "memory.thread": { check: () => undefined, handle: () => Response.json({ route: "memory.thread" }) },
    "memory.forget": () => Response.json({ route: "memory.forget" }),
    "memory.edit": () => Response.json({ route: "memory.edit" }),
    "memory.conversation": () => Response.json({ route: "memory.conversation" }),
    "memory.facts": () => Response.json({ route: "memory.facts" }),
  },
  fallback: () => new Response("Not Found", { status: 404 }),
};

// The token refusals below are logged; keep them out of the test output.
let errorSpy: ReturnType<typeof spyOn> | undefined;
beforeAll(() => {
  errorSpy = spyOn(console, "error").mockImplementation(() => undefined);
});
afterAll(() => errorSpy?.mockRestore());

/** What the router answers to a few requests whose answers depend on the policy data. */
async function answers(): Promise<string[]> {
  const router = createSurfaceRouter("memory", memory, verifier);
  const ask = async (path: string, headers: Record<string, string>): Promise<string> => {
    const res = await router.handle(new Request(`http://127.0.0.1:${PORT}${path}`, { headers: { host: `127.0.0.1:${PORT}`, ...headers } }), { hostPort: PORT });
    return `${path} ${res.status} ${await res.text()}`;
  };
  return [
    await ask("/memory/nowhere", {}),
    await ask("/memory/threads", {}),
    await ask("/memory/threads", { authorization: `Bearer ${TOKEN}` }),
    await ask("/memory/threads", { authorization: `Bearer ${TOKEN}`, origin: "https://foreign.example" }),
    surfaceOf("/settings/turns"),
    surfaceOf("/memory/threads"),
  ];
}

describe("policy data is deeply frozen", () => {
  test("the route table, every surface policy and the claim order", () => {
    expect(unfrozen(HTTP_ROUTES, "HTTP_ROUTES")).toEqual([]);
    expect(unfrozen(SURFACES, "SURFACES")).toEqual([]);
    expect(unfrozen(CLAIM_ORDER, "CLAIM_ORDER")).toEqual([]);
  });

  test("a write attempt throws and the router answers as before", async () => {
    const before = await answers();
    const attempts: (() => unknown)[] = [
      () => (writable(SURFACES.memory.quirks).segmentPaths = true),
      () => (writable(SURFACES.socket.quirks).featureBeforeOrigin = []),
      () => writable(SURFACES.socket.quirks.featureBeforeOrigin).push("socket.main"),
      () => (writable(SURFACES.memory.refusals.token).status = 200),
      () => (writable(SURFACES).settings = SURFACES.memory),
      () => (writable(HTTP_ROUTES.find((r) => r.id === "memory.threads")).auth = "oauth-state"),
      () => writable(HTTP_ROUTES).push({ ...HTTP_ROUTES[0] }),
      () => writable(CLAIM_ORDER).unshift("socket"),
    ];
    for (const attempt of attempts) expect(attempt).toThrow(TypeError);
    expect(await answers()).toEqual(before);
    expect(before).toEqual([
      `/memory/nowhere 401 ${JSON.stringify({ error: "Unauthorized" })}`,
      `/memory/threads 401 ${JSON.stringify({ error: "Unauthorized" })}`,
      `/memory/threads 200 ${JSON.stringify({ route: "memory.threads" })}`,
      "/memory/threads 403 Forbidden origin",
      "settings",
      "memory",
    ]);
  });
});

describe("the Origin allowlist export is read-only", () => {
  test("it lists the allowed origins, and add, delete and clear throw without changing the gate", () => {
    expect([...ALLOWED_ORIGINS].every((o) => isOriginAllowed(o))).toBe(true);
    expect(ALLOWED_ORIGINS.has("tauri://localhost")).toBe(true);
    const set = ALLOWED_ORIGINS as Set<string>;
    expect(() => set.add("https://foreign.example")).toThrow(TypeError);
    expect(() => set.delete("tauri://localhost")).toThrow(TypeError);
    expect(() => set.clear()).toThrow(TypeError);
    expect(Object.isFrozen(ALLOWED_ORIGINS)).toBe(true);
    expect(isOriginAllowed("https://foreign.example")).toBe(false);
    expect(isOriginAllowed("tauri://localhost")).toBe(true);
    expect([...ALLOWED_ORIGINS]).toEqual(["tauri://localhost", "http://tauri.localhost"]);
  });

  test("a value forced into the exported view does not reach the gate", () => {
    const foreign = "https://foreign.example";
    Set.prototype.add.call(ALLOWED_ORIGINS, foreign);
    try {
      expect(isOriginAllowed(foreign)).toBe(false);
    } finally {
      Set.prototype.delete.call(ALLOWED_ORIGINS, foreign);
    }
  });
});

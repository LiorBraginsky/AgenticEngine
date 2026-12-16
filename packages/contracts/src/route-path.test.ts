/** pathOf / methodOf / routeOf on their own: built from the route table, no router. */
import { describe, expect, test } from "bun:test";
import { HTTP_ROUTES, type RouteId } from "./http-routes.js";
import { methodOf, pathOf, routeOf } from "./route-path.js";

/** An untyped caller: what a call site that bypasses the types can pass. */
const loosePathOf = pathOf as (id: string, params?: unknown) => string;

const paramNames = (path: string): string[] => path.split("/").filter((s) => s.startsWith(":")).map((s) => s.slice(1));

describe("pathOf", () => {
  test("every route id builds a path with each parameter filled in", () => {
    for (const route of HTTP_ROUTES) {
      const names = paramNames(route.path);
      const params = Object.fromEntries(names.map((n) => [n, `v-${n}`]));
      const built = loosePathOf(route.id, names.length > 0 ? params : undefined);
      expect(built).toBe(route.path.replace(/:([a-z]+)/g, (_m, n: string) => `v-${n}`));
      expect(built).not.toContain(":");
    }
  });

  test("routes with no parameter take no second argument", () => {
    expect(pathOf("connectors.list")).toBe("/connectors");
    expect(pathOf("settings.voice-models-download")).toBe("/settings/voice-models/download");
    expect(pathOf("socket.main")).toBe("/");
    expect(pathOf("socket.bridge")).toBe("/bridge");
  });

  test("parameters are filled in by name", () => {
    expect(pathOf("connectors.catalog-add", { entry: "github" })).toBe("/connectors/catalog/github/add");
    expect(pathOf("rituals.run-start", { id: "r1" })).toBe("/rituals/runs/r1/start");
    expect(pathOf("proactive.item", { id: "0b5c2f3e-8a3b-4c1d-9e2f-1a2b3c4d5e6f" })).toBe("/proactive/items/0b5c2f3e-8a3b-4c1d-9e2f-1a2b3c4d5e6f");
  });

  test("a value is inserted with encodeURIComponent", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["a/b", "a%2Fb"],
      ["a b", "a%20b"],
      ["100%", "100%25"],
      ["%2F", "%252F"],
      ["a?b#c", "a%3Fb%23c"],
      ["é", "%C3%A9"],
      ["日本", "%E6%97%A5%E6%9C%AC"],
      ["💡", "%F0%9F%92%A1"],
      ["a&b=c+d", "a%26b%3Dc%2Bd"],
    ];
    for (const [raw, encoded] of cases) {
      expect(pathOf("memory.thread", { id: raw })).toBe(`/memory/thread/${encoded}`);
      expect(pathOf("rituals.update", { id: raw })).toBe(`/rituals/${encoded}`);
      expect(decodeURIComponent(encoded)).toBe(raw);
    }
  });

  test("a missing, empty or non-string parameter throws", () => {
    expect(() => loosePathOf("memory.thread")).toThrow('parameter "id" is missing or empty');
    expect(() => loosePathOf("memory.thread", {})).toThrow('parameter "id" is missing or empty');
    expect(() => loosePathOf("memory.thread", { id: "" })).toThrow('parameter "id" is missing or empty');
    expect(() => loosePathOf("memory.thread", { id: 7 })).toThrow('parameter "id" is missing or empty');
    expect(() => loosePathOf("connectors.catalog-add", { id: "x" })).toThrow('parameter "entry" is missing or empty');
  });

  test("an unknown id throws", () => {
    expect(() => loosePathOf("memory.nope")).toThrow("unknown route id: memory.nope");
    expect(() => loosePathOf("")).toThrow("unknown route id");
  });

  test("the types take exactly the route's parameters", () => {
    // @ts-expect-error -- memory.thread has a parameter, so it needs the second argument.
    expect(() => pathOf("memory.thread")).toThrow();
    // @ts-expect-error -- catalog-add's parameter is `entry`, not `id`.
    expect(() => pathOf("connectors.catalog-add", { id: "x" })).toThrow();
    // @ts-expect-error -- a route with no parameter takes no second argument.
    expect(pathOf("connectors.list", { id: "x" })).toBe("/connectors");
    // @ts-expect-error -- not a route id.
    expect(() => pathOf("memory.nope")).toThrow();
    // @ts-expect-error -- a parameter value is a string.
    expect(() => pathOf("memory.thread", { id: 7 })).toThrow();
  });

  test('a parameter that is exactly "." or ".." throws, on every route with parameters', () => {
    for (const route of HTTP_ROUTES) {
      const names = paramNames(route.path);
      if (names.length === 0) continue;
      for (const dot of [".", ".."]) {
        const params = Object.fromEntries(names.map((n) => [n, dot]));
        expect(() => loosePathOf(route.id, params)).toThrow(`[route-path] ${route.id}: parameter "${names[0]}" is a dot segment`);
      }
    }
    // Only the exact values: dots inside a longer value stay in one segment.
    expect(pathOf("memory.thread", { id: "..." })).toBe("/memory/thread/...");
    expect(pathOf("memory.thread", { id: "a.." })).toBe("/memory/thread/a..");
  });

  test("an inherited property is not a parameter", () => {
    expect(() => loosePathOf("memory.thread", Object.create({ id: "r1" }))).toThrow('[route-path] memory.thread: parameter "id" is missing or empty');
    expect(() => loosePathOf("connectors.catalog-add", Object.create({ entry: "github" }))).toThrow('parameter "entry" is missing or empty');
  });

  test("a lone surrogate throws a [route-path] error, not a bare URIError", () => {
    for (const value of ["\uD800", "a\uDFFFb"]) {
      let thrown: unknown;
      try {
        pathOf("memory.thread", { id: value });
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(URIError);
      expect((thrown as Error).message).toBe('[route-path] memory.thread: parameter "id" is not well-formed Unicode');
    }
  });
});

describe("routeOf / methodOf", () => {
  test("every id gives its own frozen spec and method", () => {
    for (const route of HTTP_ROUTES) {
      const id: RouteId = route.id;
      expect(routeOf(id)).toBe(route);
      expect(Object.isFrozen(routeOf(id))).toBe(true);
      expect(methodOf(id)).toBe(route.method);
    }
  });

  test("the method type is narrowed to the route's", () => {
    const m: "PATCH" = methodOf("connectors.update");
    expect(m).toBe("PATCH");
  });

  test("an unknown id throws", () => {
    expect(() => (routeOf as (id: string) => unknown)("nope")).toThrow("unknown route id: nope");
    expect(() => (methodOf as (id: string) => unknown)("nope")).toThrow("unknown route id: nope");
  });
});

/** Compile-time rules of `send`: each `@ts-expect-error` below must stay an error (tsc fails on an unused one). */
import { expect, test } from "bun:test";
import { createDaemonClient, type CallableRouteId } from "./index.js";

const client = createDaemonClient({ fetchFn: () => Promise.resolve(new Response(null, { status: 204 })), token: "t" });

/** Never called: only type-checked. */
export function typeRules(): void {
  // Right shapes compile.
  void client.send("settings.view");
  void client.send("memory.thread", { params: { id: "x" } });
  void client.send("settings.save", { body: {} as never }, { headers: { "if-match": '"r"' } });
  void client.send("proactive.list", { query: { after: "0" } });
  void client.send("connectors.check", { params: { id: "c" } }, { timeoutMs: null });
  const read: Promise<number> = client.send("settings.view", undefined, { read: () => Promise.resolve(1) }).then((s) => (s.kind === "response" ? s.value : 0));
  void read;

  // @ts-expect-error an id the route table does not have
  void client.send("settings.nope");
  // @ts-expect-error a route no overlay code calls (ROUTE_IO client: false)
  void client.send("proactive.offer", { body: {} });
  // @ts-expect-error a route with a parameter needs its params
  void client.send("memory.thread");
  // @ts-expect-error a parameter the route does not have
  void client.send("memory.thread", { params: { thread: "x" } });
  // @ts-expect-error a route without parameters takes none
  void client.send("settings.view", { params: { id: "x" } });
  // @ts-expect-error a json route needs its body
  void client.send("settings.key", {});
  // @ts-expect-error a body of the wrong type
  void client.send("settings.key", { body: { provider: 1, value: "v" } });
  // @ts-expect-error a body on a route that takes none
  void client.send("connectors.check", { params: { id: "c" }, body: {} });
  // @ts-expect-error a query route takes a query, not a body
  void client.send("proactive.list", { body: { after: "0" } });
  // @ts-expect-error the token header cannot be set by a caller
  void client.send("settings.view", undefined, { headers: { Authorization: "Bearer x" } });
  // @ts-expect-error a route's own header is not allowed on another route
  void client.send("settings.view", undefined, { headers: { "if-match": "x" } });
}

test("the callable ids leave out the client: false routes", () => {
  const ids: CallableRouteId[] = ["settings.view", "memory.forget"];
  expect(ids).toHaveLength(2);
  expect(typeof typeRules).toBe("function");
});

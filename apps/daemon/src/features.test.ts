/** The external-agent feature off binds no route: `/bridge` is left to the router's `off` refusal. */
import { expect, test } from "bun:test";
import { externalAgentSockets, type ExternalAgents } from "./features.js";

test("off: no socket route is bound", () => {
  expect(externalAgentSockets(undefined)).toEqual({});
  expect("socket.bridge" in externalAgentSockets(undefined)).toBe(false);
});

test("on: /bridge is bound with no switch of its own, and each socket gets its own data", () => {
  const external = { stop: () => undefined } as unknown as ExternalAgents; // only its presence is read
  const routes = externalAgentSockets(external);
  const bridge = routes["socket.bridge"];
  expect(bridge?.enabled).toBeUndefined();
  const a = bridge?.data();
  const b = bridge?.data();
  expect(a).toEqual({ sessionIds: new Set<string>(), bridge: true });
  expect(a?.sessionIds).not.toBe(b?.sessionIds);
});

/** The bridge socket's path in the wire is the route table's. */
import { expect, test } from "bun:test";
import { HTTP_ROUTES } from "@agentic/contracts";
import { BRIDGE_WS_PATH } from "./wire.js";

test("BRIDGE_WS_PATH is the path of the table's bridge socket", () => {
  expect(HTTP_ROUTES.find((r) => r.id === "socket.bridge")?.path).toBe(BRIDGE_WS_PATH);
});

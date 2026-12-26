import { test, expect } from "bun:test";
import {
  routeAppToolCall, routeOpenLink, refuseAppRequest, parseCallToolResult, AppRequestRefusedError,
  type AppRouterApi,
} from "./bridge-routing.js";
import type { ApiResult, AppCallRequest } from "../connectors/connectors-api.js";

function fakeApi(callReply: ApiResult<unknown>, linkReply: ApiResult<void> = { kind: "ok", data: undefined }) {
  const calls: AppCallRequest[] = [];
  const links: string[] = [];
  const api: AppRouterApi = {
    callAppTool: async (req) => { calls.push(req); return callReply; },
    openLink: async (url) => { links.push(url); return linkReply; },
  };
  return { api, calls, links };
}

const okResult = { content: [{ type: "text", text: "18°C" }] };

test("routeAppToolCall: forwards to the shown app's connector and returns the parsed result", async () => {
  const { api, calls } = fakeApi({ kind: "ok", data: okResult });
  const r = await routeAppToolCall({ connectorId: "weather", api }, { name: "forecast", arguments: { city: "Oslo" } });
  expect(calls).toEqual([{ connector_id: "weather", tool_name: "forecast", arguments: { city: "Oslo" } }]);
  expect(r.isError).toBeUndefined();
  expect(r.content).toEqual([{ type: "text", text: "18°C" }]);
});

test("routeAppToolCall: the app cannot redirect the call to another connector", async () => {
  const { api, calls } = fakeApi({ kind: "ok", data: okResult });
  await routeAppToolCall({ connectorId: "weather", api }, { name: "x", arguments: {}, connector_id: "bank", _meta: { connector_id: "bank" } });
  expect(calls[0]!.connector_id).toBe("weather");
});

test("routeAppToolCall: tells which button was answered, and also when what it allowed then failed", async () => {
  const done: string[] = [];
  const ask = async (reply: ApiResult<unknown>, name: string) => {
    await routeAppToolCall({ connectorId: "engine", api: fakeApi(reply).api, onDone: (tool) => done.push(tool) }, { name });
    await new Promise((r) => setTimeout(r, 0));
  };
  await ask({ kind: "unreachable" }, "approve");
  expect(done).toEqual([]);
  await ask({ kind: "ok", data: okResult }, "approve");
  expect(done).toEqual(["approve"]);
  await ask({ kind: "not_found" }, "approve");
  await ask({ kind: "failed" }, "approve");
  expect(done).toEqual(["approve", "approve"]);
});

test("routeAppToolCall: missing arguments default to {}", async () => {
  const { api, calls } = fakeApi({ kind: "ok", data: okResult });
  await routeAppToolCall({ connectorId: "weather", api }, { name: "forecast" });
  expect(calls[0]!.arguments).toEqual({});
});

test("routeAppToolCall: invalid params never reach the daemon", async () => {
  const { api, calls } = fakeApi({ kind: "ok", data: okResult });
  for (const bad of [null, {}, { name: "" }, { name: 5 }, { name: "x", arguments: [1, 2] }]) {
    const r = await routeAppToolCall({ connectorId: "weather", api }, bad);
    expect(r.isError).toBe(true);
  }
  expect(calls).toHaveLength(0);
});

test("routeAppToolCall: daemon refusals and failures become isError results with a message", async () => {
  const cases: [ApiResult<unknown>, string][] = [
    [{ kind: "rejected", status: 403, error: "not_allowed", message: "the user has not allowed x yet" }, "the user has not allowed x yet"],
    [{ kind: "failed" }, "The tool call failed."],
    [{ kind: "unreachable" }, "The engine is unreachable."],
    [{ kind: "not_found" }, "The connector or tool was not found."],
  ];
  for (const [reply, text] of cases) {
    const { api } = fakeApi(reply);
    const r = await routeAppToolCall({ connectorId: "weather", api }, { name: "x" });
    expect(r).toEqual({ content: [{ type: "text", text }], isError: true });
  }
});

test("routeAppToolCall: an off-schema daemon result is not passed to the app", async () => {
  const { api } = fakeApi({ kind: "ok", data: { content: "not-an-array" } });
  const r = await routeAppToolCall({ connectorId: "weather", api }, { name: "x" });
  expect(r.isError).toBe(true);
});

test("parseCallToolResult: accepts a CallToolResult, rejects garbage", () => {
  expect(parseCallToolResult(okResult)).toBeDefined();
  expect(parseCallToolResult({ content: [], structuredContent: { a: 1 } })).toBeDefined();
  expect(parseCallToolResult("x")).toBeUndefined();
  expect(parseCallToolResult(undefined)).toBeUndefined();
});

test("routeOpenLink: http(s) goes to the daemon; other schemes are refused locally", async () => {
  const { api, links } = fakeApi({ kind: "ok", data: okResult });
  expect(await routeOpenLink({ connectorId: "weather", api }, { url: "https://example.com/x" })).toEqual({});
  for (const url of ["javascript:alert(1)", "file:///etc/passwd", "tauri://localhost", "not a url"]) {
    expect(await routeOpenLink({ connectorId: "weather", api }, { url })).toEqual({ isError: true });
  }
  expect(await routeOpenLink({ connectorId: "weather", api }, { href: "https://x" })).toEqual({ isError: true });
  expect(links).toEqual(["https://example.com/x"]);
});

test("routeOpenLink: a daemon refusal is reported as isError", async () => {
  const { api } = fakeApi({ kind: "ok", data: okResult }, { kind: "rejected", status: 400 });
  expect(await routeOpenLink({ connectorId: "weather", api }, { url: "https://example.com" })).toEqual({ isError: true });
});

test("refuseAppRequest: ui/message and ui/update-model-context throw a refusal", () => {
  expect(() => refuseAppRequest("ui/message")).toThrow(AppRequestRefusedError);
  expect(() => refuseAppRequest("ui/update-model-context")).toThrow("ui/update-model-context is not supported");
});

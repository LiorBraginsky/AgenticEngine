import { test, expect } from "bun:test";
import { decideRender, decideTextRender, decideAppRender } from "./tool-call-handler.js";

const colorPickerToolCall = {
  type: "tool_call" as const,
  session_id: "srv-1",
  call_id: "call-1",
  payload: {
    tool: "show_color_picker" as const,
    args: { picker: { primitive: "color-picker" as const, question: "Pick", palette: [{ label: "Red", hex: "#FF0000" }] } },
  },
};

test("decideRender returns render with the picker when tool_call matches confirmed session", () => {
  const d = decideRender(colorPickerToolCall, "srv-1");
  expect(d.kind).toBe("render");
  if (d.kind === "render") {
    expect(d.session_id).toBe("srv-1");
    expect(d.call_id).toBe("call-1");
    expect(d.picker.question).toBe("Pick");
    expect(d.picker.palette[0]!.label).toBe("Red");
  }
});

test("decideRender ignores a tool_call for an unconfirmed/mismatched session", () => {
  expect(decideRender(colorPickerToolCall, undefined).kind).toBe("ignore");
  expect(decideRender(colorPickerToolCall, "other").kind).toBe("ignore");
});

test("decideRender ignores an unknown tool gracefully (no throw, forward-compat)", () => {
  const unknown = { ...colorPickerToolCall, payload: { tool: "show_mystery", args: {} } } as unknown as Parameters<typeof decideRender>[0];
  expect(() => decideRender(unknown, "srv-1")).not.toThrow();
  expect(decideRender(unknown, "srv-1").kind).toBe("ignore");
});

import { buildToolResult, buildToolCancel } from "./tool-call-handler.js";
import { parseEnvelope } from "@agentic/protocol";

test("buildToolResult emits a contract-valid tool_result with picked nested under payload.result", () => {
  const msg = buildToolResult("srv-1", "call-1", { label: "Azure", hex: "#1E90FF" });
  expect(parseEnvelope(msg).kind).toBe("ok");
  expect(msg.payload.result.picked.label).toBe("Azure");
});

test("buildToolCancel emits a contract-valid tool_cancel carrying call_id", () => {
  const msg = buildToolCancel("srv-1", "call-1");
  expect(parseEnvelope(msg).kind).toBe("ok");
  expect(msg.call_id).toBe("call-1");
});

// ---------------------------------------------------------------------------
// decideTextRender tests (C3-2)
// ---------------------------------------------------------------------------

const showTextToolCall = {
  type: "tool_call" as const,
  session_id: "srv-1",
  call_id: "call-txt-1",
  payload: {
    tool: "show_text" as const,
    args: { text: { primitive: "text" as const, content: "Hello from Claude" } },
  },
};

test("decideTextRender returns render-text with content when tool_call matches confirmed session", () => {
  const d = decideTextRender(showTextToolCall, "srv-1");
  expect(d.kind).toBe("render-text");
  if (d.kind === "render-text") {
    expect(d.content).toBe("Hello from Claude");
  }
});

test("decideTextRender returns ignore for unconfirmed session", () => {
  expect(decideTextRender(showTextToolCall, undefined).kind).toBe("ignore");
});

test("decideTextRender returns ignore for mismatched session_id", () => {
  expect(decideTextRender(showTextToolCall, "other-session").kind).toBe("ignore");
});

// REGRESSION GUARD: decideRender (color-picker decider) must NOT claim a show_text call.
test("decideRender (color-picker) ignores a show_text tool_call — regression guard", () => {
  const d = decideRender(showTextToolCall as unknown as Parameters<typeof decideRender>[0], "srv-1");
  expect(d.kind).toBe("ignore");
});

// ---------------------------------------------------------------------------
// decideAppRender tests (Phase 3a D4 — show_app, display-only)
// ---------------------------------------------------------------------------

const validApp = {
  connector_id: "weather-1",
  tool_name: "get_forecast",
  title: "Forecast",
  html: "<!doctype html><html><body>hi</body></html>",
  csp: { connect_domains: ["https://api.example.com"], resource_domains: [] },
  tool_input: { city: "Paris" },
  tool_result: { content: [{ type: "text", text: "sunny" }] },
};

const showAppToolCall = {
  type: "tool_call" as const,
  session_id: "srv-1",
  call_id: "call-app-1",
  payload: { tool: "show_app" as const, args: { app: validApp } },
};

test("decideAppRender returns render-app with the app when tool_call matches confirmed session", () => {
  const d = decideAppRender(showAppToolCall, "srv-1");
  expect(d.kind).toBe("render-app");
  if (d.kind === "render-app") {
    expect(d.app.connector_id).toBe("weather-1");
    expect(d.app.tool_input).toEqual({ city: "Paris" });
  }
});

test("decideAppRender ignores unconfirmed / mismatched sessions", () => {
  expect(decideAppRender(showAppToolCall, undefined).kind).toBe("ignore");
  expect(decideAppRender(showAppToolCall, "other").kind).toBe("ignore");
});

test("decideAppRender ignores show_text and show_color_picker calls", () => {
  expect(decideAppRender(showTextToolCall, "srv-1").kind).toBe("ignore");
  expect(decideAppRender(colorPickerToolCall, "srv-1").kind).toBe("ignore");
});

test("decideAppRender re-validates args and ignores a malformed app (never throws)", () => {
  const badOrigin = {
    ...showAppToolCall,
    payload: { tool: "show_app" as const, args: { app: { ...validApp, csp: { connect_domains: ["https://x.com; script-src *"], resource_domains: [] } } } },
  };
  expect(decideAppRender(badOrigin, "srv-1").kind).toBe("ignore");
  const noHtml = { ...showAppToolCall, payload: { tool: "show_app" as const, args: { app: { ...validApp, html: "" } } } };
  expect(decideAppRender(noHtml, "srv-1").kind).toBe("ignore");
  const garbage = { ...showAppToolCall, payload: { tool: "show_app", args: null } } as unknown as Parameters<typeof decideAppRender>[0];
  expect(() => decideAppRender(garbage, "srv-1")).not.toThrow();
  expect(decideAppRender(garbage, "srv-1").kind).toBe("ignore");
});

test("decideTextRender / decideRender do not claim a show_app call — regression guard", () => {
  expect(decideTextRender(showAppToolCall, "srv-1").kind).toBe("ignore");
  expect(decideRender(showAppToolCall, "srv-1").kind).toBe("ignore");
});

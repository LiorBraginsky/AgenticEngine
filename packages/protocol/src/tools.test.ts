import { test, expect } from "bun:test";
import {
  ShowColorPickerArgs,
  ShowColorPickerResult,
  ShowTextArgs,
  ToolCallPayload,
  ToolResultPayload,
  KNOWN_TOOLS,
  classifyTool,
  TOOL_INTERACTION,
  toolInteraction,
} from "./tools.js";
import { ColorPickerPrimitive } from "./primitives.js";

const validArgs = {
  picker: {
    primitive: "color-picker",
    question: "Pick an accent",
    palette: [{ label: "Navy", hex: "#1A2B3C" }],
  },
};

test("ShowColorPickerArgs composes the primitive by single reference", () => {
  const parsed = ShowColorPickerArgs.parse(validArgs);
  expect(parsed.picker.question).toBe("Pick an accent");
  expect(parsed.picker.palette[0]!.label).toBe("Navy");
});

test("ColorPickerPrimitive is the standalone source of truth", () => {
  expect(ColorPickerPrimitive.safeParse(validArgs.picker).success).toBe(true);
});

test("palette must have at least one swatch", () => {
  const bad = { picker: { ...validArgs.picker, palette: [] } };
  expect(ShowColorPickerArgs.safeParse(bad).success).toBe(false);
});

test("malformed hex is rejected (no throw via safeParse)", () => {
  const bad = { picker: { ...validArgs.picker, palette: [{ label: "X", hex: "1A2B3C" }] } };
  expect(ShowColorPickerArgs.safeParse(bad).success).toBe(false);
});

test("ShowColorPickerResult is just {picked}; no cancel variant", () => {
  const ok = ShowColorPickerResult.safeParse({ picked: { label: "Navy", hex: "#1A2B3C" } });
  expect(ok.success).toBe(true);
});

test("ToolCallPayload rejects unknown tool name (discriminated union)", () => {
  expect(ToolCallPayload.safeParse({ tool: "show_mystery", args: {} }).success).toBe(false);
});

test("classifyTool: known tool", () => {
  expect(classifyTool("show_color_picker")).toEqual({ known: true, name: "show_color_picker" });
});

test("classifyTool: unknown tool handled gracefully, no throw", () => {
  expect(classifyTool("show_mystery")).toEqual({ known: false });
  expect(classifyTool(undefined)).toEqual({ known: false });
});

// ── Task 2: ShowTextArgs + show_text in ToolCallPayload + KNOWN_TOOLS ────────

const validTextArgs = { text: { primitive: "text", content: "Sunset orange is #FF5E3A." } };

test("ShowTextArgs composes the text primitive by single reference", () => {
  const parsed = ShowTextArgs.parse(validTextArgs);
  expect(parsed.text.content).toBe("Sunset orange is #FF5E3A.");
  expect(parsed.text.primitive).toBe("text");
});

test("ShowTextArgs rejects missing content", () => {
  expect(ShowTextArgs.safeParse({ text: { primitive: "text" } }).success).toBe(false);
});

test("ShowTextArgs rejects non-string content", () => {
  expect(ShowTextArgs.safeParse({ text: { primitive: "text", content: 5 } }).success).toBe(false);
});

test("ToolCallPayload accepts show_text (tool union grew additively)", () => {
  const r = ToolCallPayload.safeParse({ tool: "show_text", args: validTextArgs });
  expect(r.success).toBe(true);
});

test("ToolCallPayload still accepts show_color_picker (existing variant unchanged)", () => {
  const r = ToolCallPayload.safeParse({ tool: "show_color_picker", args: validArgs });
  expect(r.success).toBe(true);
});

test("ToolCallPayload tool union has exactly 3 known tools", () => {
  // structural witness: 1 (v0) + show_text + show_app (Phase 3a D4). Asserts ADDITIVE growth.
  expect(ToolCallPayload.options.length).toBe(3);
});

test("ToolResultPayload does NOT accept show_text (display-only: no result)", () => {
  expect(ToolResultPayload.safeParse({ tool: "show_text", result: { content: "x" } }).success).toBe(false);
  // and the result union did not grow
  expect(ToolResultPayload.options.length).toBe(1);
});

test("KNOWN_TOOLS includes show_text; classifyTool knows it", () => {
  expect(KNOWN_TOOLS).toContain("show_text");
  expect(classifyTool("show_text")).toEqual({ known: true, name: "show_text" });
});

// ── Task 3: TOOL_INTERACTION + toolInteraction ────────────────────────────────

test("TOOL_INTERACTION marks show_text display-only and show_color_picker interactive", () => {
  expect(TOOL_INTERACTION.show_text).toBe("display-only");
  expect(TOOL_INTERACTION.show_color_picker).toBe("interactive");
});

test("TOOL_INTERACTION is total over KNOWN_TOOLS (every tool classified)", () => {
  for (const t of KNOWN_TOOLS) {
    expect(TOOL_INTERACTION[t]).toBeDefined();
  }
});

test("toolInteraction: display-only consumer branch is readable by name alone", () => {
  expect(toolInteraction("show_text")).toBe("display-only");
  expect(toolInteraction("show_color_picker")).toBe("interactive");
});

test("toolInteraction: unknown tool => undefined, never throws", () => {
  expect(toolInteraction("show_mystery")).toBeUndefined();
  expect(() => toolInteraction("show_mystery")).not.toThrow();
});

// ── show_app (Phase 3a spec D4) ─────────────────────────────────────────────
import { ShowAppArgs, APP_HTML_MAX_CHARS } from "./tools.js";

const validApp = {
  app: {
    connector_id: "weather",
    tool_name: "forecast",
    title: "Forecast",
    html: "<html><body>hi</body></html>",
    csp: { connect_domains: ["https://api.example.com"], resource_domains: [] },
    tool_input: { city: "Kyiv" },
    tool_result: { content: [{ type: "text", text: "sunny" }] },
  },
};

test("show_app is a known display-only tool", () => {
  expect(classifyTool("show_app")).toEqual({ known: true, name: "show_app" });
  expect(toolInteraction("show_app")).toBe("display-only");
  expect(ToolCallPayload.safeParse({ tool: "show_app", args: validApp }).success).toBe(true);
});

test("show_app has no tool_result variant (display-only on the wire)", () => {
  expect(ToolResultPayload.safeParse({ tool: "show_app", result: {} }).success).toBe(false);
});

test("show_app rejects non-https CSP origins, paths and bad connector ids", () => {
  const withCsp = (d: string) => ({ app: { ...validApp.app, csp: { connect_domains: [d], resource_domains: [] } } });
  expect(ShowAppArgs.safeParse(withCsp("http://api.example.com")).success).toBe(false);
  expect(ShowAppArgs.safeParse(withCsp("https://api.example.com/path")).success).toBe(false);
  expect(ShowAppArgs.safeParse(withCsp("https://*")).success).toBe(false);
  expect(ShowAppArgs.safeParse({ app: { ...validApp.app, connector_id: "Bad Id" } }).success).toBe(false);
});

test("show_app caps the html size", () => {
  const big = { app: { ...validApp.app, html: "x".repeat(APP_HTML_MAX_CHARS + 1) } };
  expect(ShowAppArgs.safeParse(big).success).toBe(false);
});

test("show_app rejects a CSP origin that carries credentials", () => {
  for (const origin of ["https://user@api.example.com", `https://${["user", "word"].join(":")}@api.example.com`]) {
    for (const csp of [{ connect_domains: [origin], resource_domains: [] }, { connect_domains: [], resource_domains: [origin] }]) {
      expect(ShowAppArgs.safeParse({ app: { ...validApp.app, csp } }).success).toBe(false);
    }
  }
});

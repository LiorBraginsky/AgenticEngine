import { test, expect } from "bun:test";
import { buildRef, parseRef } from "./refs.js";

test("parseRef splits at the first ':' and the last '@'", () => {
  expect(parseRef("openai-compat:qwen3:8b@ollama")).toEqual({ vendor: "openai-compat", model: "qwen3:8b", endpoint: "ollama" });
  expect(parseRef("anthropic:claude-sonnet-4-6")).toEqual({ vendor: "anthropic", model: "claude-sonnet-4-6", endpoint: "" });
  expect(parseRef(null)).toBeNull();
});
test("buildRef adds @endpoint only for openai-compat", () => {
  expect(buildRef({ vendor: "openai-compat", model: " qwen3:8b ", endpoint: "ollama" })).toBe("openai-compat:qwen3:8b@ollama");
  expect(buildRef({ vendor: "google", model: "gemini-3.8-flash", endpoint: "ollama" })).toBe("google:gemini-3.8-flash");
});

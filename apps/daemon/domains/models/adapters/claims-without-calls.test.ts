import { expect, test } from "bun:test";
import { claimsWithoutCalls } from "./claims-without-calls.js";

test("only a model that was caught is checked, whichever service it comes through", () => {
  const caught = (provider: string, model: string): boolean => claimsWithoutCalls({ provider, model });
  expect(caught("xai", "grok-4.7")).toBe(true);
  expect(caught("openai-compat", "x-ai/grok-4.7")).toBe(true);
  expect(caught("xai", "grok-4.3")).toBe(false);
  expect(caught("anthropic", "claude-sonnet-5-5")).toBe(false);
});

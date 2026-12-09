import { test, expect, spyOn, describe } from "bun:test";
import { roleModelRef, roleSecretName, DEFAULT_ROLE_MODELS } from "./config.js";

test("unset role env gives the pre-S1 defaults (no behavior change)", () => {
  expect(roleModelRef("brain", {})).toEqual({ provider: "anthropic", model: "claude-sonnet-4-6" });
  expect(roleModelRef("memory", {})).toEqual({ provider: "anthropic", model: "claude-haiku-5-5" });
});

test("AGENTIC_MODEL_BRAIN=provider:model overrides the brain only", () => {
  const env = { AGENTIC_MODEL_BRAIN: "anthropic:claude-sonnet-5-5" };
  expect(roleModelRef("brain", env)).toEqual({ provider: "anthropic", model: "claude-sonnet-5-5" });
  expect(roleModelRef("memory", env)).toEqual(DEFAULT_ROLE_MODELS.memory);
});

test("invalid or unsupported values fall back to the default with a named error (never throw)", () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(roleModelRef("brain", { AGENTIC_MODEL_BRAIN: "no-colon" })).toEqual(DEFAULT_ROLE_MODELS.brain);
    expect(roleModelRef("brain", { AGENTIC_MODEL_BRAIN: "acme:some-model" })).toEqual(DEFAULT_ROLE_MODELS.brain);
    expect(roleModelRef("brain", { AGENTIC_MODEL_BRAIN: "anthropic:bad model;rm" })).toEqual(DEFAULT_ROLE_MODELS.brain);
    expect(err).toHaveBeenCalledTimes(3);
    expect(String(err.mock.calls[0]?.[0])).toContain("AGENTIC_MODEL_BRAIN");
  } finally {
    err.mockRestore();
  }
});

describe("roleSecretName (S2a)", () => {
  test("the memory role's vendor decides which secret is needed", () => {
    expect(roleSecretName("memory", {})).toBe("ANTHROPIC_API_KEY");
    expect(roleSecretName("brain", { AGENTIC_MODEL_BRAIN: "anthropic:claude-sonnet-5-5" })).toBe("ANTHROPIC_API_KEY");
  });
});

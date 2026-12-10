import { test, expect } from "bun:test";
import { parseEvalArgs } from "./args.js";

test("defaults: the brain model, 3 repeats, every case", () => {
  const a = parseEvalArgs([], { AGENTIC_MODEL_BRAIN: "openai-compat:qwen3:8b@ollama" });
  expect(a.models).toEqual(["openai-compat:qwen3:8b@ollama"]);
  expect(a.repeats).toBe(3);
  expect(a.caseIds.length).toBeGreaterThan(3);
});

test("several models, chosen cases, JSON path", () => {
  const a = parseEvalArgs(["--models=openai-compat:qwen3:8b@ollama,google:gemini-3.5-flash-lite", "--cases=recall,small-talk", "--repeats=5", "--json=/tmp/x.json"], {});
  expect(a).toEqual({ models: ["openai-compat:qwen3:8b@ollama", "google:gemini-3.5-flash-lite"], repeats: 5, caseIds: ["recall", "small-talk"], json: "/tmp/x.json" });
});

test("fail closed: unknown flag, unknown case, bad repeats, bad ref, no model", () => {
  expect(() => parseEvalArgs(["--model=x"], { AGENTIC_MODEL_BRAIN: "anthropic:m" })).toThrow("unknown argument");
  expect(() => parseEvalArgs(["--cases=nope"], { AGENTIC_MODEL_BRAIN: "anthropic:m" })).toThrow("unknown case");
  expect(() => parseEvalArgs(["--repeats=0"], { AGENTIC_MODEL_BRAIN: "anthropic:m" })).toThrow("--repeats");
  expect(() => parseEvalArgs(["--models=nocolon"], {})).toThrow("bad model ref");
  expect(() => parseEvalArgs([], {})).toThrow("no model");
  expect(() => parseEvalArgs(["--models="], { AGENTIC_MODEL_BRAIN: "anthropic:m" })).toThrow("needs a value");
  expect(() => parseEvalArgs(["--cases="], { AGENTIC_MODEL_BRAIN: "anthropic:m" })).toThrow("needs a value");
  expect(() => parseEvalArgs(["--json"], { AGENTIC_MODEL_BRAIN: "anthropic:m" })).toThrow("needs a value");
});

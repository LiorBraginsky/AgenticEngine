import { expect, test } from "bun:test";
import type { TaskModel } from "@agentic/contracts";
import type { ModelClient } from "../models/index.js";
import { namedModel, saysModel, type NamedModelDeps } from "./named-model.js";

const model = (ref: string, name: string, service: string | null, local = false): TaskModel => ({ ref, name, service, local });
const GROK = model("xai:grok", "Grok 4", "xAI");
const GROK_ROUTED = model("openai-compat:grok@router", "Grok 4", "OpenRouter");
const GEMMA = model("openai-compat:gemma@mac", "Gemma", null, true);

const client = (tools: boolean): ModelClient => ({ ref: { provider: "p", model: "m" }, capabilities: { tools, streaming: true, promptCaching: false }, async *stream() {} });
const deps = (over: Partial<NamedModelDeps> = {}): NamedModelDeps => ({
  models: () => [GROK, GROK_ROUTED, GEMMA],
  whyNot: () => undefined,
  client: () => client(true),
  keyMissing: () => false,
  toolSupport: () => Promise.resolve("no"),
  ...over,
});

test("an AI that two services give is a question, and its service or id answers it", async () => {
  expect(await namedModel(deps(), "grok 4")).toMatchObject({ ok: false, fits: [GROK, GROK_ROUTED] });
  expect(await namedModel(deps(), "Grok 4 from OpenRouter")).toStrictEqual({ ok: true, model: GROK_ROUTED });
  expect(await namedModel(deps(), "xai:grok")).toStrictEqual({ ok: true, model: GROK });
});

test("only the name of an AI, in whole words, counts as naming it", () => {
  expect(saysModel("Compare them on grok 4, please.", GROK)).toBe(true);
  expect(saysModel("What does xAI cost?", GROK)).toBe(false);
  expect(saysModel("Engrok 40 and more", GROK)).toBe(false);
});

test.each(["yes", "unknown"] as const)("an AI whose tools are not known from its name is asked, and %s lets it work", async (support) => {
  expect(await namedModel(deps({ client: () => client(false), toolSupport: () => Promise.resolve(support) }), "Gemma")).toMatchObject({ ok: true });
});

test("the question which one offers only the AIs that may do tasks now", async () => {
  const rests = (...refs: string[]): NamedModelDeps => deps({ whyNot: (ref) => (refs.includes(ref) ? "paused" : undefined) });
  expect(await namedModel(rests(GROK.ref), "grok 4")).toMatchObject({ ok: false, why: expect.stringContaining("only one of them"), fits: [GROK_ROUTED] });
  expect(await namedModel(rests(GROK.ref, GROK_ROUTED.ref), "grok 4")).toMatchObject({ ok: false, why: expect.stringContaining("None of the AI models with this name"), fits: [GEMMA] });
});

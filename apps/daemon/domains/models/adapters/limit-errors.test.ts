import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { _resetMemo } from "../../secrets/index.js";
import { complete } from "../complete.js";
import type { ModelClient, ModelRequest } from "../types.js";
import { createAnthropicModelClient } from "./anthropic.js";
import { createChatGPTModelClient } from "./chatgpt.js";
import { createGoogleModelClient } from "./google.js";
import { createOpenAICompatModelClient } from "./openai-compat.js";
import { createOpenAIModelClient } from "./openai.js";
import { createXaiModelClient } from "./xai.js";

const REQ: ModelRequest = { system: "s", messages: [{ role: "user", content: "hello" }], maxTokens: 16 };

type Fetch = typeof globalThis.fetch;
const compat = (name: string, loopback: boolean) => (fetch: Fetch): ModelClient =>
  createOpenAICompatModelClient({
    apiKey: "test-key",
    maxRetries: 0,
    fetch,
    ref: { provider: "openai-compat", model: "m", endpoint: name },
    endpoint: { name, baseUrl: loopback ? "http://127.0.0.1:47781/v1" : `https://${name}.example/v1`, loopback, profile: "generic" },
    secret: null,
    tools: false,
  });

const anthropic = (fetch: Fetch) => createAnthropicModelClient({ model: "m", apiKey: "test-key", maxRetries: 0, fetch });
const openai = (fetch: Fetch) => createOpenAIModelClient({ model: "m", apiKey: "test-key", maxRetries: 0, fetch });
const google = (fetch: Fetch) => createGoogleModelClient({ model: "m", apiKey: "test-key", maxRetries: 0, fetch });
const chatgpt = (fetch: Fetch) => createChatGPTModelClient({ model: "m", accessToken: async () => ({ ok: true, token: "test-token" }), fetch });
const xai = (fetch: Fetch) => createXaiModelClient({ model: "grok-4.7", apiKey: "test-key", maxRetries: 0, fetch });
const openrouter = compat("openrouter", false);
const deepseek = compat("deepseek", false);
const llamaServer = compat("engine", true);

const anthropicBody = (type: string, message: string, details?: unknown) => ({ type: "error", error: { type, message, ...(details ? { details } : {}) } });
const openaiBody = (code: string, type: string, message: string) => ({ error: { message, type, param: null, code } });

let quiet: { mockRestore(): void };
beforeEach(() => {
  _resetMemo();
  quiet = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => quiet.mockRestore());

async function kindOf(create: (fetch: Fetch) => ModelClient, reply: () => Response): Promise<string> {
  const res = await complete(create((async () => reply()) as unknown as Fetch), REQ);
  return res.ok ? "ok" : res.kind;
}

describe("a refused request says whether it was too long or the money ran out", () => {
  test.each([
    ["anthropic, long prompt", anthropic, 400, anthropicBody("invalid_request_error", "prompt is too long: 1000300 tokens > 1000000 maximum"), "too_long"],
    ["anthropic, too many bytes", anthropic, 413, anthropicBody("request_too_large", "Request exceeds the maximum size"), "too_long"],
    ["anthropic, no credit", anthropic, 400, anthropicBody("invalid_request_error", "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."), "no_credit"],
    ["anthropic, billing", anthropic, 402, anthropicBody("billing_error", "There is an issue with your billing"), "no_credit"],
    ["anthropic, own spend limit", anthropic, 400, anthropicBody("invalid_request_error", "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC."), "no_credit"],
    ["anthropic, monthly cap", anthropic, 429, anthropicBody("rate_limit_error", "You have reached your API usage limits", { error_code: "enforced_spend_limit_reached" }), "no_credit"],
    ["anthropic, ordinary rate limit", anthropic, 429, anthropicBody("rate_limit_error", "This request would exceed your rate limit"), "rate_limit"],
    ["anthropic, unknown model", anthropic, 404, anthropicBody("not_found_error", "model: claude-made-up"), "bad_request"],
    ["anthropic, other bad request", anthropic, 400, anthropicBody("invalid_request_error", "max_tokens: must be greater than 0"), "bad_request"],
    ["openai, long prompt", openai, 400, openaiBody("context_length_exceeded", "invalid_request_error", "Your input exceeds the context window of this model."), "too_long"],
    ["openai, no quota", openai, 429, openaiBody("insufficient_quota", "insufficient_quota", "You exceeded your current quota"), "no_credit"],
    ["openai, credits gone", openai, 429, openaiBody("credit_balance_exhausted", "insufficient_quota", "The balance is depleted"), "no_credit"],
    ["openai, project spend limit", openai, 429, openaiBody("project_spend_limit_exceeded", "insufficient_quota", "Limit reached"), "no_credit"],
    ["openai, ordinary rate limit", openai, 429, openaiBody("rate_limit_exceeded", "rate_limit_error", "Rate limit reached for requests"), "rate_limit"],
    ["openai, request over the whole minute's limit", openai, 429, openaiBody("rate_limit_exceeded", "tokens", "Request too large for gpt-6.2-sol in organization org-x on tokens per min (TPM): Limit 30000, Requested 50000. The input or output tokens must be reduced in order to run successfully."), "too_long"],
    ["openai, tokens of this minute used up", openai, 429, openaiBody("rate_limit_exceeded", "tokens", "Rate limit reached for gpt-6.2-sol in organization org-x on tokens per min (TPM): Limit 30000, Used 20000, Requested 15000. Please try again in 10s."), "rate_limit"],
    ["google, long prompt", google, 400, { error: { code: 400, message: "The input token count (35868) exceeds the maximum number of tokens allowed (32768).", status: "INVALID_ARGUMENT" } }, "too_long"],
    ["google, no credit", google, 402, { error: { code: 402, message: "Your prepayment credits are depleted.", status: "RESOURCE_EXHAUSTED" } }, "no_credit"],
    ["google, monthly spending cap", google, 429, { error: { code: 429, message: "Your project has exceeded its monthly spending cap.", status: "RESOURCE_EXHAUSTED" } }, "no_credit"],
    ["google, ordinary rate limit", google, 429, { error: { code: 429, message: "Resource has been exhausted (e.g. check quota).", status: "RESOURCE_EXHAUSTED" } }, "rate_limit"],
    ["openrouter, long prompt", openrouter, 400, { error: { code: 400, message: "Too many tokens", metadata: { error_type: "context_length_exceeded" } } }, "too_long"],
    ["openrouter, no credit", openrouter, 402, { error: { code: 402, message: "Insufficient credits", metadata: { error_type: "payment_required" } } }, "no_credit"],
    ["openrouter, key budget spent", openrouter, 403, { error: { code: 403, message: "Key limit exceeded", metadata: { error_type: "permission_denied", limit_source: "openrouter_key_limit" } } }, "no_credit"],
    ["openrouter, budget held by calls in flight", openrouter, 402, { error: { code: 402, message: "Try again", metadata: { error_type: "payment_required", limit_source: "openrouter_in_flight_budget" } } }, "unavailable"],
    ["deepseek, no balance", deepseek, 402, openaiBody("invalid_request_error", "unknown_error", "Insufficient Balance"), "no_credit"],
    ["deepseek, long prompt", deepseek, 400, openaiBody("invalid_request_error", "invalid_request_error", "This model's maximum context length is 131072 tokens. However, you requested 140000 tokens."), "too_long"],
    ["Engine's own server, long prompt", llamaServer, 400, { error: { code: 400, message: "request (9000 tokens) exceeds the available context size (8192 tokens), try increasing it", type: "exceed_context_size_error" } }, "too_long"],
    ["xai, long prompt", xai, 400, { code: "invalid-argument", error: "This model's maximum prompt length is 131072 but the request contains 136973 tokens." }, "too_long"],
    ["xai, too many bytes", xai, 413, { code: "x", error: "Payload too large" }, "too_long"],
    ["xai, credits gone", xai, 429, { code: "resource-exhausted", error: "Your team has either used all available credits or reached its monthly spending limit." }, "no_credit"],
    ["xai, never had credits", xai, 403, { code: "permission-denied", error: "Your newly created team doesn't have any credits or licenses yet." }, "no_credit"],
    ["xai, ordinary rate limit", xai, 429, { code: "slow_down", error: "Too many requests" }, "rate_limit"],
    ["xai, wrong key, answered as a bad request", xai, 400, { code: "invalid-argument", error: "Incorrect API key provided. You can obtain an API key from https://console.x.ai." }, "auth"],
    ["xai, key without a permission", xai, 403, { code: "permission-denied", error: "The key may not use this model" }, "auth"],
    ["xai, content it will not answer", xai, 403, { code: "permission-denied", error: "Content violates usage guidelines. Failed check: SAFETY_CHECK_TYPE_BIO" }, "bad_request"],
    ["xai, other bad request", xai, 400, { code: "invalid-argument", error: "temperature is out of range" }, "bad_request"],
    ["xai, unknown model", xai, 404, { code: "not-found", error: "The model does not exist" }, "bad_request"],
    ["xai, its own fault", xai, 500, { code: "internal", error: "Oops" }, "unavailable"],
    ["chatgpt plan, long prompt", chatgpt, 400, openaiBody("context_length_exceeded", "invalid_request_error", "Your input exceeds the context window of this model."), "too_long"],
  ] as const)("%s", async (_name, create, status, body, kind) => {
    expect(await kindOf(create, () => Response.json(body, { status }))).toBe(kind);
  });

  test.each([
    ["not JSON", "<html>Bad gateway</html>"],
    ["an array", "[]"],
    ["fields of other types", JSON.stringify({ error: { code: null, message: 7, type: [], details: "x", metadata: 1 } })],
  ])("a body that is %s falls back to the status", async (_name, body) => {
    expect(await kindOf(anthropic, () => new Response(body, { status: 400 }))).toBe("bad_request");
    expect(await kindOf(openrouter, () => new Response(body, { status: 429 }))).toBe("rate_limit");
    expect(await kindOf(xai, () => new Response(body, { status: 401 }))).toBe("auth");
  });
});

test("a refusal is logged as a word of ours: nothing the service wrote gets into the log", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  await kindOf(xai, () => Response.json({ code: "private-code", error: "Incorrect API key provided: private-part" }, { status: 400 }));
  const lines = log.mock.calls.map((c) => c.join(" "));
  expect(lines).toContain("[model-http] xai HTTP 400 kind=auth said=incorrect_key");
  expect(lines.join("\n")).not.toContain("private");
});

describe("the same refusal inside a stream that began with 200", () => {
  const sse = (body: string) => () => new Response(body, { headers: { "content-type": "text/event-stream" } });
  const failed = (code: string) =>
    `event: response.failed\ndata: ${JSON.stringify({ type: "response.failed", sequence_number: 1, response: { id: "r", object: "response", status: "failed", error: { code, message: "no" }, incomplete_details: null } })}\n\n`;

  test.each([
    ["openai, long prompt", openai, failed("context_length_exceeded"), "too_long"],
    ["openai, no quota", openai, failed("insufficient_quota"), "no_credit"],
    ["xai, long prompt", xai, failed("context_length_exceeded"), "too_long"],
    ["xai, no quota", xai, failed("insufficient_quota"), "no_credit"],
    ["xai, too many requests", xai, failed("rate_limit_exceeded"), "rate_limit"],
    ["openrouter, no credit", openrouter, `data: ${JSON.stringify({ error: { code: 402, message: "Insufficient credits" } })}\n\n`, "no_credit"],
    ["anthropic, no credit", anthropic, `event: error\ndata: ${JSON.stringify(anthropicBody("billing_error", "billing"))}\n\n`, "no_credit"],
  ] as const)("%s", async (_name, create, body, kind) => {
    expect(await kindOf(create, sse(body))).toBe(kind);
  });
});

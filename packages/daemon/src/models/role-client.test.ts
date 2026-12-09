/**
 * role-client: a role's config picks the vendor adapter (Phase 2 S2d adds Google).
 * The REAL adapter stack runs; only the network is faked.
 */
import { test, expect, beforeEach } from "bun:test";
import { createRoleBaseClient, roleCredential } from "./role-client.js";
import { complete } from "./complete.js";
import { fakeGoogleFetch } from "./testing/fake-google-fetch.js";
import { _resetMemo } from "../secrets/cloud-secrets.js";

beforeEach(() => _resetMemo());

const GOOGLE_ENV = { AGENTIC_MODEL_BRAIN: "google:gemini-3.8-flash" };

test("AGENTIC_MODEL_BRAIN=google:<model> builds the Gemini adapter and calls that model", async () => {
  const fake = fakeGoogleFetch([{ text: "hi from gemini" }]);
  const c = createRoleBaseClient("brain", { env: GOOGLE_ENV, apiKey: "AIza-test-key", fetch: fake.fetch, maxRetries: 0 });
  expect(c.ref).toEqual({ provider: "google", model: "gemini-3.8-flash" });
  const res = await complete(c, { system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 64 });
  expect(res).toMatchObject({ ok: true, text: "hi from gemini" });
  expect(fake.requests[0]!.url).toContain("/models/gemini-3.8-flash:streamGenerateContent");
});

test("a Google role's credential is the GOOGLE_API_KEY Keychain item", () => {
  const seen: string[] = [];
  const cred = roleCredential("brain", GOOGLE_ENV, {
    keychainGet: (_s, account) => {
      seen.push(account);
      return account === "GOOGLE_API_KEY" ? { ok: true, value: "AIza-test-key" } : { ok: false, reason: "missing" };
    },
  });
  expect(cred).toEqual({ ok: true, apiKey: "AIza-test-key" });
  expect(seen).toEqual(["GOOGLE_API_KEY"]);
});

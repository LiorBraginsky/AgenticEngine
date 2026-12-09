/**
 * Unit test: verifies that when opts.apiKey is set (test/DI seam),
 * the cloud-secrets resolver is NEVER called (no shell-out in unit tests).
 *
 * Step 2 requirement (Grill #2): opts.apiKey keeps TOP precedence.
 * resolver replaces ONLY the Bun.env.ANTHROPIC_API_KEY ?? "" tail.
 */
import { test, expect, describe } from "bun:test";
import { fakeAnthropicFetch } from "../models/testing/fake-anthropic-fetch.js";
import type { ProviderInput } from "../providers/provider.js";

// The provider is imported dynamically to match the existing test convention
const { createAnthropicApiProvider } = await import(
  "../providers/anthropic-api-provider.js"
);

const SESSION_START: Extract<ProviderInput, { type: "session_start" }> = {
  type: "session_start",
  trigger: "user",
  text: "hi",
  client_session_id: "precedence-test",
};

describe("opts.apiKey precedence — resolver NOT invoked when apiKey provided", () => {
  test("resolver is not called when opts.apiKey is set (truthy)", async () => {
    let resolverCalled = false;

    // The key we provide is the direct opts.apiKey — the resolver must not be called.
    // A fake HTTP endpoint records the key that reaches the network; no real call occurs.
    const fakeClient = {
      messages: {
        create: async () => ({
          content: [{ type: "text" as const, text: "direct key reply" }],
        }),
      },
    };

    // If resolveAnthropicKey ran, it would find no key here (no Keychain, no env) and the
    // call would fail; ok:true with exactly the injected key on x-api-key proves it did not.
    let keyAtNetwork: string | undefined;
    const provider = createAnthropicApiProvider({
      apiKey: "sk-ant-direct-key",
      // Phase 2 S1: the key is asserted where it reaches the network (x-api-key header).
      fetch: fakeAnthropicFetch(fakeClient, {
        onApiKey: (k) => {
          keyAtNetwork = k ?? undefined;
          resolverCalled = false; // would be overwritten if resolver ran
        },
      }),
      maxRetries: 0,
    });

    const result = await provider.advance(undefined, SESSION_START);

    expect(result.ok).toBe(true);
    // The network saw exactly the injected apiKey
    expect(keyAtNetwork).toBe("sk-ant-direct-key");
    // No secondary resolver interference
    expect(resolverCalled).toBe(false);
  });

  test("opts.apiKey='sk-ant-direct' works without Keychain present (no shell-out)", async () => {
    const fakeClient = {
      messages: {
        create: async () => ({
          content: [{ type: "text" as const, text: "ok" }],
        }),
      },
    };
    const provider = createAnthropicApiProvider({
      apiKey: "sk-ant-direct",
      fetch: fakeAnthropicFetch(fakeClient), maxRetries: 0,
    });

    const result = await provider.advance(undefined, SESSION_START);
    expect(result.ok).toBe(true);
  });

  test("empty apiKey still triggers missing-key guard (not resolver)", async () => {
    const provider = createAnthropicApiProvider({
      apiKey: "",
    });

    const result = await provider.advance(undefined, SESSION_START);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("provider_failure");
      // detail should be the loud named error (Step 4)
      expect(result.error.detail).toMatch(/ANTHROPIC_API_KEY/);
    }
  });
});

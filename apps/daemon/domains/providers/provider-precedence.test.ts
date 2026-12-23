import { test, expect, describe } from "bun:test";
import { fakeAnthropicFetch } from "../../../../test-setup/model-fakes/fake-anthropic-fetch.js";
import type { ProviderInput } from "./provider.js";

const { createBrainProvider } = await import(
  "./brain-provider.js"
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

    const fakeClient = {
      messages: {
        create: async () => ({
          content: [{ type: "text" as const, text: "direct key reply" }],
        }),
      },
    };

    let keyAtNetwork: string | undefined;
    const provider = createBrainProvider({
      apiKey: "sk-ant-direct-key",
      fetch: fakeAnthropicFetch(fakeClient, {
        onApiKey: (k) => {
          keyAtNetwork = k ?? undefined;
        },
      }),
      resolverOpts: {
        account: "provider-precedence-test",
        keychainGet: () => {
          resolverCalled = true;
          return { ok: false, reason: "missing" };
        },
      },
      maxRetries: 0,
    });

    const result = await provider.advance(undefined, SESSION_START);

    expect(result.ok).toBe(true);
    expect(keyAtNetwork).toBe("sk-ant-direct-key");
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
    const provider = createBrainProvider({
      apiKey: "sk-ant-direct",
      fetch: fakeAnthropicFetch(fakeClient), maxRetries: 0,
    });

    const result = await provider.advance(undefined, SESSION_START);
    expect(result.ok).toBe(true);
  });

  test("empty apiKey still triggers missing-key guard (not resolver)", async () => {
    const provider = createBrainProvider({
      apiKey: "",
    });

    const result = await provider.advance(undefined, SESSION_START);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("provider_failure");
      expect(result.error.detail).toMatch(/ANTHROPIC_API_KEY/);
    }
  });
});

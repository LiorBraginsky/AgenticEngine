/**
 * memory-provider-selector.test.ts
 *
 * Tests for selector registration of "smart" (R6). Default IS now "smart" (v2-05 cutover);
 * keyless path falls back to "dumb-tail" with a loud log. fixed-marker is RETIRED (v2-03) — no entry in REGISTRY.
 *
 * Test seam (Strike-4 — no shell-out in unit tests): buildMemoryProvider accepts an
 * optional `resolveKey` function. Tests inject a fake resolver returning controlled
 * ResolveResult values. Production callers pass nothing (real resolveAnthropicKey).
 */
import { test, expect, spyOn, beforeEach, afterEach } from "bun:test";
import type { RoleCredential } from "../models/role-client.js";

const fakeOk: RoleCredential = { ok: true, apiKey: "sk-ant-test-abc" };

const fakeMissing: RoleCredential = {
  ok: false,
  fixHint: "Add your ANTHROPIC_API_KEY to macOS Keychain under 'agentic-engine'.",
};

// Save + restore MEMORY_PROVIDER around each test
let savedEnv: string | undefined;
beforeEach(() => {
  savedEnv = process.env["MEMORY_PROVIDER"];
});
afterEach(() => {
  if (savedEnv === undefined) {
    delete process.env["MEMORY_PROVIDER"];
  } else {
    process.env["MEMORY_PROVIDER"] = savedEnv;
  }
});

test("MEMORY_PROVIDER=smart + resolvable key => provider.id === 'smart'", async () => {
  process.env["MEMORY_PROVIDER"] = "smart";
  // Dynamic import so the module can re-read the env each test
  const { buildMemoryProvider } = await import("./memory-provider-selector.js");
  const provider = buildMemoryProvider({ resolveKey: () => fakeOk });
  expect(provider.id).toBe("smart");
});

test("MEMORY_PROVIDER=smart + NO key => console.error fired AND provider.id === 'dumb-tail'", async () => {
  process.env["MEMORY_PROVIDER"] = "smart";
  const { buildMemoryProvider } = await import("./memory-provider-selector.js");
  const errSpy = spyOn(console, "error").mockImplementation(() => {});
  const provider = buildMemoryProvider({ resolveKey: () => fakeMissing });
  expect(errSpy).toHaveBeenCalled();
  // The error message must include the fixHint so the operator knows how to fix it
  const calls = errSpy.mock.calls;
  const allText = calls.map((c) => c.join(" ")).join(" ");
  expect(allText).toContain(fakeMissing.fixHint);
  errSpy.mockRestore();
  expect(provider.id).toBe("dumb-tail");
});

test("MEMORY_PROVIDER unset + resolvable key => provider.id === 'smart' (v2-05 default flip)", async () => {
  delete process.env["MEMORY_PROVIDER"];
  const { buildMemoryProvider } = await import("./memory-provider-selector.js");
  const provider = buildMemoryProvider({ resolveKey: () => fakeOk });
  expect(provider.id).toBe("smart");
});

test("MEMORY_PROVIDER unset + NO key => loud console.error AND falls back to dumb-tail", async () => {
  delete process.env["MEMORY_PROVIDER"];
  const { buildMemoryProvider } = await import("./memory-provider-selector.js");
  const errSpy = spyOn(console, "error").mockImplementation(() => {});
  const provider = buildMemoryProvider({ resolveKey: () => fakeMissing });
  expect(errSpy).toHaveBeenCalled();
  const allText = errSpy.mock.calls.map((c) => c.join(" ")).join(" ");
  expect(allText).toContain(fakeMissing.fixHint);
  errSpy.mockRestore();
  expect(provider.id).toBe("dumb-tail");
});

test("unknown MEMORY_PROVIDER id => console.error + falls back to dumb-tail (gotcha-#9 never-throw)", async () => {
  process.env["MEMORY_PROVIDER"] = "nonexistent-provider-xyz";
  const { buildMemoryProvider } = await import("./memory-provider-selector.js");
  const errSpy = spyOn(console, "error").mockImplementation(() => {});
  const provider = buildMemoryProvider();
  expect(errSpy).toHaveBeenCalled();
  errSpy.mockRestore();
  expect(provider.id).toBe("dumb-tail");
});

test("the default key resolver asks the Keychain for the memory role vendor's account", async () => {
  const { resolveMemoryRoleKey } = await import("./memory-provider-selector.js");
  const { _resetMemo } = await import("../secrets/cloud-secrets.js");
  _resetMemo();
  const reads: string[] = [];
  const r = resolveMemoryRoleKey({ AGENTIC_MODEL_MEMORY: "anthropic:claude-haiku-5-5" }, {
    service: "agentic-engine-selector-test",
    keychainGet: (_service, account) => {
      reads.push(account);
      return { ok: true, value: "sk-ant-test-selector" };
    },
  });
  expect(r).toEqual({ ok: true, apiKey: "sk-ant-test-selector" });
  expect(reads).toEqual(["ANTHROPIC_API_KEY"]);
  _resetMemo();
});

test("a loopback memory role needs no key: no Keychain read, and an openai-compat distiller is built (S2b)", async () => {
  const { resolveMemoryRoleKey, buildMemoryProvider } = await import("./memory-provider-selector.js");
  const reads: string[] = [];
  const env = {
    AGENTIC_MODEL_MEMORY: "openai-compat:qwen3:8b@ollama",
    AGENTIC_PROVIDER_OLLAMA_BASE_URL: "http://127.0.0.1:11434/v1",
  };
  expect(
    resolveMemoryRoleKey(env, {
      keychainGet: (_s, account) => {
        reads.push(account);
        return { ok: false, reason: "missing" };
      },
    }),
  ).toEqual({ ok: true });
  expect(reads).toEqual([]);
  process.env["MEMORY_PROVIDER"] = "smart";
  const built = buildMemoryProvider({ env });
  const { SmartDistillerProvider } = await import("./providers/smart-distiller-provider.js");
  expect(built).toBeInstanceOf(SmartDistillerProvider);
  expect((built as InstanceType<typeof SmartDistillerProvider>).modelRef).toEqual({
    provider: "openai-compat",
    model: "qwen3:8b",
    endpoint: "ollama",
    local: true,
  });
});

// Lior 2026-12-09: a broken memory-role config falls to dumb-tail; it never uses the Anthropic key.
test("a broken memory-role config builds dumb-tail and reads no Keychain item", async () => {
  const { resolveMemoryRoleKey, buildMemoryProvider } = await import("./memory-provider-selector.js");
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const reads: string[] = [];
    const env = { AGENTIC_MODEL_MEMORY: "openai-compat:qwen3:8b@ollama", AGENTIC_PROVIDER_OLLAMA_BASE_URL: "http://localhost:11434/v1" };
    const cred = resolveMemoryRoleKey(env, {
      keychainGet: (_s, account) => {
        reads.push(account);
        return { ok: true, value: "sk-ant-test-x" };
      },
    });
    expect(cred.ok).toBe(false);
    expect(reads).toEqual([]);
    process.env["MEMORY_PROVIDER"] = "smart";
    expect(buildMemoryProvider({ env }).id).toBe("dumb-tail");
  } finally {
    err.mockRestore();
  }
});

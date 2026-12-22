import { test, expect, spyOn, beforeEach, afterEach } from "bun:test";
import type { RoleCredential } from "../models/index.js";

const fakeOk: RoleCredential = { ok: true, apiKey: "sk-ant-test-abc" };

const fakeMissing: RoleCredential = {
  ok: false,
  fixHint: "Add your ANTHROPIC_API_KEY to macOS Keychain under 'agentic-engine'.",
};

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
  const { buildMemoryProvider } = await import("./memory-provider-selector.js");
  const provider = buildMemoryProvider({ resolveKey: () => fakeOk });
  expect(provider.id).toBe("smart");
});

const LOCAL_BRAIN = {
  AGENTIC_MODEL_BRAIN: "openai-compat:qwen3:8b@ollama",
  AGENTIC_PROVIDER_OLLAMA_BASE_URL: "http://127.0.0.1:11434/v1",
};
const LOCAL_BRAIN_REF = { provider: "openai-compat", model: "qwen3:8b", endpoint: "ollama", local: true };

test("MEMORY_PROVIDER=smart + memory role set but its key missing => fix hint logged, smart distiller on the brain's connection", async () => {
  process.env["MEMORY_PROVIDER"] = "smart";
  const { buildMemoryProvider } = await import("./memory-provider-selector.js");
  const { SmartDistillerProvider } = await import("./providers/smart-distiller-provider.js");
  const errSpy = spyOn(console, "error").mockImplementation(() => {});
  const env = { ...LOCAL_BRAIN, AGENTIC_MODEL_MEMORY: "anthropic:claude-haiku-5-5" };
  const provider = buildMemoryProvider({ env, resolveKey: () => fakeMissing });
  const allText = errSpy.mock.calls.map((c) => c.join(" ")).join(" ");
  expect(allText).toContain(fakeMissing.fixHint);
  errSpy.mockRestore();
  expect(provider).toBeInstanceOf(SmartDistillerProvider);
  expect((provider as InstanceType<typeof SmartDistillerProvider>).modelRef).toEqual(LOCAL_BRAIN_REF);
});

test("MEMORY_PROVIDER unset + resolvable key => provider.id === 'smart' (v2-05 default flip)", async () => {
  delete process.env["MEMORY_PROVIDER"];
  const { buildMemoryProvider } = await import("./memory-provider-selector.js");
  const provider = buildMemoryProvider({ resolveKey: () => fakeOk });
  expect(provider.id).toBe("smart");
});

test("MEMORY_PROVIDER unset + memory role unset + keyless brain => smart distiller on the brain's connection, never dumb-tail", async () => {
  delete process.env["MEMORY_PROVIDER"];
  const { buildMemoryProvider } = await import("./memory-provider-selector.js");
  const { SmartDistillerProvider } = await import("./providers/smart-distiller-provider.js");
  let asked = false;
  const provider = buildMemoryProvider({ env: LOCAL_BRAIN, resolveKey: () => {
    asked = true;
    return fakeMissing;
  } });
  expect(asked).toBe(false);
  expect(provider).toBeInstanceOf(SmartDistillerProvider);
  expect((provider as InstanceType<typeof SmartDistillerProvider>).modelRef).toEqual(LOCAL_BRAIN_REF);
});

test("unknown MEMORY_PROVIDER id => console.error + the smart distiller, never dumb-tail (gotcha-#9 never-throw)", async () => {
  process.env["MEMORY_PROVIDER"] = "nonexistent-provider-xyz";
  const { buildMemoryProvider } = await import("./memory-provider-selector.js");
  const errSpy = spyOn(console, "error").mockImplementation(() => {});
  const provider = buildMemoryProvider({ env: LOCAL_BRAIN });
  expect(errSpy).toHaveBeenCalled();
  errSpy.mockRestore();
  expect(provider.id).toBe("smart");
});

test("MEMORY_PROVIDER=dumb-tail is honoured: the verbatim provider is chosen only by name", async () => {
  process.env["MEMORY_PROVIDER"] = "dumb-tail";
  const { buildMemoryProvider } = await import("./memory-provider-selector.js");
  expect(buildMemoryProvider({ env: LOCAL_BRAIN }).id).toBe("dumb-tail");
});

test("the default key resolver asks the Keychain for the memory role vendor's account", async () => {
  const { resolveMemoryRoleKey } = await import("./memory-provider-selector.js");
  const { _resetMemo } = await import("../secrets/index.js");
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

test("a broken memory-role config stays on that role (off until fixed) and reads no Keychain item", async () => {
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
    const built = buildMemoryProvider({ env });
    const { SmartDistillerProvider } = await import("./providers/smart-distiller-provider.js");
    expect(built).toBeInstanceOf(SmartDistillerProvider);
    expect((built as InstanceType<typeof SmartDistillerProvider>).modelRef).toEqual({ provider: "unconfigured", model: "unconfigured" });
  } finally {
    err.mockRestore();
  }
});

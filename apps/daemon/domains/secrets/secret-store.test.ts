/**
 * Phase 2 S2a: one Keychain account per provider key, a SecretStore with get/set/has,
 * and the provider-name → secret-name mapping used by the CLI. Fakes only; no Keychain.
 */
import { test, expect, describe, beforeEach, afterEach, spyOn } from "bun:test";
import { resolveSecret, resolveAnthropicKey, _resetMemo, KEYCHAIN_SERVICE, type ApiKeyName, type KeychainGetFn } from "./cloud-secrets.js";
import { createSecretStore, keychainSetMacOS, secretNameForProvider, type KeychainSetFn } from "./secret-store.js";

const ENV_NAMES = ["AGENTIC_ENV", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "COMPAT_DEEPSEEK_API_KEY"];

beforeEach(() => {
  _resetMemo();
  for (const n of ENV_NAMES) delete process.env[n];
});
afterEach(() => {
  for (const n of ENV_NAMES) delete process.env[n];
});

/** A fake Keychain: a Map keyed by account; records every (service, account) read. */
function fakeKeychain(items: Record<string, string>) {
  const reads: Array<[string, string]> = [];
  const store = new Map(Object.entries(items));
  const get: KeychainGetFn = (service, account) => {
    reads.push([service, account]);
    const v = store.get(account);
    return v === undefined ? { ok: false, reason: "missing" } : { ok: true, value: v };
  };
  const set: KeychainSetFn = async (_service, account, value) => {
    store.set(account, value);
    return { ok: true };
  };
  return { get, set, reads, store };
}

describe("resolveSecret: one account per secret name", () => {
  test("reads the account named after the secret, under the shared service", () => {
    const kc = fakeKeychain({ OPENAI_API_KEY: "sk-openai-test-1" });
    const r = resolveSecret("OPENAI_API_KEY", { keychainGet: kc.get });
    expect(r).toEqual({ ok: true, key: "sk-openai-test-1", source: "keychain" });
    expect(kc.reads).toEqual([[KEYCHAIN_SERVICE, "OPENAI_API_KEY"]]);
  });

  test("memo is per name: a resolved OpenAI key never answers for Anthropic", () => {
    const kc = fakeKeychain({ OPENAI_API_KEY: "sk-openai-test-1" });
    expect(resolveSecret("OPENAI_API_KEY", { keychainGet: kc.get }).ok).toBe(true);
    const a = resolveSecret("ANTHROPIC_API_KEY", { keychainGet: kc.get });
    expect(a.ok).toBe(false);
    // and the OpenAI hit is memoized (no second read for it)
    resolveSecret("OPENAI_API_KEY", { keychainGet: kc.get });
    expect(kc.reads.filter(([, acct]) => acct === "OPENAI_API_KEY")).toHaveLength(1);
  });

  test("resolveAnthropicKey is the ANTHROPIC_API_KEY account (existing items keep working)", () => {
    const kc = fakeKeychain({ ANTHROPIC_API_KEY: "sk-ant-test-old-item" });
    expect(resolveAnthropicKey({ keychainGet: kc.get })).toEqual({ ok: true, key: "sk-ant-test-old-item", source: "keychain" });
    expect(kc.reads).toEqual([[KEYCHAIN_SERVICE, "ANTHROPIC_API_KEY"]]);
  });

  test("dev fallback reads the env var of the same name, and only in dev", () => {
    const kc = fakeKeychain({});
    process.env["COMPAT_DEEPSEEK_API_KEY"] = "sk-deepseek-test";
    expect(resolveSecret("COMPAT_DEEPSEEK_API_KEY", { keychainGet: kc.get }).ok).toBe(false);
    process.env["AGENTIC_ENV"] = "dev";
    expect(resolveSecret("COMPAT_DEEPSEEK_API_KEY", { keychainGet: kc.get })).toEqual({
      ok: true,
      key: "sk-deepseek-test",
      source: "dotenv",
    });
  });

  test("a failure names the account and the per-provider fix command, never a value", () => {
    const kc = fakeKeychain({ ANTHROPIC_API_KEY: "sk-ant-test-other" });
    const r = resolveSecret("OPENAI_API_KEY", { keychainGet: kc.get });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.fixHint).toContain("OPENAI_API_KEY");
      expect(r.fixHint).toContain("keychain-set openai");
      expect(r.fixHint).not.toContain("sk-ant-test-other");
    }
  });

  test("no secret value ever reaches the console", () => {
    const logs: string[] = [];
    const spies = (["log", "error", "warn", "info", "debug"] as const).map((m) =>
      spyOn(console, m).mockImplementation((...args: unknown[]) => {
        logs.push(args.map(String).join(" "));
      }),
    );
    try {
      const kc = fakeKeychain({ OPENAI_API_KEY: "sk-openai-test-secret" });
      resolveSecret("OPENAI_API_KEY", { keychainGet: kc.get });
      resolveSecret("GOOGLE_API_KEY", { keychainGet: kc.get });
      expect(logs.join("\n")).not.toContain("sk-openai-test-secret");
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

describe("resolveSecret: the dev fallback log", () => {
  test("a key taken from the dev env never reaches the console", () => {
    const value = ["sk", "openai", "dev", "fallback", "probe"].join("-");
    const logs: string[] = [];
    const spies = (["log", "error", "warn", "info", "debug"] as const).map((m) =>
      spyOn(console, m).mockImplementation((...args: unknown[]) => {
        logs.push(args.map(String).join(" "));
      }),
    );
    try {
      process.env["AGENTIC_ENV"] = "dev";
      process.env["OPENAI_API_KEY"] = value;
      expect(resolveSecret("OPENAI_API_KEY", { keychainGet: fakeKeychain({}).get })).toEqual({ ok: true, key: value, source: "dotenv" });
      expect(logs.join("\n")).toContain("OPENAI_API_KEY");
      expect(logs.join("\n")).not.toContain(value);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

describe("SecretStore", () => {
  test("set writes the named account and clears that name's memo", async () => {
    const kc = fakeKeychain({ OPENAI_API_KEY: "sk-openai-test-old" });
    const store = createSecretStore({ keychainGet: kc.get, keychainSet: kc.set });
    expect(store.get("OPENAI_API_KEY")).toMatchObject({ ok: true, key: "sk-openai-test-old" });
    expect(await store.set("OPENAI_API_KEY", "sk-openai-test-new")).toEqual({ ok: true });
    expect(kc.store.get("OPENAI_API_KEY")).toBe("sk-openai-test-new");
    expect(store.get("OPENAI_API_KEY")).toMatchObject({ ok: true, key: "sk-openai-test-new" });
  });

  test("set refuses an empty value and writes nothing", async () => {
    const kc = fakeKeychain({});
    const store = createSecretStore({ keychainGet: kc.get, keychainSet: kc.set });
    const r = await store.set("OPENAI_API_KEY", "   ");
    expect(r.ok).toBe(false);
    expect(kc.store.has("OPENAI_API_KEY")).toBe(false);
  });

  test("the memo is per Keychain service: a test namespace never serves or poisons production", () => {
    const prod = fakeKeychain({ OPENAI_API_KEY: "sk-openai-test-prod" });
    const other = fakeKeychain({ OPENAI_API_KEY: "sk-openai-test-other" });
    expect(resolveSecret("OPENAI_API_KEY", { keychainGet: prod.get })).toMatchObject({ key: "sk-openai-test-prod" });
    const testStore = createSecretStore({ service: "agentic-engine-test", keychainGet: other.get });
    expect(testStore.get("OPENAI_API_KEY")).toMatchObject({ key: "sk-openai-test-other" });
    expect(other.reads).toEqual([["agentic-engine-test", "OPENAI_API_KEY"]]);
    // Production still answers from its own memo, without a second read.
    expect(resolveSecret("OPENAI_API_KEY", { keychainGet: prod.get })).toMatchObject({ key: "sk-openai-test-prod" });
    expect(prod.reads).toHaveLength(1);
  });

  test("set on another service leaves the default service's memo alone", async () => {
    const prod = fakeKeychain({ OPENAI_API_KEY: "sk-openai-test-prod" });
    resolveSecret("OPENAI_API_KEY", { keychainGet: prod.get });
    const other = fakeKeychain({});
    await createSecretStore({ service: "agentic-engine-test", keychainGet: other.get, keychainSet: other.set }).set(
      "OPENAI_API_KEY",
      "sk-openai-test-new",
    );
    resolveSecret("OPENAI_API_KEY", { keychainGet: prod.get });
    expect(prod.reads).toHaveLength(1);
  });

  test("set fails when the read-back does not show the written value", async () => {
    const kc = fakeKeychain({});
    const silentNoop: KeychainSetFn = async () => ({ ok: true }); // like `security -i` exiting 0 after a failed command
    const store = createSecretStore({ keychainGet: kc.get, keychainSet: silentNoop });
    expect(await store.set("OPENAI_API_KEY", "sk-openai-test-x")).toEqual({ ok: false, detail: "write not confirmed by read-back" });
  });

  test.each(["sk test", 'sk-"x', "sk-x\\y", "sk-x\nadd-generic-password", "ключ"])(
    "set refuses a value an API key never has (%p) and writes nothing",
    async (bad) => {
      const kc = fakeKeychain({});
      const store = createSecretStore({ keychainGet: kc.get, keychainSet: kc.set });
      expect((await store.set("OPENAI_API_KEY", bad)).ok).toBe(false);
      expect(kc.store.has("OPENAI_API_KEY")).toBe(false);
    },
  );

  test("keychainSetMacOS refuses an unsafe value before spawning anything", async () => {
    expect(await keychainSetMacOS("agentic-engine-test", "OPENAI_API_KEY", "a b")).toEqual({
      ok: false,
      detail: "value has characters an API key never has",
    });
  });

  test("has reflects whether the secret resolves", () => {
    const kc = fakeKeychain({ GOOGLE_API_KEY: "g-test" });
    const store = createSecretStore({ keychainGet: kc.get, keychainSet: kc.set });
    expect(store.has("GOOGLE_API_KEY")).toBe(true);
    expect(store.has("OPENAI_API_KEY")).toBe(false);
  });
});

describe("secretNameForProvider (keychain-set argument)", () => {
  test.each<[string | undefined, string]>([
    [undefined, "ANTHROPIC_API_KEY"],
    ["anthropic", "ANTHROPIC_API_KEY"],
    ["openai", "OPENAI_API_KEY"],
    ["google", "GOOGLE_API_KEY"],
    ["compat:deepseek", "COMPAT_DEEPSEEK_API_KEY"],
    ["compat:my-lab", "COMPAT_MY_LAB_API_KEY"],
  ])("%s → %s", (arg, name) => {
    expect(secretNameForProvider(arg)).toEqual({ ok: true, name: name as ApiKeyName });
  });

  test.each(["", "Anthropic", "compat:", "compat:Bad Name", "compat:../x", "chatgpt", "openai;rm"])(
    "rejects %p",
    (arg) => {
      expect(secretNameForProvider(arg).ok).toBe(false);
    },
  );
});

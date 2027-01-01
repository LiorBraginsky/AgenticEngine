import { test, expect } from "bun:test";
import { applySettingsUnderEnv, envBeforeSettings, relayerSettings, settingsToEnv } from "./env-layer.js";
import { parseSettings, defaultSettings } from "./schema.js";
import { roleTarget } from "../models/index.js";

function settings(input: unknown) {
  const r = parseSettings(input);
  if (!r.ok) throw new Error(r.issues.join("; "));
  return r.value;
}

test("defaults set the endpoint names and the real agent, never a model", () => {
  const env = settingsToEnv(defaultSettings());
  expect(env).toEqual({
    LLM_PROVIDER: "llm",
    AGENTIC_PROVIDER_OLLAMA_BASE_URL: "http://127.0.0.1:11434/v1",
    AGENTIC_PROVIDER_OLLAMA_PROFILE: "ollama",
  });
});

test("agent default is the real model; the mock only when chosen by name; env still wins", () => {
  expect(settingsToEnv(settings({ agent: "default" }))["LLM_PROVIDER"]).toBe("llm");
  expect(settingsToEnv(settings({ agent: "llm" }))["LLM_PROVIDER"]).toBe("llm");
  expect(settingsToEnv(settings({ agent: "mock" }))["LLM_PROVIDER"]).toBe("mock");
  const dev: Record<string, string | undefined> = { LLM_PROVIDER: "mock" };
  expect(applySettingsUnderEnv(settings({}), dev).overriddenByEnv).toContain("LLM_PROVIDER");
  expect(dev["LLM_PROVIDER"]).toBe("mock");
});

test("settings fill unset env; env that is already set wins and is reported", () => {
  const s = settings({ agent: "llm", models: { brain: "openai-compat:qwen3:8b@ollama", memory: "anthropic:claude-haiku-5-5" } });
  const env: Record<string, string | undefined> = { AGENTIC_MODEL_MEMORY: "google:gemini-3.8-flash", LLM_PROVIDER: "" };
  const r = applySettingsUnderEnv(s, env);
  expect(env["AGENTIC_MODEL_BRAIN"]).toBe("openai-compat:qwen3:8b@ollama");
  expect(env["LLM_PROVIDER"]).toBe("llm");
  expect(env["AGENTIC_MODEL_MEMORY"]).toBe("google:gemini-3.8-flash");
  expect(r.overriddenByEnv).toEqual(["AGENTIC_MODEL_MEMORY"]);
  expect(r.applied).toContain("AGENTIC_MODEL_BRAIN");
});

test("the real model layer resolves a role configured only through settings", () => {
  const s = settings({ models: { brain: "openai-compat:qwen3:8b@ollama" } });
  const env: Record<string, string | undefined> = {};
  applySettingsUnderEnv(s, env);
  const t = roleTarget("brain", env);
  expect(t.configError).toBeUndefined();
  expect(t.ref).toMatchObject({ provider: "openai-compat", model: "qwen3:8b", endpoint: "ollama", local: true });
  expect(t.endpoint?.profile).toBe("ollama");
  expect(t.secret).toBeNull();
});

test("a remote endpoint from settings needs its own Keychain key", () => {
  const s = settings({
    endpoints: { deepseek: { baseUrl: "https://api.deepseek.com/v1", profile: "generic" } },
    models: { brain: "openai-compat:deepseek-chat@deepseek" },
  });
  const env: Record<string, string | undefined> = {};
  applySettingsUnderEnv(s, env);
  expect(roleTarget("brain", env).secret).toBe("COMPAT_DEEPSEEK_A34E2A4708ED1C61_API_KEY");
});

test("an endpoint is one unit: an env URL is never paired with a settings profile", () => {
  const s = settings({});
  const env: Record<string, string | undefined> = { AGENTIC_PROVIDER_OLLAMA_BASE_URL: "http://127.0.0.1:9999/v1" };
  const r = applySettingsUnderEnv(s, env);
  expect(env["AGENTIC_PROVIDER_OLLAMA_PROFILE"]).toBeUndefined();
  expect(r.overriddenByEnv.sort()).toEqual(["AGENTIC_PROVIDER_OLLAMA_BASE_URL", "AGENTIC_PROVIDER_OLLAMA_PROFILE"]);
});

test("voice is off by default; Settings → Voice and language on sets AGENTIC_VOICE=1, an env value still wins", () => {
  expect(settingsToEnv(defaultSettings())["AGENTIC_VOICE"]).toBeUndefined();
  const on = settings({ voice: { enabled: true } });
  expect(settingsToEnv(on)["AGENTIC_VOICE"]).toBe("1");
  const env: Record<string, string | undefined> = {};
  expect(applySettingsUnderEnv(on, env).applied).toContain("AGENTIC_VOICE");
  expect(env["AGENTIC_VOICE"]).toBe("1");
  const offByEnv: Record<string, string | undefined> = { AGENTIC_VOICE: "0" };
  expect(applySettingsUnderEnv(on, offByEnv).overriddenByEnv).toContain("AGENTIC_VOICE");
  expect(offByEnv["AGENTIC_VOICE"]).toBe("0");
});

test("relayer: a saved model change reaches the env at once; env-set names keep winning", () => {
  const boot = settings({ agent: "mock", models: { brain: "anthropic:claude-haiku-5-5" } });
  const env: Record<string, string | undefined> = { AGENTIC_MODEL_MEMORY: "google:gemini-3.8-flash", PATH: "/bin" };
  const layer = applySettingsUnderEnv(boot, env);
  const base = envBeforeSettings(env, layer);
  expect(base["AGENTIC_MODEL_BRAIN"]).toBeUndefined();
  expect(base["AGENTIC_MODEL_MEMORY"]).toBe("google:gemini-3.8-flash");

  const next = settings({
    agent: "llm",
    models: { brain: "openai-compat:qwen3:8b@ollama", memory: "anthropic:claude-haiku-5-5" },
  });
  const changed = relayerSettings(next, boot, base, env);
  expect(env["LLM_PROVIDER"]).toBe("llm");
  expect(env["AGENTIC_MODEL_BRAIN"]).toBe("openai-compat:qwen3:8b@ollama");
  expect(env["AGENTIC_MODEL_MEMORY"]).toBe("google:gemini-3.8-flash");
  expect(env["PATH"]).toBe("/bin");
  expect(changed.sort()).toEqual(["AGENTIC_MODEL_BRAIN", "LLM_PROVIDER"]);
  expect(roleTarget("brain", env).ref.model).toBe("qwen3:8b");
});

test("relayer: a name the new settings no longer set is removed (back to the engine default)", () => {
  const prev = settings({ agent: "mock", models: { brain: "anthropic:claude-haiku-5-5" }, voice: { enabled: true } });
  const env: Record<string, string | undefined> = {};
  const base = envBeforeSettings(env, applySettingsUnderEnv(prev, env));
  expect(env["AGENTIC_VOICE"]).toBe("1");
  const changed = relayerSettings(defaultSettings(), prev, base, env);
  expect(env["LLM_PROVIDER"]).toBe("llm");
  expect(env["AGENTIC_MODEL_BRAIN"]).toBeUndefined();
  expect(env["AGENTIC_VOICE"]).toBeUndefined();
  expect(changed.sort()).toEqual(["AGENTIC_MODEL_BRAIN", "AGENTIC_VOICE", "LLM_PROVIDER"]);
  expect(relayerSettings(defaultSettings(), defaultSettings(), base, env)).toEqual([]);
});

test("a name the environment sets to the settings' own value is still env-owned", () => {
  const s = settings({ agent: "llm" });
  const env: Record<string, string | undefined> = { LLM_PROVIDER: "llm" };
  const layer = applySettingsUnderEnv(s, env);
  expect(layer.overriddenByEnv).toContain("LLM_PROVIDER");
  const base = envBeforeSettings(env, layer);
  relayerSettings(settings({ agent: "mock" }), s, base, env);
  expect(env["LLM_PROVIDER"]).toBe("llm");
});

test("a server's tools switch turns tools on for any model on it, follows a later save, and is off when absent", () => {
  const server = { baseUrl: "https://models.example/v1", profile: "generic" as const };
  const off = settings({ endpoints: { mine: server }, models: { brain: "openai-compat:some-model@mine" } });
  const on = settings({ endpoints: { mine: { ...server, tools: true } }, models: { brain: "openai-compat:some-model@mine" } });
  const env: Record<string, string | undefined> = {};
  const boot = applySettingsUnderEnv(off, env);
  expect(roleTarget("brain", env).tools).toBe(false);
  const base = envBeforeSettings(env, boot);
  relayerSettings(on, off, base, env);
  expect(roleTarget("brain", env)).toMatchObject({ tools: true, endpoint: { tools: true } });
  expect(roleTarget("brain", env).secret).toBe("COMPAT_MINE_6F87EBC31F8BCDC9_API_KEY");
  relayerSettings(off, on, base, env);
  expect(roleTarget("brain", env).tools).toBe(false);
  expect(env["AGENTIC_PROVIDER_MINE_TOOLS"]).toBeUndefined();
});

test("a settings tools switch is never paired with a server address from the environment", () => {
  const s = settings({ endpoints: { mine: { baseUrl: "https://models.example/v1", profile: "generic", tools: true } }, models: { brain: "openai-compat:some-model@mine" } });
  const env: Record<string, string | undefined> = { AGENTIC_PROVIDER_MINE_BASE_URL: "https://elsewhere.example/v1" };
  applySettingsUnderEnv(s, env);
  expect(env["AGENTIC_PROVIDER_MINE_TOOLS"]).toBeUndefined();
  expect(roleTarget("brain", env).tools).toBe(false);
});

test("the key saved for a server's address in settings is never paired with an address from the environment", () => {
  const s = settings({ endpoints: { mine: { baseUrl: "https://models.example/v1", profile: "generic" } }, models: { brain: "openai-compat:some-model@mine" }, serverKeys: { mine: "https://models.example" } });
  const own: Record<string, string | undefined> = {};
  applySettingsUnderEnv(s, own);
  expect(roleTarget("brain", own).secret).toBe("COMPAT_MINE_API_KEY");
  const env: Record<string, string | undefined> = { AGENTIC_PROVIDER_MINE_BASE_URL: "https://elsewhere.example/v1" };
  applySettingsUnderEnv(s, env);
  expect(env["AGENTIC_PROVIDER_MINE_KEY_ORIGIN"]).toBeUndefined();
  expect(roleTarget("brain", env).secret).not.toBe("COMPAT_MINE_API_KEY");
});

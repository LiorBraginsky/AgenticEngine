import { test, expect, spyOn, describe, beforeEach } from "bun:test";

const roleSecretName = (role: "brain" | "memory", env: Record<string, string>) => roleTarget(role, env).secret;
import { roleTarget, parseModelRef, parseBaseUrl, DEFAULT_ROLE_MODELS, UNCONFIGURED_REF, _resetConfigErrorLog, _resetDetectedToolSupport, setDetectedToolSupport } from "./config.js";

beforeEach(() => _resetConfigErrorLog());

test("unset role env gives the defaults", () => {
  expect(roleTarget("brain", {}).ref).toEqual({ provider: "anthropic", model: "claude-sonnet-5-5" });
  expect(roleTarget("memory", {})).toEqual(roleTarget("brain", {}));
});

test("AGENTIC_MODEL_BRAIN=provider:model sets the brain, and memory follows it until it is set itself", () => {
  const env = { AGENTIC_MODEL_BRAIN: "openai:gpt-6-mini" };
  expect(roleTarget("brain", env).ref).toEqual({ provider: "openai", model: "gpt-6-mini" });
  expect(roleTarget("memory", env)).toEqual(roleTarget("brain", env));
  expect(roleTarget("fast", env).ref).toEqual(DEFAULT_ROLE_MODELS.fast);
  expect(roleTarget("memory", { ...env, AGENTIC_MODEL_MEMORY: "openai:gpt-6.2-sol" }).ref).toEqual({ provider: "openai", model: "gpt-6.2-sol" });
});

test("invalid or unsupported values turn the role off with a named error (no fallback, never throw)", () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const raw of ["no-colon", "acme:some-model", "anthropic:bad model;rm"]) {
      const t = roleTarget("brain", { AGENTIC_MODEL_BRAIN: raw });
      expect(t).toMatchObject({ ref: UNCONFIGURED_REF, secret: null, tools: false });
      expect(t.configError).toContain("AGENTIC_MODEL_BRAIN is invalid");
    }
    expect(err).toHaveBeenCalledTimes(3);
    expect(String(err.mock.calls[0]?.[0])).toContain("AGENTIC_MODEL_BRAIN");
  } finally {
    err.mockRestore();
  }
});

describe("the secret a role needs (S2a)", () => {
  test("the memory role's vendor decides which secret is needed", () => {
    expect(roleSecretName("memory", {})).toBe("ANTHROPIC_API_KEY");
    expect(roleSecretName("brain", { AGENTIC_MODEL_BRAIN: "anthropic:claude-sonnet-5-5" })).toBe("ANTHROPIC_API_KEY");
  });
});

describe("model refs with endpoints (S2b)", () => {
  test.each([
    ["anthropic:claude-sonnet-5-5", { provider: "anthropic", model: "claude-sonnet-5-5" }],
    ["openai-compat:qwen3:8b@ollama", { provider: "openai-compat", model: "qwen3:8b", endpoint: "ollama" }],
    ["openai-compat:deepseek-chat@deepseek", { provider: "openai-compat", model: "deepseek-chat", endpoint: "deepseek" }],
    ["openai-compat:org/model-1.5@lm-studio", { provider: "openai-compat", model: "org/model-1.5", endpoint: "lm-studio" }],
  ])("parses %s", (raw, ref) => {
    expect(parseModelRef(raw)).toEqual({ ok: true, value: ref });
  });

  test.each([
    "no-colon",
    "acme:some-model",
    "openai-compat:qwen3:8b",
    "anthropic:claude@ollama",
    "openai-compat:qwen3@Ollama",
    "openai-compat:bad model@ollama",
  ])("rejects %s", (raw) => {
    expect(parseModelRef(raw).ok).toBe(false);
  });
});

describe("base URLs (S2b)", () => {
  test.each([
    ["https://api.deepseek.com/v1", "https://api.deepseek.com/v1", false],
    ["http://127.0.0.1:11434/v1/", "http://127.0.0.1:11434/v1", true],
    ["http://[::1]:1234/v1", "http://[::1]:1234/v1", true],
  ])("accepts %s", (raw, url, loopback) => {
    expect(parseBaseUrl(raw)).toEqual({ ok: true, value: { url, loopback } });
  });

  test.each([
    "http://localhost:11434/v1",
    "http://192.168.1.5:11434/v1",
    "http://example.com/v1",
    "https://user:pass@api.example.com/v1",
    "https://api.example.com/v1?key=x",
    "file:///etc/passwd",
    "not a url",
  ])("rejects %s", (raw) => {
    expect(parseBaseUrl(raw).ok).toBe(false);
  });
});

describe("roleTarget (S2b)", () => {
  beforeEach(() => _resetDetectedToolSupport());
  const OLLAMA_ENV = {
    AGENTIC_MODEL_BRAIN: "openai-compat:qwen3:8b@ollama",
    AGENTIC_PROVIDER_OLLAMA_BASE_URL: "http://127.0.0.1:11434/v1",
  };

  test("a loopback endpoint: local, no secret, tools off for an unknown model", () => {
    expect(roleTarget("brain", OLLAMA_ENV)).toEqual({
      ref: { provider: "openai-compat", model: "qwen3:8b", endpoint: "ollama", local: true },
      endpoint: { name: "ollama", baseUrl: "http://127.0.0.1:11434/v1", loopback: true, profile: "ollama" },
      secret: null,
      tools: false,
    });
    expect(roleSecretName("brain", OLLAMA_ENV)).toBeNull();
  });

  test("AGENTIC_MODEL_TOOLS=1 opts an unknown model into tools", () => {
    const t = roleTarget("brain", { ...OLLAMA_ENV, AGENTIC_MODEL_TOOLS: "1" });
    expect(t.tools).toBe(true);
  });

  test("a model the local server reported as tool-capable gets tools; another model or endpoint does not", () => {
    const ep = { baseUrl: "http://127.0.0.1:11434/v1" };
    try {
      setDetectedToolSupport(ep, "qwen3:8b", true);
      expect(roleTarget("brain", OLLAMA_ENV).tools).toBe(true);
      expect(roleTarget("brain", { ...OLLAMA_ENV, AGENTIC_MODEL_BRAIN: "openai-compat:llama3.2:3b@ollama" }).tools).toBe(false);
      expect(roleTarget("brain", { ...OLLAMA_ENV, AGENTIC_PROVIDER_OLLAMA_BASE_URL: "http://127.0.0.1:11435/v1" }).tools).toBe(false);
      expect(roleTarget("brain", { ...OLLAMA_ENV, AGENTIC_MODEL_TOOLS: "0" }).tools).toBe(false);
      setDetectedToolSupport(ep, "qwen3:8b", false);
      expect(roleTarget("brain", OLLAMA_ENV).tools).toBe(false);
      expect(roleTarget("brain", { ...OLLAMA_ENV, AGENTIC_MODEL_TOOLS: "1" }).tools).toBe(true);
    } finally {
      _resetDetectedToolSupport();
    }
  });

  test("the key of a remote endpoint is named after its name and its address, and COMPAT_<NAME>_API_KEY works only for the address it was saved for", () => {
    const env = {
      AGENTIC_MODEL_MEMORY: "openai-compat:deepseek-chat@deep-seek",
      AGENTIC_PROVIDER_DEEP_SEEK_BASE_URL: "https://api.deepseek.com/v1",
    };
    const bound = (origin: string) => roleSecretName("memory", { ...env, AGENTIC_PROVIDER_DEEP_SEEK_KEY_ORIGIN: origin });
    expect(roleSecretName("memory", env)).toBe("COMPAT_DEEP_SEEK_A34E2A4708ED1C61_API_KEY");
    expect(bound("https://api.deepseek.com")).toBe("COMPAT_DEEP_SEEK_API_KEY");
    expect(bound("https://api.deepseek.com:8443")).toBe("COMPAT_DEEP_SEEK_A34E2A4708ED1C61_API_KEY");
    expect(roleTarget("memory", env).ref).toEqual({ provider: "openai-compat", model: "deepseek-chat", endpoint: "deep-seek" });
  });

  test("missing or unsafe base URL (incl. localhost) turns the role off: no secret, no fallback to Anthropic", () => {
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(roleTarget("brain", { AGENTIC_MODEL_BRAIN: "openai-compat:qwen3:8b@ollama" })).toMatchObject({ ref: UNCONFIGURED_REF, secret: null });
      expect(
        roleTarget("brain", { AGENTIC_MODEL_BRAIN: "openai-compat:qwen3:8b@ollama", AGENTIC_PROVIDER_OLLAMA_BASE_URL: "http://10.0.0.2/v1" }).ref,
      ).toEqual(UNCONFIGURED_REF);
      expect(
        roleTarget("brain", { AGENTIC_MODEL_BRAIN: "openai-compat:qwen3:8b@ollama", AGENTIC_PROVIDER_OLLAMA_BASE_URL: "http://localhost:11434/v1" }).configError,
      ).toContain("AGENTIC_PROVIDER_OLLAMA_BASE_URL");
      expect(String(err.mock.calls[0]?.[0])).toContain("AGENTIC_PROVIDER_OLLAMA_BASE_URL is not set");
      expect(String(err.mock.calls[1]?.[0])).toContain("AGENTIC_PROVIDER_OLLAMA_BASE_URL: must be https://");
    } finally {
      err.mockRestore();
    }
  });
});

test("the same config error is logged once, however many builders read the role", () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const env = { AGENTIC_MODEL_BRAIN: "openai-compat:qwen3:8b@ollama" };
    roleTarget("brain", env);
    roleTarget("brain", env);
    roleSecretName("brain", env);
    expect(err).toHaveBeenCalledTimes(1);
  } finally {
    err.mockRestore();
  }
});

describe("endpoint profiles (S2b)", () => {
  const base = { AGENTIC_MODEL_BRAIN: "openai-compat:m@lm-studio", AGENTIC_PROVIDER_LM_STUDIO_BASE_URL: "http://127.0.0.1:1234/v1" };

  test("an endpoint named after a profile gets it; any other name is generic", () => {
    expect(roleTarget("brain", base).endpoint?.profile).toBe("generic");
    expect(
      roleTarget("brain", { AGENTIC_MODEL_BRAIN: "openai-compat:m@ollama", AGENTIC_PROVIDER_OLLAMA_BASE_URL: "http://127.0.0.1:11434/v1" }).endpoint?.profile,
    ).toBe("ollama");
  });

  test("AGENTIC_PROVIDER_<EP>_PROFILE overrides; an unknown profile is a named error", () => {
    expect(roleTarget("brain", { ...base, AGENTIC_PROVIDER_LM_STUDIO_PROFILE: "ollama" }).endpoint?.profile).toBe("ollama");
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(roleTarget("brain", { ...base, AGENTIC_PROVIDER_LM_STUDIO_PROFILE: "vllm" }).ref).toEqual(UNCONFIGURED_REF);
      expect(String(err.mock.calls[0]?.[0])).toContain("AGENTIC_PROVIDER_LM_STUDIO_PROFILE");
    } finally {
      err.mockRestore();
    }
  });
});

describe("Google (S2d)", () => {
  test("google:<model> parses, takes no @endpoint, and needs GOOGLE_API_KEY with tools on", () => {
    expect(parseModelRef("google:gemini-3.8-flash")).toEqual({ ok: true, value: { provider: "google", model: "gemini-3.8-flash" } });
    expect(parseModelRef("google:gemini-3.8-flash@ollama").ok).toBe(false);
    expect(roleTarget("brain", { AGENTIC_MODEL_BRAIN: "google:gemini-3.8-flash" })).toEqual({
      ref: { provider: "google", model: "gemini-3.8-flash" },
      secret: "GOOGLE_API_KEY",
      tools: true,
    });
    expect(roleSecretName("memory", { AGENTIC_MODEL_MEMORY: "google:gemini-3.5-flash-lite" })).toBe("GOOGLE_API_KEY");
  });
});

describe("OpenAI (first-party key)", () => {
  test("openai:<model> parses apart from openai-compat, takes no @endpoint, and needs OPENAI_API_KEY with tools on", () => {
    expect(parseModelRef("openai:gpt-6-luna")).toEqual({ ok: true, value: { provider: "openai", model: "gpt-6-luna" } });
    expect(parseModelRef("openai:gpt-6-luna@ollama").ok).toBe(false);
    expect(roleTarget("brain", { AGENTIC_MODEL_BRAIN: "openai:gpt-6.2-sol" })).toEqual({
      ref: { provider: "openai", model: "gpt-6.2-sol" },
      secret: "OPENAI_API_KEY",
      tools: true,
    });
    expect(roleSecretName("memory", { AGENTIC_MODEL_MEMORY: "openai:gpt-6-luna" })).toBe("OPENAI_API_KEY");
  });
});

describe("ChatGPT (sign-in, plan usage)", () => {
  test("chatgpt:<model> parses, takes no @endpoint, needs the sign-in (no Keychain key), tools on", () => {
    expect(parseModelRef("chatgpt:gpt-6.2-sol")).toEqual({ ok: true, value: { provider: "chatgpt", model: "gpt-6.2-sol" } });
    expect(parseModelRef("chatgpt:gpt-6.2-sol@ollama").ok).toBe(false);
    expect(roleTarget("brain", { AGENTIC_MODEL_BRAIN: "chatgpt:gpt-6.2-sol" })).toEqual({
      ref: { provider: "chatgpt", model: "gpt-6.2-sol" },
      secret: null,
      signIn: "chatgpt",
      tools: true,
    });
  });
});

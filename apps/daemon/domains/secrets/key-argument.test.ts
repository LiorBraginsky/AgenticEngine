import { expect, test } from "bun:test";
import { providerForSecretName, resolveSecret } from "./cloud-secrets.js";
import { secretNameForProvider } from "./secret-store.js";

test.each([
  ["anthropic", "ANTHROPIC_API_KEY"],
  ["openai", "OPENAI_API_KEY"],
  ["google", "GOOGLE_API_KEY"],
  ["compat:my-lab", "COMPAT_MY_LAB_API_KEY"],
  ["compat:model-9", "COMPAT_MODEL_9_API_KEY"],
  ["speech:some-voice", "SPEECH_SOME_VOICE_API_KEY"],
  ["model:some-ai", "MODEL_SOME_AI_API_KEY"],
] as const)("%s and %s lead to each other", (argument, name) => {
  expect(secretNameForProvider(argument)).toEqual({ ok: true, name });
  expect(providerForSecretName(name)).toBe(argument);
});

test.each(["model:", "model:Some AI", "model:../x"])("a model connection's argument is a plain name: %p is refused", (argument) => {
  expect(secretNameForProvider(argument)).toMatchObject({ ok: false });
});

test("a missing model key is fixed under its own argument, never as a compatible server's", () => {
  const missing = resolveSecret("MODEL_SOME_AI_API_KEY", { keychainGet: () => ({ ok: false, reason: "missing" }) });
  expect(missing).toMatchObject({ ok: false, fixHint: expect.stringMatching(/keychain-set model:some-ai$/) });
});

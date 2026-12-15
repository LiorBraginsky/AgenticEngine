/**
 * Paired with test-isolation.file-a.test.ts: both write the same secret through the default
 * store (the preload's fake). Whichever file runs second must still start empty, so a value one
 * test file sets is never visible in another, the resolver's memo included.
 */
import { expect, test } from "bun:test";
import { resolveSecret } from "./cloud-secrets.js";
import { createSecretStore } from "./secret-store.js";

test("the default store starts empty in this file and keeps what this file sets", async () => {
  const store = createSecretStore();
  expect(store.get("OPENAI_API_KEY").ok).toBe(false);
  expect(await store.set("OPENAI_API_KEY", "sk-openai-test-file-b")).toEqual({ ok: true });
  expect(resolveSecret("OPENAI_API_KEY")).toEqual({ ok: true, key: "sk-openai-test-file-b", source: "keychain" });
});

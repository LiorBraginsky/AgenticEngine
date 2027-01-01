import { keychainRemove } from "@agentic/kernel";
import { forgetResolved, KEYCHAIN_SERVICE, keychainGetMacOS, testKeychain, type ApiKeyName } from "./cloud-secrets.js";

export type KeyRemoval = "gone" | "still_there" | "not_checked";

const MODEL_SERVICE_KEY = /^(?:(?:ANTHROPIC|OPENAI|GOOGLE)|(?:COMPAT|MODEL)_[A-Z0-9]+(?:_[A-Z0-9]+)*)_API_KEY$/;
const DELETE_TIMEOUT_MS = 10_000;
const MAX_COPIES = 5;

async function deleteOne(name: ApiKeyName): Promise<void> {
  try {
    await (testKeychain()?.delete(KEYCHAIN_SERVICE, name) ?? keychainRemove(KEYCHAIN_SERVICE, name, DELETE_TIMEOUT_MS));
  } catch (err: unknown) {
    console.error(`[secrets] deleting ${name} failed:`, err instanceof Error ? err.message : String(err));
  }
}

export async function removeKey(name: ApiKeyName): Promise<KeyRemoval> {
  if (!MODEL_SERVICE_KEY.test(name)) throw new Error("this Keychain item is not the key of a model service");
  const read = testKeychain()?.get ?? keychainGetMacOS;
  try {
    for (let copy = 0; copy < MAX_COPIES; copy++) {
      await deleteOne(name);
      const left = read(KEYCHAIN_SERVICE, name);
      if (!left.ok) return left.reason === "missing" ? "gone" : "not_checked";
    }
    return "still_there";
  } finally {
    forgetResolved(name);
  }
}

/**
 * The one "running under bun test" switch: the slot the test preload fills with the in-memory
 * Keychain. cloud-secrets.ts re-exports both functions, so every importer shares this one slot.
 *
 * This file imports no workspace package (`@agentic/*`), at run time or through anything it
 * imports: test-setup/child-isolation.ts loads it from disk in every child, including the
 * `bun build --compile` daemon, and a compiled binary cannot resolve a workspace package for a
 * file loaded from disk. Its only import is type-only and is erased. Pinned by
 * test-keychain.imports.test.ts.
 */
import type { KeychainBackend } from "./cloud-secrets.js";

let testBackend: KeychainBackend | undefined;

/**
 * Called once, by the bun test preload (test-setup/test-isolation.ts) and by nothing else. From then
 * on every store that is not handed its own backend uses this in-memory one instead of the Keychain.
 * Outside `bun test` nothing calls it, so the packaged app and `bun run dev` keep the macOS backend.
 */
export function _installTestKeychain(backend: KeychainBackend): void {
  if (testBackend) throw new Error("a test Keychain backend is already installed");
  testBackend = backend;
}

/** The backend the test preload installed; undefined outside `bun test`. Defaults read only this. */
export function testKeychain(): KeychainBackend | undefined {
  return testBackend;
}

import type { KeychainBackend } from "./cloud-secrets.js";

let testBackend: KeychainBackend | undefined;

export function _installTestKeychain(backend: KeychainBackend): void {
  if (testBackend) throw new Error("a test Keychain backend is already installed");
  testBackend = backend;
}

export function testKeychain(): KeychainBackend | undefined {
  return testBackend;
}

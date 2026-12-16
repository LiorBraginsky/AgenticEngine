/** The secrets domain's door: everything code outside the domain may import from it. */
export {
  _resetMemo,
  COMPAT_ENDPOINT_NAME,
  compatSecretName,
  KEYCHAIN_SERVICE,
  keychainGetMacOS,
  resolveAnthropicKey,
  resolveSecret,
  testKeychain,
} from "./cloud-secrets.js";
export type { ApiKeyName, KeychainBackend, KeychainGetFn, KeychainResult, ResolveOpts } from "./cloud-secrets.js";
export { createSecretStore, keychainSetMacOS, secretNameForProvider, SECURITY_LINE_MAX, securityAddLine } from "./secret-store.js";
export type { KeychainSetFn, SetResult } from "./secret-store.js";

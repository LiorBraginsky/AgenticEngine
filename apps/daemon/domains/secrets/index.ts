export {
  _resetMemo,
  COMPAT_ENDPOINT_NAME,
  compatSecretName,
  forgetResolved,
  KEYCHAIN_SERVICE,
  keychainGetMacOS,
  keyInEnv,
  modelSecretName,
  providerForSecretName,
  resolveAnthropicKey,
  resolveSecret,
  speechSecretName,
  testKeychain,
} from "./cloud-secrets.js";
export type { ApiKeyName, KeychainBackend, KeychainGetFn, KeychainResult, ResolveOpts } from "./cloud-secrets.js";
export { removeKey, type KeyRemoval } from "./remove-key.js";
export { createSecretStore, keychainSetMacOS, secretNameForProvider, SECURITY_LINE_MAX, securityAddLine } from "./secret-store.js";
export type { KeychainSetFn, SetResult } from "./secret-store.js";

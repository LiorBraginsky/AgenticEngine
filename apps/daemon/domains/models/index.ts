/** The models domain's door: everything code outside the domain may import from it. */
export { createGoogleModelClient } from "./adapters/google.js";
export { createOpenAICompatModelClient } from "./adapters/openai-compat.js";
export { chatgptLockPath } from "./chatgpt-auth/file-lock.js";
export { CHATGPT_HOST_ID_ACCOUNT, CHATGPT_OAUTH_ACCOUNT, chunkedKeychainItem, keychainItem } from "./chatgpt-auth/oauth-item-store.js";
export { encodeRecord } from "./chatgpt-auth/record.js";
export { createChatGPTTokenSource } from "./chatgpt-auth/token-source.js";
export { complete } from "./complete.js";
export {
  DEFAULT_ROLE_MODELS,
  ENDPOINT_PROFILES,
  endpointBaseUrlVar,
  endpointToolsVar,
  endpointProfileVar,
  parseBaseUrl,
  parseModelRef,
  roleIsSet,
  roleTarget,
  SUPPORTED_PROVIDERS,
} from "./config.js";
export type { EndpointConfig } from "./config.js";
export { withCostRecording } from "./cost.js";
export { createRoleBaseClient, createRoleModelClient, roleCredential } from "./role-client.js";
export type { RoleClientOptions, RoleCredential } from "./role-client.js";
export { BrainToolDetector } from "./tool-support.js";
export { ZERO_USAGE } from "./types.js";
export type { ModelClient, ModelEvent, ModelMessage, ModelRef, ModelRequest, ModelRole, ModelToolDef } from "./types.js";
export { MODEL_FILE_SUFFIX, MODEL_SERVER_PORT, MODEL_SERVER_URL, ModelServer, modelServerArgv, type ModelServerOptions } from "./model-server.js";

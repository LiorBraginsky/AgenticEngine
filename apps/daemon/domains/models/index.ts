export { claimsWithoutCalls } from "./adapters/claims-without-calls.js";
export { createGoogleModelClient } from "./adapters/google.js";
export { createOpenAICompatModelClient } from "./adapters/openai-compat.js";
export type { StallWatchOptions } from "./adapters/stall-watch.js";
export { chatgptLockPath } from "./chatgpt-auth/file-lock.js";
export { CHATGPT_HOST_ID_ACCOUNT, CHATGPT_OAUTH_ACCOUNT, chunkedKeychainItem, keychainItem, subscriptionSignedIn } from "./chatgpt-auth/oauth-item-store.js";
export { encodeRecord } from "./chatgpt-auth/record.js";
export { createChatGPTTokenSource } from "./chatgpt-auth/token-source.js";
export { openaiJwks, signIn } from "./chatgpt-auth/sign-in.js";
export { complete, searchWeb, type WebSearchResult } from "./complete.js";
export {
  CHOOSE_MODEL_AGAIN,
  DEFAULT_ROLE_MODELS,
  ENDPOINT_PROFILES,
  endpointBaseUrlVar,
  endpointKeyOriginVar,
  endpointToolsVar,
  endpointProfileVar,
  MODEL_CHOICE_UNREAD,
  parseBaseUrl,
  parseModelRef,
  roleIsSet,
  roleTarget,
  serverSecretName,
  SUPPORTED_PROVIDERS,
} from "./config.js";
export type { EndpointConfig } from "./config.js";
export { contextBudget, LOCAL_BUDGET_CHARS, REMOTE_BUDGET_CHARS } from "./context-budget.js";
export { billingOf, withCostRecording } from "./cost.js";
export { type ModelActivity, type ModelCaller, ModelLedger } from "./ledger.js";
export { observeModelClient } from "./observe.js";
export { createRoleBaseClient, createRoleModelClient, roleCredential } from "./role-client.js";
export type { RoleClientOptions, RoleCredential } from "./role-client.js";
export { CHAT_CONNECTIONS } from "./adapters/chat/index.js";
export type { ChatConnection, ChatRow } from "./chat.js";
export { SPEECH_ADAPTERS } from "./adapters/speech/index.js";
export { faultOf, SpeechError, SpeechServices } from "./speech.js";
export type { CloudHearing, CloudSpeaking, SpeechAdapter, SpeechFault } from "./speech.js";
export { BrainToolDetector, type ToolSupport } from "./tool-support.js";
export { askForList, type ListedModels, listVendorModels, usableModels } from "./vendor-models.js";
export { UNKNOWN_USAGE } from "./types.js";
export type { ModelClient, ModelErrorKind, ModelEvent, ModelMessage, ModelRef, ModelRequest, ModelResult, ModelRole, ModelSource, ModelThought, ModelToolCall, ModelToolDef, TaskPlan, ThinkingChoice } from "./types.js";
export { MODEL_FILE_SUFFIX, MODEL_SERVER_PORT, MODEL_SERVER_URL, ModelServer, modelServerArgv, type ModelServerOptions } from "./model-server.js";

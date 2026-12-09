/**
 * The daemon's one ChatGPT token source. Brain and memory may both run on the plan: they must
 * share one in-flight refresh, so every chatgpt client in this process uses this instance.
 */
import type { ChatGPTAccessToken } from "../adapters/chatgpt.js";
import { KEYCHAIN_SERVICE } from "../../secrets/cloud-secrets.js";
import { chatgptLockPath } from "./file-lock.js";
import { CHATGPT_OAUTH_ACCOUNT, chunkedKeychainItem } from "./oauth-item-store.js";
import { createChatGPTTokenSource } from "./token-source.js";

let shared: ChatGPTAccessToken | null = null;

export function sharedChatGPTTokenSource(): ChatGPTAccessToken {
  shared ??= createChatGPTTokenSource({ item: chunkedKeychainItem(CHATGPT_OAUTH_ACCOUNT), lockPath: chatgptLockPath(KEYCHAIN_SERVICE) });
  return shared;
}

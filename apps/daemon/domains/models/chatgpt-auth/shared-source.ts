import { KEYCHAIN_SERVICE } from "../../secrets/index.js";
import { chatgptLockPath } from "./file-lock.js";
import { CHATGPT_OAUTH_ACCOUNT, chunkedKeychainItem } from "./oauth-item-store.js";
import { createChatGPTTokenSource, type ChatGPTTokenSource } from "./token-source.js";

let shared: ChatGPTTokenSource | null = null;

export function sharedChatGPTTokenSource(): ChatGPTTokenSource {
  shared ??= createChatGPTTokenSource({ item: chunkedKeychainItem(CHATGPT_OAUTH_ACCOUNT), lockPath: chatgptLockPath(KEYCHAIN_SERVICE) });
  return shared;
}

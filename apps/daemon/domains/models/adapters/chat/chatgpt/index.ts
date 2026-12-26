import type { ResolveOpts } from "../../../../secrets/index.js";
import type { ChatConnection } from "../../../chat.js";
import { CHATGPT_OAUTH_ACCOUNT, chunkedKeychainItem } from "../../../chatgpt-auth/oauth-item-store.js";
import { decodeRecord } from "../../../chatgpt-auth/record.js";
import { sharedChatGPTTokenSource } from "../../../chatgpt-auth/shared-source.js";
import type { RoleCredential } from "../../../role-client.js";
import { createChatGPTModelClient } from "../../chatgpt.js";
import { OPENAI_MARK } from "../openai/index.js";

const NOT_SIGNED_IN_HINT = "not signed in to ChatGPT. Fix: bun run --cwd apps/daemon chatgpt-sign-in";
const UNREADABLE_HINT =
  "the ChatGPT sign-in in the Keychain could not be read. Fix: if macOS denied access, choose Always Allow for the agentic-engine CHATGPT_OAUTH items in Keychain Access (or delete them); if the record is damaged, run chatgpt-sign-in again";

function chatgptSignedIn(resolverOpts?: ResolveOpts): RoleCredential {
  const item = chunkedKeychainItem(CHATGPT_OAUTH_ACCOUNT, {
    ...(resolverOpts?.service ? { service: resolverOpts.service } : {}),
    ...(resolverOpts?.keychainGet ? { keychainGet: resolverOpts.keychainGet } : {}),
  });
  const r = item.read();
  if (!r.ok) return { ok: false, fixHint: r.reason === "unreadable" ? UNREADABLE_HINT : NOT_SIGNED_IN_HINT };
  return decodeRecord(r.value) ? { ok: true } : { ok: false, fixHint: NOT_SIGNED_IN_HINT };
}

export const chatgptChat: ChatConnection = {
  id: "chatgpt",
  access: { kind: "sign-in", check: chatgptSignedIn },
  rows: [
    {
      label: "Sign in with ChatGPT (your plan)",
      logo: OPENAI_MARK,
      suggestedModels: ["gpt-6.2-sol"],
      comingSoon: true,
    },
  ],
  create: ({ ref }, transport) =>
    createChatGPTModelClient({
      model: ref.model,
      accessToken: transport.chatgptToken ?? sharedChatGPTTokenSource(),
      ...(transport.chatgptToken ? {} : { signInId: sharedChatGPTTokenSource().signInId }),
      ...(transport.fetch ? { fetch: transport.fetch } : {}),
      ...(transport.maxRetries !== undefined ? { maxRetries: transport.maxRetries } : {}),
      ...(transport.timeoutMs !== undefined ? { timeoutMs: transport.timeoutMs } : {}),
      ...(transport.stall ? { stall: transport.stall } : {}),
    }),
};

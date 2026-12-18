/** The conversation feed read from the daemon (GET /memory/conversation), newest page first. */
import { createConversationFeed, type ConversationFeed } from "./feed.js";
import { fetchConversationPage, type MemoryApiDeps } from "../memory/memory-api.js";

export function createDaemonFeed(api: MemoryApiDeps): ConversationFeed {
  return createConversationFeed({ loadPage: (before) => fetchConversationPage(api, before) });
}

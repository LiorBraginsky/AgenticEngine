import { createConversationFeed, type ConversationFeed, type LoadPage } from "../conversation/feed.js";
import { fetchConversationPage, type MemoryApiDeps } from "../memory/memory-api.js";
import type { Turn } from "./conversation.js";

export interface CardFeed {
  requestSent(prompt: unknown): void;
  textShown(content: string): readonly Turn[];
  refresh(): Promise<readonly Turn[] | undefined>;
  reset(): void;
}

function turnsOf(feed: ConversationFeed): Turn[] {
  return feed.messages().filter((m) => !m.forgotten).map((m) => ({ role: m.role, text: m.text, ...(m.actions ? { actions: m.actions } : {}) }));
}

export function createCardFeed(loadPage: LoadPage, feed: ConversationFeed = createConversationFeed({ loadPage })): CardFeed {
  let pending: string | undefined;
  return {
    requestSent(prompt) {
      pending = typeof prompt === "string" ? prompt : undefined;
    },
    textShown(content) {
      if (pending !== undefined) feed.appendLive("user", pending);
      pending = undefined;
      feed.appendLive("engine", content);
      return turnsOf(feed);
    },
    async refresh() {
      const r = await feed.loadLatest();
      if (r.kind !== "ok") return undefined;
      const trimmed = feed.trim();
      return r.changed || trimmed ? turnsOf(feed) : undefined;
    },
    reset() {
      pending = undefined;
      feed.clear();
    },
  };
}

export function daemonCardFeed(deps: () => Promise<MemoryApiDeps>): CardFeed {
  return createCardFeed(async (before) => fetchConversationPage(await deps(), before));
}

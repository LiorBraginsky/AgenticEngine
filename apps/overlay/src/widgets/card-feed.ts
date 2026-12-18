/**
 * The answer card's turns: the one conversation read from the daemon (conversation/feed.ts), plus
 * the live prompt and answer until the daemon's copies arrive. The card draws the last few
 * (renderConversation). A forgotten message is left out of the card. DOM-free.
 */
import { createConversationFeed, type ConversationFeed, type LoadPage } from "../conversation/feed.js";
import { fetchConversationPage, type MemoryApiDeps } from "../memory/memory-api.js";
import type { Turn } from "./conversation.js";

export interface CardFeed {
  /** A request was sent: its prompt shows right away. */
  requestSent(prompt: unknown): void;
  /** An answer is shown: the turns to draw now. */
  textShown(content: string): readonly Turn[];
  /** Re-read the daemon: the turns to draw when something changed, else undefined. */
  refresh(): Promise<readonly Turn[] | undefined>;
  /** The card was closed: what it shows next comes from the daemon again. */
  reset(): void;
}

function turnsOf(feed: ConversationFeed): Turn[] {
  return feed.messages().filter((m) => !m.forgotten).map((m) => ({ role: m.role, text: m.text }));
}

export function createCardFeed(loadPage: LoadPage, feed: ConversationFeed = createConversationFeed({ loadPage })): CardFeed {
  return {
    requestSent(prompt) {
      if (typeof prompt === "string") feed.appendLive("user", prompt);
    },
    textShown(content) {
      feed.appendLive("engine", content);
      return turnsOf(feed);
    },
    async refresh() {
      const r = await feed.loadLatest();
      return r.kind === "ok" && r.changed ? turnsOf(feed) : undefined;
    },
    reset() {
      feed.clear();
    },
  };
}

/** The card's feed read from the daemon; `deps` is asked for on each page (the token is read lazily). */
export function daemonCardFeed(deps: () => Promise<MemoryApiDeps>): CardFeed {
  return createCardFeed(async (before) => fetchConversationPage(await deps(), before));
}

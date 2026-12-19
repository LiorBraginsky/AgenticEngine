/**
 * Test helper: an in-memory stand-in for GET /memory/conversation (newest first, cursor paging)
 * as a LoadPage, and as a fetchFn for code that goes through memory-api. Tests only.
 */
import type { ConversationAction, ConversationReply } from "@agentic/contracts";
import type { LoadPage, PageResult } from "./feed.js";

export interface Msg { id: string; role: string; content: string; created_at: number; actions?: ConversationAction[]; input?: "voice" | "text" }

export interface FakeConversation {
  /** Oldest first; push to add a message, as the daemon stores a turn. */
  readonly all: Msg[];
  readonly loadPage: LoadPage;
  /** The `before` of every page asked for (undefined = newest). */
  readonly asked: (string | undefined)[];
  down: boolean;
  page(before: string | undefined, limit?: number): ConversationReply;
  /** Hold the next answers until release() (to see what happens while a load is out). */
  hold(): void;
  release(): void;
}

/** `n` messages a minute apart, alternating user / assistant, ending at `end`. */
export function history(n: number, end = Date.UTC(2026, 11, 18, 12, 0), prefix = "m"): Msg[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}${i}`,
    role: i % 2 === 0 ? "user" : "assistant",
    content: `${prefix === "m" ? "message" : prefix} ${i}`,
    created_at: end - (n - 1 - i) * 60_000,
  }));
}

export function fakeConversation(initial: Msg[], pageSize = 30): FakeConversation {
  const all = [...initial];
  const asked: (string | undefined)[] = [];
  let held: (() => void)[] | undefined;
  const conv: FakeConversation = {
    all,
    asked,
    down: false,
    page(before, limit = pageSize) {
      // The cursor names the index (in `all`) of the last message of the previous page.
      const end = before === undefined ? all.length : Number(before.slice(1));
      const start = Math.max(0, end - limit);
      return { messages: all.slice(start, end).reverse(), next_before: start > 0 ? `c${start}` : null };
    },
    loadPage(before) {
      asked.push(before);
      const answer = (): PageResult => (conv.down ? { kind: "unreachable" } : { kind: "ok", data: conv.page(before) });
      if (held === undefined) return Promise.resolve(answer());
      const queue = held;
      return new Promise((resolve) => queue.push(() => resolve(answer())));
    },
    hold() { held = []; },
    release() {
      const q = held ?? [];
      held = undefined;
      for (const f of q) f();
    },
  };
  return conv;
}

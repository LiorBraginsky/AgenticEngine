import type { NowReply } from "@agentic/contracts";
import type { ConversationPages, PageLine } from "../domains/memory/index.js";

export function pageNow(pages: Pick<ConversationPages, "read" | "removeLines"> | null, conversation: () => string | null, isOn: () => boolean): { read: () => NowReply; remove: (lineId: string, text: string) => boolean } {
  const currentLines = (): readonly PageLine[] => {
    const thread = conversation();
    return thread === null ? [] : (pages?.read(thread)?.lines ?? []);
  };
  return {
    read: () => {
      const on = isOn();
      const lines = on ? currentLines() : [];
      return { on, lines: lines.map(({ id, section, text, day }) => ({ id, section, text, day })) };
    },
    remove: (lineId, text) => currentLines().some((l) => l.id === lineId && l.text === text) && pages !== null && pages.removeLines([lineId]) > 0,
  };
}

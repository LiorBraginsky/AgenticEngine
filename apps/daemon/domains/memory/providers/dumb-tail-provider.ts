import type { MemoryProvider, DistillDelta, RetrievedSlice } from "../memory-provider.js";
import type { MemoryStore } from "../store.js";
import { REDACTION_MARKER } from "../schema.js";
import type { FactsBlocks } from "../facts-block.js";
import { factsForTurn } from "../facts-for-turn.js";
import { normalizeFactText } from "../normalize-fact-text.js";
import { memDebug } from "../debug-log.js";

export class DumbTailProvider implements MemoryProvider {
  readonly id = "dumb-tail";

  async distill(store: MemoryStore, threadId: string): Promise<DistillDelta> {
    const state = store.readThreadDistillState(threadId);
    const sinceTurn = state.distilled_through_turn;

    const allTail = store.readNewTailSince(threadId, sinceTurn);

    const ops = allTail
      .filter((m) => m.content !== REDACTION_MARKER)
      .filter((m) => !store.isMessageQuarantined(m.id))
      .filter((m) => !store.isFactTombstoned(m.id))
      .map((m) => ({
        op: "new" as const,
        fact: m.content,
        canonical: normalizeFactText(m.content),
        topics: [] as string[],
      }));

    const distilledThroughMarker = store.readThreadMarker(threadId);
    const distilledThroughTurn = store.maxTurnIndex(threadId);

    memDebug("distill", {
      threadId,
      sinceTurn,
      tail: allTail
        .filter((m) => m.content !== REDACTION_MARKER)
        .filter((m) => !store.isMessageQuarantined(m.id))
        .filter((m) => !store.isFactTombstoned(m.id))
        .map((m) => ({
          id: m.id,
          role: m.role,
          len: m.content.length,
        })),
      candidates: [],
    });

    return Promise.resolve({
      threadId,
      ops,
      candidateIds: [],
      distilledThroughMarker,
      distilledThroughTurn,
    });
  }

  retrieve(store: MemoryStore, forThreadId: string, said?: string, blocks?: FactsBlocks): Promise<RetrievedSlice> {
    return factsForTurn(store, forThreadId, said, blocks);
  }
}

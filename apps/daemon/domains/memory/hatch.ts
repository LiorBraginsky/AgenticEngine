import { MEMORY_FACTS_CAP, type FactsReply } from "@agentic/contracts";

export const HATCH_VIEW_FACT_CAP = MEMORY_FACTS_CAP;
import type { MemoryStore, DistilledFactRow, DistillationEventRow, MemoryActionEventRow } from "./store.js";
import type { WriteGate, WriteContext, ForgetMessagesResult } from "./write-gate.js";

export interface HatchViewResult {
  messages: { id: string; role: string; content: string }[];
  distilledFacts: DistilledFactRow[];
  distillationEvents: DistillationEventRow[];
  memoryActionEvents: MemoryActionEventRow[];
  thread: { thread_id: string; status: string; last_active_at: number } | null;
}

export class Hatch {
  constructor(
    private readonly store: MemoryStore,
    private readonly gate: WriteGate,
  ) {}

  async view(threadId: string): Promise<HatchViewResult> {
    const messages = this.store.readThreadArchive(threadId);
    const distilledFacts = this.facts().facts;
    const distillationEvents = this.store.readDistillationEvents(threadId);
    const memoryActionEvents = this.store.readMemoryActionEvents(threadId);
    const thread = this.store.readThreadMeta(threadId);
    return { messages, distilledFacts, distillationEvents, memoryActionEvents, thread };
  }

  facts(): FactsReply {
    return { facts: this.store.readDistilledFacts(HATCH_VIEW_FACT_CAP) };
  }

  editFact(factId: string, newText: string, ctx: WriteContext, reason?: string): boolean {
    return this.gate.editFact(factId, newText, ctx, reason);
  }

  forgetFact(factText: string, provenance: string, ctx: WriteContext, reason?: string): void {
    this.gate.forgetFact(factText, provenance, ctx, reason);
  }

  forgetFactById(factId: string, ctx: WriteContext, reason?: string): void {
    this.gate.forgetFactById(factId, ctx, reason);
  }

  forgetMessage(messageId: string, ctx: WriteContext): ForgetMessagesResult {
    return this.gate.forgetMessage(messageId, ctx);
  }

  forgetDay(from: number, to: number, ctx: WriteContext): ForgetMessagesResult {
    return this.gate.forgetRange(from, to, ctx);
  }
}


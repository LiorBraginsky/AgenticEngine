import type { FactsBlocks } from "./facts-block.js";
import type { MemoryStore } from "./store.js";

export interface SessionMessage {
  role: "user" | "assistant";
  content: string;
  actions?: readonly TurnAction[];
  usedUnknownTools?: true;
  saved?: string;
  recalled?: readonly string[];
  remembered?: readonly RememberedFact[];
  replaced?: readonly string[];
  savedFactIds?: readonly string[];
}

export interface RememberedFact {
  factId: string;
  text: string;
}

export interface TurnAction {
  tool: string;
  outcome: TurnActionOutcome;
  label?: TurnActionLabel;
}

export interface TurnActionLabel {
  kind: "remembered" | "forgot" | "connector" | "tool";
  place: string;
  summary: string;
  factId?: string;
}

export interface TailMeta {
  id: string;
  sessionId: string;
  createdAt: number;
}

export type TurnActionOutcome = "done" | "failed" | "needs_approval";

export const REMEMBERED_LABEL = "[remembered] " as const;

export interface DistilledFact {
  fact: string;
  provenance: string;
  scope: "cross-thread" | "global";
  expiry: number | null;
  confidence: number;
  authored_by: "machine";
}

export interface RetrievedSlice {
  messages: SessionMessage[];
  injectedFactIds: string[];
  lastingCount?: number;
}

export interface FactOp {
  op: "new" | "append" | "replace";
  fact: string;
  canonical: string;
  topics: string[];
  targetOrdinal?: number;
  expectedTargetText?: string;
}

export interface DistillDelta {
  threadId: string;
  ops: FactOp[];
  candidateIds: string[];
  distilledThroughMarker: number;
  distilledThroughTurn: number;
}

export interface MemoryProvider {
  readonly id: string;

  distill(store: MemoryStore, threadId: string): Promise<DistillDelta>;

  retrieve(store: MemoryStore, forThreadId: string, said?: string, blocks?: FactsBlocks): Promise<RetrievedSlice>;
}

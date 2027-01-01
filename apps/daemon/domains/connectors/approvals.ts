import { classifyAnswer } from "./short-answer.js";

export const APPROVAL_TTL_MS = 10 * 60_000;
export const MAX_PENDING_TOTAL = 32;
export const SPOKEN_WINDOW_MS = 2 * 60_000;
export const CARD_NOTICE_MS = 500;

export interface SendPlace {
  id: string;
  line: string;
}

export interface PendingApproval {
  id: string;
  threadId: string | undefined;
  connectorId: string;
  connectorName: string;
  connectorInstance?: string | undefined;
  toolName: string;
  arguments: Record<string, unknown>;
  kind?: ApprovalKind;
  card?: { ask: string; note: string };
  place?: SendPlace;
  sends?: boolean;
  createdAt: number;
  cardShownAt?: number;
}

export type ApprovalKind = "work" | "turn_on" | "send" | "final";
export const needsButton = (a: PendingApproval): boolean => a.kind === "turn_on" || a.kind === "final";

export type NewApproval = Omit<PendingApproval, "id" | "createdAt" | "cardShownAt">;

export class PendingApprovals {
  private readonly items = new Map<string, PendingApproval>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly ttlMs: number = APPROVAL_TTL_MS,
  ) {}

  private fresh(a: PendingApproval): boolean {
    return this.now() - a.createdAt < this.ttlMs;
  }

  private sweep(): void {
    for (const [id, a] of this.items) if (!this.fresh(a)) this.items.delete(id);
  }

  create(input: NewApproval): PendingApproval {
    this.sweep();
    if (input.threadId !== undefined) {
      for (const [id, a] of this.items) if (a.threadId === input.threadId) this.items.delete(id);
    }
    while (this.items.size >= MAX_PENDING_TOTAL) {
      const oldest = this.items.keys().next();
      if (oldest.done === true) break;
      this.items.delete(oldest.value);
    }
    const approval: PendingApproval = {
      ...input,
      arguments: structuredClone(input.arguments),
      id: crypto.randomUUID(),
      createdAt: this.now(),
    };
    this.items.set(approval.id, approval);
    return approval;
  }

  take(id: string): PendingApproval | undefined {
    const a = this.items.get(id);
    if (!a) return undefined;
    this.items.delete(id);
    return this.fresh(a) ? a : undefined;
  }

  discard(id: string): void {
    this.items.delete(id);
  }

  dropSends(): void {
    for (const a of this.items.values()) if (a.kind === "final" || a.kind === "send") this.items.delete(a.id);
  }

  dropFor(connectorId: string): void {
    for (const a of this.items.values()) if (a.connectorId === connectorId) this.items.delete(a.id);
  }

  dropFinal(threadId: string): void {
    for (const a of this.forThread(threadId)) if (a.kind === "final" || a.kind === "send") this.items.delete(a.id);
  }

  markShown(id: string): void {
    const a = this.items.get(id);
    if (a && this.fresh(a)) a.cardShownAt = this.now();
  }

  isAnswer(text: string): boolean {
    return classifyAnswer(text) !== "unclear";
  }

  waitsForWords(threadId: string, spokenFrom: number): boolean {
    const shown = this.forThread(threadId).filter((a) => !needsButton(a)).flatMap((a) => a.cardShownAt ?? []);
    return shown.length === 1 && spokenFrom >= shown[0]! + CARD_NOTICE_MS && this.now() - shown[0]! < SPOKEN_WINDOW_MS;
  }

  openToWords(threadId: string, spokenFrom?: number): PendingApproval | undefined {
    const pending = this.forThread(threadId);
    const shown = pending.filter((a) => a.cardShownAt !== undefined && this.now() - a.cardShownAt < SPOKEN_WINDOW_MS);
    const early = spokenFrom !== undefined && pending.some((a) => a.cardShownAt !== undefined && spokenFrom < a.cardShownAt + CARD_NOTICE_MS);
    for (const a of pending) delete a.cardShownAt;
    return !early && shown.length === 1 ? shown[0] : undefined;
  }

  forThread(threadId: string): PendingApproval[] {
    this.sweep();
    return [...this.items.values()].filter((a) => a.threadId === threadId);
  }

  get size(): number {
    this.sweep();
    return this.items.size;
  }
}

export { ARGS_SUMMARY_MAX_CHARS, summarizeArguments } from "@agentic/contracts";

import { contextBudget, type ModelRef } from "../models/index.js";
import type { SessionMessage } from "./provider.js";

const SMALLER = [2, 4, 4];
const CLOSE_TO_REFUSED = 0.8;
const REFUSED_FADES = 1.02;

export const OLDER_HIDDEN = "[Older messages of this conversation are not shown here.]";
export const leftOut = (chars: number): string => `[A message of ${chars} characters is not shown here: it is too long for this model.]`;

type Shown = Pick<SessionMessage, "role" | "content">;

interface Sent {
  messages: Shown[];
  chars: number;
  whole: boolean;
}

function newestWithin(conversation: readonly SessionMessage[], budget: number): Sent {
  const messages: Shown[] = [];
  let chars = 0;
  let whole = true;
  for (const m of conversation.toReversed()) {
    const fits = m.content.length <= budget;
    const content = fits ? m.content : leftOut(m.content.length);
    whole &&= fits;
    if (chars + content.length > budget) return { messages: [{ role: "user", content: OLDER_HIDDEN }, ...messages.reverse()], chars, whole: false };
    messages.push({ role: m.role, content });
    chars += content.length;
  }
  return { messages: messages.reverse(), chars, whole };
}

export class HistoryBudget {
  private readonly most: number;
  private request = Infinity;
  private refused = Infinity;
  private lastFit = 0;

  constructor(ref: ModelRef) {
    this.most = contextBudget(ref);
  }

  open(conversation: readonly SessionMessage[], restChars: number): HistoryCut {
    return new HistoryCut(conversation, Math.min(this.most, Math.max(0, this.request - restChars)), this);
  }

  tooLong(requestChars: number): number {
    this.refused = requestChars;
    return this.lastFit;
  }

  fitted(requestChars: number): void {
    this.request = requestChars;
    this.lastFit = requestChars;
  }

  fittedWithLess(): void {
    this.lastFit = this.request;
    this.refused *= REFUSED_FADES;
    if (this.request < this.refused * CLOSE_TO_REFUSED) this.request = (this.request + this.refused) / 2;
  }
}

export class HistoryCut {
  private sent: Sent;
  private smaller = 0;
  private settled = false;

  constructor(
    private readonly conversation: readonly SessionMessage[],
    private budget: number,
    private readonly learned: Pick<HistoryBudget, "tooLong" | "fitted" | "fittedWithLess">,
  ) {
    this.sent = newestWithin(conversation, budget);
  }

  get messages(): readonly Shown[] {
    return this.sent.messages;
  }

  get chars(): number {
    return this.sent.chars;
  }

  shrink(turnChars: number, restChars: number): boolean {
    const by = SMALLER[this.smaller];
    if (by === undefined || this.sent.chars <= turnChars) return false;
    const { chars } = this.sent;
    const fitBefore = this.learned.tooLong(chars + restChars) - restChars;
    this.smaller++;
    this.cutTo(fitBefore < chars ? Math.max(fitBefore, Math.floor(chars / by)) : Math.floor(chars / by));
    return true;
  }

  drop(): boolean {
    if (this.sent.chars === 0) return false;
    this.cutTo(0);
    return true;
  }

  accepted(restChars: number): void {
    if (this.settled) return;
    this.settled = true;
    if (this.budget === 0) return;
    if (this.smaller > 0) this.learned.fitted(this.budget + restChars);
    else if (!this.sent.whole) this.learned.fittedWithLess();
  }

  private cutTo(budget: number): void {
    this.budget = budget;
    this.settled = false;
    this.sent = newestWithin(this.conversation, budget);
  }
}

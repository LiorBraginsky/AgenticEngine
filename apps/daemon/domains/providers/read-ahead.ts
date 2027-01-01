import type { ModelMessage, ModelToolCall } from "../models/index.js";

export interface Ahead {
  text: string;
  asked?: Promise<boolean>;
}

export class ReadAhead {
  readonly question: Extract<ModelMessage, { role: "user" }>;
  private open: boolean;
  private readonly unwanted = new AbortController();
  private answer: Promise<boolean> | undefined;

  constructor(
    ahead: Ahead | undefined,
    private readonly asked: string,
    private readonly onKept: () => void,
  ) {
    this.open = ahead !== undefined;
    this.question = { role: "user", content: ahead === undefined ? asked : `${ahead.text}\n\n${asked}` };
    this.answer = ahead?.asked?.catch(() => false).then((yes) => {
      if (!yes) this.unwanted.abort();
      return yes;
    });
  }

  get waiting(): { answer: Promise<boolean>; unwanted: AbortSignal } | undefined {
    return this.open && this.answer ? { answer: this.answer, unwanted: this.unwanted.signal } : undefined;
  }

  async wasAskedFor(): Promise<boolean> {
    const { waiting } = this;
    if (!waiting) return true;
    if (!(await waiting.answer)) return !this.leaveOut();
    this.keep();
    return true;
  }

  leaveOut(): boolean {
    if (!this.open) return false;
    this.open = false;
    this.question.content = this.asked;
    return true;
  }

  mustRepeatWithout(calls: readonly ModelToolCall[], onlyReads: (name: string) => boolean): boolean {
    if (this.open && calls.every((c) => onlyReads(c.name))) this.keep();
    return this.leaveOut();
  }

  private keep(): void {
    if (!this.open) return;
    this.open = false;
    this.onKept();
  }
}

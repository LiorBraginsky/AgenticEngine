import type { ModelMessage, ModelToolCall } from "../models/index.js";

export class ReadAhead {
  readonly question: Extract<ModelMessage, { role: "user" }>;
  private open: boolean;

  constructor(
    text: string | undefined,
    private readonly asked: string,
    private readonly onKept: () => void,
  ) {
    this.open = text !== undefined;
    this.question = { role: "user", content: text === undefined ? asked : `${text}\n\n${asked}` };
  }

  leaveOut(): boolean {
    if (!this.open) return false;
    this.open = false;
    this.question.content = this.asked;
    return true;
  }

  mustRepeatWithout(calls: readonly ModelToolCall[], onlyReads: (name: string) => boolean): boolean {
    if (this.open && calls.every((c) => onlyReads(c.name))) {
      this.open = false;
      this.onKept();
    }
    return this.leaveOut();
  }
}

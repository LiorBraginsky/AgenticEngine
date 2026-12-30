import type { ModelMessage, ModelResult } from "../models/index.js";

export type ModelAnswer = Extract<ModelResult, { ok: true }>;

const LETTER = /\p{L}/u;

const NOT_HEARD = "A note from the app, not from the user: your last reply held no words, so the user has not seen or heard it.";
const LANGUAGE = "Write in the language you would have used for the user's message, not in the language of this note.";
const NOTHING_DONE = `(${NOT_HEARD} Do now what their latest message asks: call the tool it needs, or answer in words. If a number or a sign was the whole answer, give it again. ${LANGUAGE})`;
const TOOLS_RAN = `(${NOT_HEARD} The tools you called have run, so do not repeat a call. Tell the user in words how it went. ${LANGUAGE})`;

export const isWordless = (res: ModelAnswer): boolean => res.stopReason === "end" && res.toolCalls.length === 0 && !LETTER.test(res.text);

export function stepsToAskAgain(res: ModelAnswer, before: readonly ModelMessage[]): ModelMessage[] {
  return [
    { role: "assistant", content: res.text.trim() === "" ? "(no words)" : res.text },
    { role: "user", content: before.some((m) => m.role === "tool") ? TOOLS_RAN : NOTHING_DONE },
  ];
}

export class FromFirstWord {
  private held = "";
  private begun = false;

  constructor(private readonly say: (text: string) => void) {}

  add(delta: string): void {
    this.held += delta;
    if (this.begun || LETTER.test(delta)) this.flush();
  }

  goBackTo(text: string): void {
    if (!this.begun) this.held = text;
  }

  flush(): void {
    this.begun = true;
    if (this.held !== "") this.say(this.held);
    this.held = "";
  }
}

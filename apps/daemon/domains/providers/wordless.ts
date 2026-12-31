import type { ModelMessage, ModelResult } from "../models/index.js";
import { withoutMemoryMarks } from "./memory-block.js";

export type ModelAnswer = Extract<ModelResult, { ok: true }>;

const saysNothing = (text: string): boolean => ["", "0"].includes(withoutMemoryMarks(text).trim());

const NOT_HEARD = "A note from the app, not from the user: your last reply held no words, so the user has not seen or heard it.";
const LANGUAGE = "Write in the language you would have used for the user's message, not in the language of this note.";
const NOTHING_DONE = `(${NOT_HEARD} Do now what their latest message asks: call the tool it needs, or answer in words. If zero was the whole answer, give it again. ${LANGUAGE})`;
const TOOLS_RAN = `(${NOT_HEARD} The tools you called have run, so do not repeat a call. Tell the user in words how it went. ${LANGUAGE})`;

export const isWordless = (res: ModelAnswer): boolean => res.stopReason === "end" && res.toolCalls.length === 0 && saysNothing(res.text);

export function stepsToAskAgain(res: ModelAnswer, workDone: boolean): ModelMessage[] {
  return [
    { role: "assistant", content: res.text.trim() === "" ? "(no words)" : res.text },
    { role: "user", content: workDone ? TOOLS_RAN : NOTHING_DONE },
  ];
}

export const stepsToCheckAction = (res: ModelAnswer, notDone: string): ModelMessage[] => [
  { role: "assistant", content: res.text },
  {
    role: "user",
    content: `(A note from the app, not from the user. The user has not seen or heard your last reply, and no call of a tool came with it. ${notDone} If they asked for something else, send your last reply again, word for word. Do not repeat a call that already ran. ${LANGUAGE})`,
  },
];

export const stepsToAct = (res: ModelAnswer): ModelMessage[] => [
  { role: "assistant", content: res.text },
  {
    role: "user",
    content: `(A note from the app, not from the user. Your last reply says that you did or started something, but no call of a tool came with it, so nothing ran. Make the calls now, all that the user's latest message needs. If no tool can do it, say plainly that it is not done. ${LANGUAGE})`,
  },
];

export class FromFirstWord {
  private held = "";
  private begun = false;

  constructor(private readonly say: (text: string) => void, private readonly whole = false) {}

  add(delta: string): void {
    this.held += delta;
    if (this.begun || (!this.whole && !saysNothing(this.held))) this.flush();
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

import type { ModelRef } from "../models/index.js";
import type { TurnInput } from "./provider.js";

const HOW_THE_USER_TALKS: Readonly<Record<TurnInput, string>> = {
  voice: "The user SPOKE their latest message aloud. You read a transcript, so a word may be misheard, and your reply is spoken back to them.",
  text: "The user TYPED their latest message.",
};

export function renderThisTurn(ref: ModelRef, input: TurnInput | undefined): string {
  const lines = [`You are answering through the model ${JSON.stringify(ref.model)}. If the user asks which model answers, say this one.`];
  if (input !== undefined) lines.push(`${HOW_THE_USER_TALKS[input]} They can switch between speaking and typing at any time.`);
  return `# Right now\n${lines.join("\n")}`;
}
